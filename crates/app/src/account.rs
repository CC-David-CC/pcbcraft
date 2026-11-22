//! The WebOS account editor's native project lifecycle. The browser host owns the saved path
//! and revision; the same PCB session drives people, scoped commands, archive saves and recovery.
use pcbcraft_engine::{Project, Session, persistence};
use serde_json::{Value, json};
use std::sync::Arc;

use crate::{Dialog, PcbApp};

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum AccountAction {
    New,
    Open,
    Save,
    SaveAs,
    Close,
}

#[derive(Debug)]
pub struct AccountDocument {
    pub(crate) path: Option<String>,
    saved: Option<Arc<Project>>,
    pub(crate) action: Option<AccountAction>,
}

/// Acknowledging this snapshot can only advance the baseline of its own live project.
pub struct PreparedAccountSave {
    snapshot: Arc<Project>,
}

/// A fully decoded project, prepared before the canvas or any account binding is published.
pub struct AccountStart {
    session: Session,
    document: AccountDocument,
}

impl AccountStart {
    /// Start with a clean editable schematic and board, or validate and open a complete .pc
    /// container. A recovered draft stays dirty even when it has a known account destination.
    pub fn open(path: Option<String>, bytes: Option<Vec<u8>>, recover: bool) -> Result<Self, String> {
        let mut session = Session::default();
        let project = match bytes {
            Some(bytes) => persistence::prepare_opened(persistence::decode_packed(&bytes)?.project)?,
            None if !recover && path.is_none() => {
                session.apply("project.new", &json!({"create_board":true})).map_err(|e| e.to_string())?;
                session.snapshot().ok_or("Could not create a PCB project.")?
            }
            None => return Err("The account project has no contents.".into()),
        };
        session.open_snapshot(project);
        let saved = if recover { None } else { session.snapshot() };
        Ok(Self { session, document: AccountDocument { path, saved, action: None } })
    }

    /// Tell the host which live session successfully parsed the bytes it supplied.
    pub fn identity(&self, request_id: &str) -> Value {
        json!({"requestId":request_id,"documentId":document_id(&self.session),"revision":self.session.revision().to_string(),"path":self.document.path,"ok":true})
    }

    /// Install into the single native editor, binding both views to the same session.
    pub fn install(self, app: &mut PcbApp) {
        app.session = self.session;
        app.account = Some(self.document);
        app.views.bind_opened_project(&app.session);
        for view in app.views.all_mut() {
            view.camera.request_opening_fit();
        }
        app.home = false;
    }
}

/// The live host also checks the instance, generation, account, resource and current binding.
fn document_id(session: &Session) -> String {
    session.project().map(|p| p.id().as_u64_pair().1.to_string()).unwrap_or_default()
}

impl PcbApp {
    pub fn account_document_id(&self) -> String {
        document_id(&self.session)
    }
    pub fn account_path(&self) -> Option<&str> {
        self.account.as_ref().and_then(|doc| doc.path.as_deref())
    }
    pub fn account_take_action(&mut self) -> Option<AccountAction> {
        self.account.as_mut()?.action.take()
    }
    pub fn account_error(&mut self, message: String) {
        self.message = Some(message);
    }

    /// Snapshot pointer identity also recognizes Undo back to the last confirmed native state.
    pub fn account_dirty(&self) -> bool {
        self.session
            .snapshot()
            .is_some_and(|current| self.account.as_ref().and_then(|doc| doc.saved.as_ref()).is_none_or(|saved| !Arc::ptr_eq(&current, saved)))
    }

    /// Pending editor forms and incomplete gestures have no serializable project operation yet.
    pub fn account_unfinished(&self) -> bool {
        !matches!(self.dialog, Dialog::None) || self.library_editors.unsaved() || self.library_editors.busy() || self.views.account_unfinished()
    }

