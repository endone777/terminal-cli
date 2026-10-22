//! Interactive questions asked during connection (passwords, host keys, 2FA).
//! The backend sends a [`PromptRequest`] to the UI and waits for the reply.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tokio::sync::oneshot;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KbdPrompt {
    pub prompt: String,
    pub echo: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PromptRequest {
    /// Unlock the password vault. Reply: the master password, or `None` to skip.
    #[serde(rename_all = "camelCase")]
    MasterPassword { attempt: u32 },
    /// Reply: the password, or `None` to cancel.
    #[serde(rename_all = "camelCase")]
    Password { user: String, host: String },
    /// Reply: the passphrase for an encrypted private key.
    #[serde(rename_all = "camelCase")]
    Passphrase { key_path: String },
    /// Reply: a JSON array of answers, one per prompt.
    #[serde(rename_all = "camelCase")]
    KeyboardInteractive {
        host: String,
        name: String,
        instructions: String,
        prompts: Vec<KbdPrompt>,
    },
    /// Reply: `"save"` (trust and remember), `"once"` (trust this time), or `None` (reject).
    #[serde(rename_all = "camelCase")]
    HostKeyUnknown {
        host: String,
        port: u16,
        algorithm: String,
        fingerprint: String,
    },
    /// The key differs from known_hosts. Reply: `"once"` or `None`.
    #[serde(rename_all = "camelCase")]
    HostKeyChanged {
        host: String,
        port: u16,
        algorithm: String,
        fingerprint: String,
        line: usize,
    },
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Something that can ask the user a question. Also receives progress messages.
pub trait Prompter: Send + Sync {
    fn ask(&self, req: PromptRequest) -> BoxFuture<'_, Option<String>>;
    /// Progress update; `code` names the step (translated by the UI), `arg` its subject.
    fn status(&self, _code: &str, _arg: &str) {}
}

/// Matches UI replies to pending questions by id.
#[derive(Default)]
pub struct PromptBroker {
    pending: Mutex<HashMap<String, oneshot::Sender<Option<String>>>>,
}

impl PromptBroker {
    pub fn register(&self) -> (String, oneshot::Receiver<Option<String>>) {
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id.clone(), tx);
        (id, rx)
    }

    pub fn reply(&self, id: &str, value: Option<String>) {
        if let Some(tx) = self.pending.lock().unwrap().remove(id) {
            let _ = tx.send(value);
        }
    }
}

#[cfg(test)]
pub type AnswerFn = Box<dyn Fn(&PromptRequest) -> Option<String> + Send + Sync>;

/// Answers from a fixed script; used by tests.
#[cfg(test)]
pub struct ScriptedPrompter {
    pub answer: AnswerFn,
}

#[cfg(test)]
impl Prompter for ScriptedPrompter {
    fn ask(&self, req: PromptRequest) -> BoxFuture<'_, Option<String>> {
        let a = (self.answer)(&req);
        Box::pin(async move { a })
    }
}

pub type SharedPrompter = Arc<dyn Prompter>;
