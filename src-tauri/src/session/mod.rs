//! Terminal sessions: a common trait for local PTYs and (later) SSH shells.

pub mod integration;
pub mod local;
pub mod shells;
pub mod ssh;

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Serialize;

use crate::error::{Error, Result};
use crate::ssh::prompts::PromptRequest;

pub type SessionId = String;

/// Out-of-band events for one session, streamed to the frontend.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    Exit {
        code: Option<u32>,
        reason: Option<String>,
    },
    Latency {
        ms: u32,
    },
    Status {
        code: String,
        arg: String,
    },
    Prompt {
        id: String,
        request: PromptRequest,
    },
}

pub trait Session: Send {
    fn write(&mut self, data: &[u8]) -> Result<()>;
    fn resize(&mut self, cols: u16, rows: u16) -> Result<()>;
    fn kill(&mut self) -> Result<()>;
    /// The SSH connection behind this session, used for remote metrics.
    fn ssh_connection(&self) -> Option<std::sync::Arc<crate::ssh::client::Connection>> {
        None
    }
    /// Working directory of a local shell, when the OS can tell.
    fn cwd(&self) -> Option<String> {
        None
    }
}

#[derive(Default)]
pub struct SessionManager {
    sessions: Mutex<HashMap<SessionId, Box<dyn Session>>>,
}

impl SessionManager {
    pub fn insert(&self, id: SessionId, session: Box<dyn Session>) {
        self.sessions.lock().unwrap().insert(id, session);
    }

    pub fn with<T>(&self, id: &str, f: impl FnOnce(&mut dyn Session) -> Result<T>) -> Result<T> {
        let mut map = self.sessions.lock().unwrap();
        let s = map
            .get_mut(id)
            .ok_or_else(|| Error::SessionNotFound(id.to_string()))?;
        f(s.as_mut())
    }

    pub fn remove(&self, id: &str) -> Option<Box<dyn Session>> {
        self.sessions.lock().unwrap().remove(id)
    }
}