    /// Encode the same manifest and split project documents as PCBCraft's native archive.
    pub fn account_capture(&self) -> Result<(PreparedAccountSave, Vec<u8>), String> {
        let snapshot = self.session.snapshot().ok_or("No open PCB project.")?;
        let layout = if snapshot.layout_root().is_none() { Arc::new(snapshot.with_board_folders(".")?) } else { snapshot.clone() };
        let layout = if layout.has_sheet_occurrences() { layout } else { Arc::new(layout.with_sheet_occurrences()?) };
        let bytes = persistence::encode_packed(layout)?;
        Ok((PreparedAccountSave { snapshot }, bytes))
    }

    /// Confirm only the snapshot captured before the write. Edits made during transfer stay dirty.
    pub fn account_confirm(&mut self, save: PreparedAccountSave, path: String) -> Result<(), String> {
        if !self.session.project().is_some_and(|p| p.same_document(&save.snapshot)) {
            return Err("The PCB project changed before the save receipt arrived.".into());
        }
        let doc = self.account.as_mut().ok_or("The account window is closed.")?;
        doc.saved = Some(save.snapshot);
        doc.path = Some(path);
        Ok(())
    }

    /// Record a human file action for the owning WebOS view. Standalone callers use native I/O.
    pub(crate) fn account_request(&mut self, action: AccountAction) -> bool {
        let Some(doc) = self.account.as_mut() else { return false };
        doc.action.get_or_insert(action);
        true
    }

    /// Report resolved native design contents. Cap list sizes for bounded inspect replies.
    pub fn account_inspect(&self) -> Result<Value, String> {
        let p = self.session.project().ok_or("No open PCB project.")?;
        let mut symbols = Vec::new();
        let mut symbol_count = 0;
        for sheet in p.sheets().filter_map(|s| p.for_sheet(s.target)) {
            symbol_count += sheet.symbols().len();
            for s in sheet.symbols().iter().take(32 - symbols.len()) {
                symbols.push(json!({"id":s.id(),"definition":s.definition.id,"revision":s.definition.revision(),"library":s.definition.library,"x_nm":s.position.x_nm,"y_nm":s.position.y_nm}));
            }
        }
        let mut footprints = Vec::new();
        let mut footprint_count = 0;
        for board in p.boards() {
            for f in board.footprints() {
                footprint_count += 1;
                if footprints.len() < 32 {
                    footprints.push(json!({"id":f.id,"definition":f.definition,"pads":f.pads.len(),"x_nm":f.position.x_nm,"y_nm":f.position.y_nm}));
                }
            }
        }
        Ok(
            json!({"title":p.name,"sheets":p.sheets().count(),"boards":p.boards().count(),"symbolCount":symbol_count,"symbols":symbols,"footprintCount":footprint_count,"footprints":footprints}),
        )
    }

    /// Dispatch supported PCB operations through the same revision-checked engine used by the
    /// GUI. The transport checks live instance, binding, generation and document before this call.
    pub fn account_command(&mut self, command: &str, mut args: Value) -> Result<Value, String> {
        let fields = args.as_object_mut().ok_or("Expected PCB command arguments.")?;
        let keys = |wanted: &[&str]| fields.len() == wanted.len() && wanted.iter().all(|k| fields.contains_key(*k));
        let name =
            |key: &str| fields.get(key).and_then(Value::as_str).is_some_and(|n| !n.is_empty() && n.len() <= 64 && !n.chars().any(char::is_control));
        let point =
            || ["x_nm", "y_nm"].iter().all(|k| fields.get(*k).and_then(Value::as_i64).is_some_and(|n| (-1_000_000_000..=1_000_000_000).contains(&n)));
        let supported = match command {
            "document.inspect" if keys(&[]) => return self.account_inspect(),
            "edit.undo" => keys(&[]),
            "project.rename" => keys(&["name"]) && name("name"),
            "schematic.place_symbol" => keys(&["definition", "x_nm", "y_nm"]) && name("definition") && point(),
            "pcb.place_footprint" => {
                keys(&["symbol", "definition", "mapping", "x_nm", "y_nm"])
                    && name("symbol")
                    && name("definition")
                    && point()
                    && fields["mapping"].as_object().is_some_and(|m| {
                        !m.is_empty()
                            && m.len() <= 64
                            && m.iter().all(|(k, v)| !k.is_empty() && k.len() <= 64 && v.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 64))
                    })
            }
            _ => false,
        };
        if !supported {
            return Err("Unsupported PCB command or invalid arguments.".into());
        }
        if pcbcraft_engine::command(command).is_some_and(|spec| spec.params.iter().any(|p| p.name == "expected_revision")) {
            fields.insert("expected_revision".into(), json!(self.session.revision()));
        }
        self.run(command, &args);
        if let Some(reason) = &self.message {
            return Err(reason.clone());
        }
        self.account_inspect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blank() -> PcbApp {
        let mut app = PcbApp::default();
        AccountStart::open(None, None, false).unwrap().install(&mut app);
        app
    }

