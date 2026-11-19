//! PCBCraft design operations through the WebOS account host.

use pcbcraft_app::{
    PcbApp,
    account::{AccountAction, AccountStart, PreparedAccountSave},
};

use serde_json::{Value, json};
use wasm_bindgen::JsValue;

use crate::account_port::{AccountPort, field, string};

pub(crate) struct AccountView {
    port: AccountPort,
    last_state: Value,
    pending: Option<Save>,
    dialog: Option<(String, Option<u64>)>,
    sequence: u64,
    lease: Option<String>,
    finalized: bool,
}

struct Save {
    ticket: String,
    document: String,
    revision: String,
    path: String,
    project: PreparedAccountSave,
}

impl AccountView {
    pub(crate) fn new(port: AccountPort) -> Self {
        Self { port, last_state: Value::Null, pending: None, dialog: None, sequence: 0, lease: None, finalized: false }
    }

    pub(crate) fn suspended(&self) -> bool {
        self.lease.is_some() || self.finalized
    }

    fn busy(&self) -> bool {
        self.pending.is_some() || self.dialog.is_some()
    }

    fn unfinished(app: &PcbApp) -> bool {
        app.account_unfinished()
    }

    fn state(&self, app: &PcbApp) -> Value {
        let session = app.session();
        let unfinished = Self::unfinished(app);
        json!({"available":true,"documentId":app.account_document_id(),"revision":session.revision().to_string(),
            "recoveryRevision":session.revision().to_string(),"dirty":app.account_dirty(),"capturable":!unfinished,
            "unfinishedEdit":unfinished,"autosaveEligible":false,"operationPending":self.busy()})
    }

    fn targets(app: &PcbApp, packet: &JsValue) -> bool {
        let session = app.session();
        string(packet, "documentId").as_deref() == Some(app.account_document_id().as_str()) && number(packet, "revision") == Some(session.revision())
    }

    pub(crate) fn poll(&mut self, app: &mut PcbApp) {
        for (kind, packet) in self.port.take_messages() {
            if let Err(error) = self.receive(app, &kind, &packet) {
                app.account_error(error);
            }
        }
        let action = app.account_take_action();
        if let Some(action) = action
            && let Err(error) = self.project_action(app, action)
        {
            app.account_error(error);
        }
    }

    pub(crate) fn publish_state(&mut self, app: &PcbApp) -> Result<(), String> {
        let state = self.state(app);
        if state != self.last_state {
            self.port.publish("project-state", state.clone(), None)?;
            self.last_state = state;
        }
        Ok(())
    }

    fn receive(&mut self, app: &mut PcbApp, kind: &str, packet: &JsValue) -> Result<(), String> {
        if kind == "save-result" {
            return self.settle_save(app, packet);
        }
        let Some(id) = bounded(packet, "requestId", 36) else { return Ok(()) };
        match kind {
            "recovery-capture" => {
                let mut reply = json!({"requestId":id,"documentId":bounded(packet,"documentId",20),"revision":bounded(packet,"revision",20)});
                if Self::targets(app, packet) && !Self::unfinished(app) && !self.suspended() {
                    match app.account_capture() {
                        Ok((_, bytes)) => return self.port.publish("recovery-captured", reply, Some(bytes)),
                        Err(error) => reply["message"] = json!(error.to_string()),
                    }
                } else {
                    // Let the host retire this draft request before its correlated reply arrives.
                    self.publish_state(app)?;
                    reply["message"] = json!("The PCBCraft project changed before recovery capture.");
                }
                self.port.publish("recovery-captured", reply, None)
            }
            "session-save" => self.capture_session_save(app, packet, id),
            "session" => self.session(app, packet, id),
            "dialog-result" => self.dialog_result(app, packet, id),
            "operation" => self.operation(app, packet, id),
            _ => Ok(()),
        }
    }

    fn next_id(&mut self) -> Result<String, String> {
        self.sequence = self.sequence.checked_add(1).ok_or("PCBCraft exhausted its request identifiers.")?;
        Ok(self.sequence.to_string())
    }

