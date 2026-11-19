//! PCBCraft in the browser: the same app as the desktop, through eframe's web runner (WebGPU where
//! the browser has it, WebGL2 otherwise). Build with `trunk build --release` from this directory.
//! The output goes to `dist/web`.

#[cfg(target_arch = "wasm32")]
mod account;
#[cfg(target_arch = "wasm32")]
mod account_port;

/// The account view suspends input during a reviewed close and publishes state only after
/// committed frame edits. Standalone editor preferences never cross the account boundary.
#[cfg(target_arch = "wasm32")]
struct AccountEditor {
    app: pcbcraft_app::PcbApp,
    account: account::AccountView,
}

#[cfg(target_arch = "wasm32")]
impl eframe::App for AccountEditor {
    fn ui(&mut self, ui: &mut eframe::egui::Ui, _frame: &mut eframe::Frame) {
        self.account.poll(&mut self.app);
        if !self.account.suspended() {
            self.app.frame(ui);
        }
        if let Err(e) = self.account.publish_state(&self.app) {
            self.app.account_error(e);
        }
    }
    fn persist_egui_memory(&self) -> bool {
        false
    }
}

#[cfg(target_arch = "wasm32")]
fn main() {
    use eframe::wasm_bindgen::JsCast as _;

    const CANVAS_ID: &str = "pcbcraft_canvas";
    const LOADING_ID: &str = "pcbcraft_loading";

    eframe::WebLogger::init(log::LevelFilter::Info).ok();
    wasm_bindgen_futures::spawn_local(async {
        let Some(document) = web_sys::window().and_then(|w| w.document()) else { return };
        let Some(canvas) = document.get_element_by_id(CANVAS_ID).and_then(|e| e.dyn_into::<web_sys::HtmlCanvasElement>().ok()) else {
            log::error!("missing <canvas id=\"{CANVAS_ID}\">");
            return;
        };
        let Some(window) = web_sys::window() else { return };
        let hosted = window
            .location()
            .search()
            .ok()
            .and_then(|query| web_sys::UrlSearchParams::new_with_str(&query).ok())
            .and_then(|params| params.get("host"))
            .as_deref()
            == Some("webos-account");
        let port = if hosted {
            match account_port::AccountPort::connect() {
                Ok(port) => Some(port),
                Err(error) => {
                    if let Some(loading) = document.get_element_by_id(LOADING_ID) {
                        loading.set_text_content(Some(&error));
                    }
                    return;
                }
            }
        } else {
            None
        };
        let launch = if let Some(port) = &port {
            match account::open(port).await {
                Ok(launch) => Some(launch),
                Err(error) => {
                    port.startup_failed(&error);
                    return;
                }
            }
        } else {
            None
        };
        let identity = launch.as_ref().map(|(_, id)| id.clone());
        let app_port = port.clone();
        let started = eframe::WebRunner::new()
            .start(
                canvas,
                eframe::WebOptions::default(),
                Box::new(move |cc| {
                    if let (Some(port), Some((start, _))) = (app_port, launch) {
                        cc.egui_ctx.memory_mut(|memory| *memory = Default::default());
                        port.wake_on(cc.egui_ctx.clone());
                        let editor = AccountEditor { app: pcbcraft_app::PcbApp::new_account(cc, start), account: account::AccountView::new(port) };
                        Ok(Box::new(editor))
                    } else {
                        Ok(Box::new(pcbcraft_app::PcbApp::new(cc)))
                    }
                }),
            )
            .await;
        if let Some(port) = port {
            match (&started, identity) {
                (Ok(()), Some(id)) => {
                    if let Err(e) = port.publish("started", id, None) {
                        port.startup_failed(&e);
                    }
                }
                (Err(e), _) => port.startup_failed(&format!("{e:?}")),
                _ => {}
            }
        }
        if let Some(loading) = document.get_element_by_id(LOADING_ID) {
            match started {
                Ok(()) => loading.remove(),
                Err(e) => {
                    log::error!("failed to start: {e:?}");
                    loading.set_text_content(Some("PCBCraft could not start in this browser. It needs WebGPU or WebGL2."));
                }
            }
        }
    });
}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    eprintln!("pcbcraft-web only runs in a browser. Build it with `trunk build --release` from apps/pcbcraft-web.");
}
