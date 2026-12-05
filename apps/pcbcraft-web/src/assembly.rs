//! Read board data from the live editor and deliver binary exports through the account port.

use js_sys::{Reflect, Uint8Array};
use pcbcraft_app::PcbApp;
use serde_json::{Value, json};
use wasm_bindgen::{JsCast, JsValue, closure::Closure};

use crate::account_port::AccountPort;

pub(crate) struct AssemblyBridge {
    window: web_sys::Window,
    _wake: Closure<dyn Fn()>,
}

const WAKE: &str = "pcbcraftAssemblyWake";
const REQUEST: &str = "pcbcraftAssemblyRequest";
const REPLY: &str = "pcbcraftAssemblyReply";
const EXPORT: &str = "pcbcraftAssemblyExport";

impl AssemblyBridge {
    /// Register an asynchronous wake for the DOM controls without installing a frame timer.
    pub(crate) fn new(ctx: eframe::egui::Context) -> Option<Self> {
        let window = web_sys::window()?;
        let wake = Closure::<dyn Fn()>::new(move || ctx.request_repaint());
        Reflect::set(&window, &WAKE.into(), wake.as_ref()).ok()?;
        Some(Self { window, _wake: wake })
    }

    /// Read one snapshot or export request in the editor frame that owns the project.
    pub(crate) fn poll(&self, app: &mut PcbApp, port: Option<&AccountPort>) {
        if let Some(ticket) = self.take(REQUEST).as_f64() {
            let result = match snapshot(app) {
                Ok(board) => json!({"ticket":ticket,"board":board}),
                Err(error) => json!({"ticket":ticket,"error":error}),
            };
            let _ = Reflect::set(&self.window, &REPLY.into(), &result.to_string().into());
        }
        let pending = self.take(EXPORT);
        if !pending.is_undefined() {
            let result = self.export(pending, port);
            if let Err(error) = result {
                app.account_error(error);
            }
        }
    }

    /// Consume a request once so repainting cannot send it twice.
    fn take(&self, field: &str) -> JsValue {
        let key = field.into();
        let value = Reflect::get(&self.window, &key).unwrap_or(JsValue::UNDEFINED);
        if !value.is_undefined() {
            let _ = Reflect::set(&self.window, &key, &JsValue::UNDEFINED);
        }
        value
    }

    /// Use the owning account transport for binary output and enforce the GLB size boundary.
    fn export(&self, pending: JsValue, port: Option<&AccountPort>) -> Result<(), String> {
        let port = port.ok_or("Open PCBCraft from WebOS to save the GLB in Files.")?;
        let name = crate::account_port::string(&pending, "name").ok_or("Missing GLB filename.")?;
        let bytes = crate::account_port::field(&pending, "bytes");
        if !bytes.is_instance_of::<Uint8Array>() || name.len() > 255 {
            return Err("Invalid assembly export.".into());
        }
        let bytes = Uint8Array::new(&bytes);
        if bytes.length() < 20 || bytes.length() > 128 << 20 {
            return Err("The assembly GLB exceeds the Files size limit.".into());
        }
        port.publish("assembly-export", json!({"name":name}), Some(bytes.to_vec()))
    }
}

impl Drop for AssemblyBridge {
    /// Clear the callback before dropping its WASM closure.
    fn drop(&mut self) {
        let _ = Reflect::set(&self.window, &WAKE.into(), &JsValue::UNDEFINED);
    }
}

/// Use the same resolved board, placed components and pad centers as the PCB editor.
/// All coordinates and thickness are in nanometres in the editor's Y-down plane.
fn snapshot(app: &PcbApp) -> Result<Value, &'static str> {
    let session = app.session();
    let project = session.project().ok_or("Open a project with a physical board.")?;
    let target = project.board_target().ok_or("This project has no physical board.")?;
    let board = project.board_view(target).ok_or("Could not find the physical board.")?;
    let layers = board.layers();
    let outlines: Vec<_> = board
        .drawings()
        .into_iter()
        .filter(|drawing| layers.iter().any(|layer| layer.id == drawing.layer &&
            serde_json::to_value(layer.purpose).is_ok_and(|purpose| purpose == "outline")))
        .collect();
    let components: Vec<_> = board
        .footprints()
        .into_iter()
        .map(|footprint| {
            let pads: Vec<_> = footprint
                .pads
                .iter()
                .map(|pad| json!({"number":pad.number,"point":pad.center,"size_nm":pad.size_nm,"drill_nm":pad.drill_nm}))
                .collect();
            json!({"reference":footprint.reference,"definition":footprint.definition,
                "position":footprint.position,"rotation":footprint.rotation,"bottom":footprint.bottom,"pads":pads})
        })
        .collect();
    Ok(json!({
        "version":1,"name":project.name,"board":target.board,"revision":session.revision().to_string(),
        "thickness_nm":board.setup().and_then(|setup|setup.laminate_thickness_nm()),
        "outlines":outlines,"components":components
    }))
}