    fn request_dialog(&mut self, mut packet: Value, revision: Option<u64>) -> Result<(), String> {
        let id = self.next_id()?;
        packet["requestId"] = json!(id);
        self.port.publish("dialog", packet, None)?;
        self.dialog = Some((id, revision));
        Ok(())
    }

    fn project_action(&mut self, app: &mut PcbApp, action: AccountAction) -> Result<(), String> {
        if self.suspended() || self.busy() {
            return Err("Finish the pending PCBCraft project operation first.".into());
        }
        let session = app.session();
        match action {
            AccountAction::Close => self.port.publish("close-intent", json!({}), None),
            AccountAction::New => self.request_dialog(json!({"operation":"new","settings":"{}"}), None),
            AccountAction::Open => self.request_dialog(json!({"operation":"open","path":null}), None),
            AccountAction::Save | AccountAction::SaveAs => {
                if Self::unfinished(app) {
                    return Err("Finish the current PCBCraft design command before saving.".into());
                }
                if action == AccountAction::Save
                    && let Some(path) = app.account_path()
                {
                    return self.send_save(app, path.to_owned(), "save", json!({}));
                }
                let suggested = app
                    .account_path()
                    .and_then(|p| p.rsplit('/').next())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("{}.pc", session.project().map_or("Untitled", |p| p.name.as_str())));
                self.request_dialog(json!({"operation":"save","suggested":suggested}), Some(session.revision()))
            }
        }
    }

    fn dialog_result(&mut self, app: &PcbApp, packet: &JsValue, id: String) -> Result<(), String> {
        if !self.dialog.as_ref().is_some_and(|(expected, _)| expected == &id) {
            return Ok(());
        }
        let Some((_, revision)) = self.dialog.take() else { return Ok(()) };
        match bounded(packet, "outcome", 16).as_deref() {
            Some("failed") => Err(bounded(packet, "message", 250).unwrap_or_else(|| "The PCBCraft dialog failed.".into())),
            Some("destination") if revision.is_some() => {
                if revision != Some(app.session().revision()) || Self::unfinished(app) || self.suspended() {
                    return Err("The project changed while choosing its save destination.".into());
                }
                let path = bounded(packet, "path", 2048).ok_or("Invalid PCBCraft save destination.")?;
                self.send_save(app, path, "save", json!({}))
            }
            _ => Ok(()),
        }
    }

    fn capture_session_save(&mut self, app: &PcbApp, packet: &JsValue, id: String) -> Result<(), String> {
        let path = bounded(packet, "path", 2048).ok_or("Invalid PCBCraft save destination.")?;
        let mut reply = json!({"requestId":id,"path":path,"documentId":bounded(packet,"documentId",20),
            "reviewedRevision":bounded(packet,"revision",20)});
        if self.busy() || self.suspended() || Self::unfinished(app) || !Self::targets(app, packet) {
            reply["outcome"] = json!("busy");
            return self.port.publish("session-save-result", reply, None);
        }
        if let Err(error) = self.send_save(app, path, "session-save-result", reply.clone()) {
            reply["outcome"] = json!("failed");
            reply["message"] = json!(error);
            self.port.publish("session-save-result", reply, None)?;
        }
        Ok(())
    }

    fn send_save(&mut self, app: &PcbApp, path: String, kind: &str, mut reply: Value) -> Result<(), String> {
        let (project, bytes) = app.account_capture()?;
        let ticket = self.next_id()?;
        let document = app.account_document_id();
        let revision = app.session().revision().to_string();
        reply["outcome"] = json!("captured");
        reply["ticket"] = json!(ticket);
        reply["documentId"] = json!(document);
        reply["revision"] = json!(revision);
        reply["path"] = json!(path);
        self.port.publish(kind, reply, Some(bytes))?;
        self.pending = Some(Save { ticket, document, revision, path, project });
        Ok(())
    }

    fn settle_save(&mut self, app: &mut PcbApp, packet: &JsValue) -> Result<(), String> {
        let matching = self.pending.as_ref().is_some_and(|save| {
            bounded(packet, "ticket", 20).as_deref() == Some(save.ticket.as_str())
                && bounded(packet, "documentId", 20).as_deref() == Some(save.document.as_str())
                && bounded(packet, "revision", 20).as_deref() == Some(save.revision.as_str())
                && bounded(packet, "path", 2048).as_deref() == Some(save.path.as_str())
        });
        let outcome = bounded(packet, "outcome", 16);
        if !matching || !matches!(outcome.as_deref(), Some("written" | "failed" | "unknown")) {
            return Ok(());
        }
        let Some(save) = self.pending.take() else { return Ok(()) };
        let adopted = outcome.as_deref() == Some("written") && app.account_confirm(save.project, save.path.clone()).is_ok();
        self.port.publish(
            "save-settled",
            json!({"ticket":save.ticket,"documentId":save.document,"revision":save.revision,
            "path":save.path,"adopted":adopted,"projectState":self.state(app)}),
            None,
        )
    }

    fn session(&mut self, app: &mut PcbApp, packet: &JsValue, id: String) -> Result<(), String> {
        let operation = bounded(packet, "operation", 16).ok_or("Invalid PCBCraft session operation.")?;
        let lease = bounded(packet, "lease", 64).filter(|value| !value.is_empty()).ok_or("Invalid PCBCraft session lease.")?;
        let accepted = match operation.as_str() {
            "pause"
                if !self.suspended()
                    && !self.busy()
                    && !Self::unfinished(app)
                    && Self::targets(app, packet)
                    && field(packet, "dirty").as_bool() == Some(app.account_dirty())
                    && field(packet, "unfinishedEdit").as_bool() == Some(false) =>
            {
                self.lease = Some(lease.clone());
                true
            }
            "release" | "finalize" if self.lease.as_deref() == Some(lease.as_str()) => {
                self.lease = None;
                self.finalized = operation == "finalize";
                true
            }
            _ => false,
        };
        self.port.publish(
            "session-result",
            json!({"requestId":id,"operation":operation,"lease":lease,"ok":accepted,
            "message":if accepted {""} else {"The PCBCraft project changed after close review."}}),
            None,
        )
    }

    fn operation(&self, app: &mut PcbApp, packet: &JsValue, id: String) -> Result<(), String> {
        let document = bounded(packet, "documentId", 20).ok_or("Invalid PCBCraft project target.")?;
        let mut reply = json!({"requestId":id,"documentId":document});
        let path = field(packet, "path");
        let path = if path.is_null() { None } else { Some(path.as_string().ok_or("Invalid PCBCraft project binding.")?) };
        let result = if self.suspended() || document != app.account_document_id() || path.as_deref() != app.account_path() {
            Err("The PCB operation does not match this account project.".into())
        } else {
            let command = bounded(packet, "command", 64).ok_or("Invalid PCB operation.")?;
            let arguments = bounded(packet, "args", 4096).ok_or("Invalid PCB arguments.")?;
            if command != "document.inspect" && (self.busy() || Self::unfinished(app)) {
                Err("Finish the current PCB edit first.".into())
            } else {
                let arguments = serde_json::from_str(&arguments).map_err(|_| "Invalid PCB arguments.")?;
                app.account_command(&command, arguments)
            }
        };
        match result {
            Ok(value) => reply["result"] = json!(value.to_string()),
            Err(error) => reply["message"] = json!(error),
        }
        self.port.publish("operation-result", reply, None)
    }
}

fn bounded(packet: &JsValue, field: &str, maximum: usize) -> Option<String> {
    string(packet, field).filter(|text| text.len() <= maximum)
}

fn number(packet: &JsValue, field: &str) -> Option<u64> {
    bounded(packet, field, 20)?.parse().ok()
}

/// Decode the host-provided archive before reporting editor startup.
pub(crate) async fn open(port: &AccountPort) -> Result<(AccountStart, Value), String> {
    let request = port.start().await?;
    let parsed = (|| {
        if !request.settings.as_object().is_some_and(|o| o.is_empty()) {
            return Err("Unsupported PCBCraft blank project settings.".to_owned());
        }
        AccountStart::open(request.path, request.bytes, request.recover)
    })();
    match parsed {
        Ok(start) => {
            let identity = start.identity(&request.request_id);
            Ok((start, identity))
        }
        Err(error) => {
            port.open_failed(&request.request_id, &error);
            Err(error)
        }
    }
}