    /// The same native session receives both edits. A late acknowledgement binds only its
    /// captured archive, which contains both electrical and physical definitions and pad mapping.
    #[test]
    fn account_board_and_pinned_parts_roundtrip_while_later_edits_stay_dirty() {
        let mut app = blank();
        assert!(!app.account_dirty());
        assert!(!app.session.available("edit.undo"));
        let placed = app.account_command("schematic.place_symbol", json!({"definition":"resistor","x_nm":2_000_000,"y_nm":3_000_000})).unwrap();
        let symbol = placed["symbols"][0]["id"].clone();
        let board = app
            .account_command(
                "pcb.place_footprint",
                json!({"symbol":symbol,"definition":"resistor-0402","mapping":{"1":"1","2":"2"},"x_nm":6_000_000,"y_nm":7_000_000}),
            )
            .unwrap();
        assert_eq!(board["footprints"][0]["pads"], 2);
        assert_eq!(board["symbols"][0]["library"], "basic-components");
        let (pending, archive) = app.account_capture().unwrap();
        let packed = persistence::decode_packed(&archive).unwrap();
        assert!(packed.documents.keys().any(|p| p.starts_with("library/symbols/basic-components/resistor.r")));
        assert!(packed.documents.contains_key("library/footprints/basic-components/resistor-0402.r4.json"));
        app.account_command("project.rename", json!({"name":"Latest edit"})).unwrap();
        app.account_confirm(pending, "Documents/Circuit.pc".into()).unwrap();
        assert!(app.account_dirty());
        let (_, draft) = app.account_capture().unwrap();
        let mut reopened = PcbApp::default();
        AccountStart::open(Some("Documents/Circuit.pc".into()), Some(archive), false).unwrap().install(&mut reopened);
        assert_eq!(board, reopened.account_inspect().unwrap());
        assert!(!reopened.account_dirty());
        assert_eq!(app.account_command("edit.undo", json!({})).unwrap(), board);
        let mut recovered = PcbApp::default();
        AccountStart::open(Some("Documents/Circuit.pc".into()), Some(draft), true).unwrap().install(&mut recovered);
        assert!(recovered.account_dirty());
        assert_eq!(recovered.account_inspect().unwrap()["title"], "Latest edit");
        assert_eq!(recovered.account_inspect().unwrap()["symbols"], board["symbols"]);
    }

    /// Refuse an invalid open or a receipt from a different project before binding the path.
    #[test]
    fn account_invalid_open_and_other_project_receipt_preserve_the_live_project() {
        let a = blank();
        let (pending, _) = a.account_capture().unwrap();
        let mut b = blank();
        assert!(AccountStart::open(Some("bad.pc".into()), Some(b"bad".to_vec()), false).is_err());
        assert!(b.account_confirm(pending, "Documents/A.pc".into()).is_err());
        assert!(b.account_path().is_none() && !b.account_dirty());
    }
}
