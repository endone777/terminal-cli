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

/// A session's place in the manager. The id is reserved before the session
/// starts, so an exit that comes before `insert` (a shell that dies at once)
/// is remembered instead of leaving a dead entry behind.
enum Slot {
    Starting,
    Live(Box<dyn Session>),
    /// Ended while starting; `insert` drops the session and clears the slot.
    Exited,
}

#[derive(Default)]
pub struct SessionManager {
    sessions: Mutex<HashMap<SessionId, Slot>>,
}

impl SessionManager {
    /// A new id for a session about to start; pair with `insert` (or `cancel`
    /// if the start fails) and `finish` from the session's exit callback.
    pub fn reserve(&self) -> SessionId {
        let id = uuid::Uuid::new_v4().to_string();
        self.sessions
            .lock()
            .unwrap()
            .insert(id.clone(), Slot::Starting);
        id
    }

    /// Registers a started session. False if it has already exited: the
    /// session is dropped and nothing stays in the map.
    pub fn insert(&self, id: SessionId, session: Box<dyn Session>) -> bool {
        let mut map = self.sessions.lock().unwrap();
        if matches!(map.get(&id), Some(Slot::Exited)) {
            map.remove(&id);
            drop(map);
            drop(session);
            return false;
        }
        map.insert(id, Slot::Live(session));
        true
    }

    /// Forgets a reservation whose session failed to start.
    pub fn cancel(&self, id: &str) {
        let mut map = self.sessions.lock().unwrap();
        if matches!(map.get(id), Some(Slot::Starting | Slot::Exited)) {
            map.remove(id);
        }
    }

    /// Called when a session ends on its own: removes it, or marks a session
    /// that is still starting so `insert` will not keep it.
    pub fn finish(&self, id: &str) -> Option<Box<dyn Session>> {
        let mut map = self.sessions.lock().unwrap();
        match map.get(id) {
            Some(Slot::Starting) => {
                map.insert(id.to_string(), Slot::Exited);
                None
            }
            Some(Slot::Live(_)) => match map.remove(id) {
                Some(Slot::Live(s)) => Some(s),
                _ => None,
            },
            _ => None,
        }
    }

    pub fn with<T>(&self, id: &str, f: impl FnOnce(&mut dyn Session) -> Result<T>) -> Result<T> {
        let mut map = self.sessions.lock().unwrap();
        match map.get_mut(id) {
            Some(Slot::Live(s)) => f(s.as_mut()),
            _ => Err(Error::SessionNotFound(id.to_string())),
        }
    }

    pub fn remove(&self, id: &str) -> Option<Box<dyn Session>> {
        let mut map = self.sessions.lock().unwrap();
        match map.get(id) {
            Some(Slot::Live(_)) => match map.remove(id) {
                Some(Slot::Live(s)) => Some(s),
                _ => None,
            },
            _ => None,
        }
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.sessions.lock().unwrap().len()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    use super::*;

    struct Fake(Arc<AtomicBool>);

    impl Session for Fake {
        fn write(&mut self, _: &[u8]) -> Result<()> {
            Ok(())
        }
        fn resize(&mut self, _: u16, _: u16) -> Result<()> {
            Ok(())
        }
        fn kill(&mut self) -> Result<()> {
            Ok(())
        }
    }

    impl Drop for Fake {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    fn fake() -> (Box<dyn Session>, Arc<AtomicBool>) {
        let dropped = Arc::new(AtomicBool::new(false));
        (Box::new(Fake(dropped.clone())), dropped)
    }

    #[test]
    fn exit_before_insert_leaves_nothing() {
        let m = SessionManager::default();
        let id = m.reserve();
        assert!(m.finish(&id).is_none());
        let (s, dropped) = fake();
        assert!(!m.insert(id.clone(), s));
        assert!(dropped.load(Ordering::SeqCst));
        assert_eq!(m.len(), 0);
        assert!(m.with(&id, |_| Ok(())).is_err());
    }

    #[test]
    fn exit_after_insert_removes() {
        let m = SessionManager::default();
        let id = m.reserve();
        assert!(
            m.with(&id, |_| Ok(())).is_err(),
            "not usable while starting"
        );
        let (s, _) = fake();
        assert!(m.insert(id.clone(), s));
        assert!(m.with(&id, |_| Ok(())).is_ok());
        assert!(m.finish(&id).is_some());
        assert_eq!(m.len(), 0);
        // A late exit after close (or twice) leaves no marker behind.
        assert!(m.finish(&id).is_none());
        assert_eq!(m.len(), 0);
    }

    #[test]
    fn close_then_exit_and_failed_start() {
        let m = SessionManager::default();
        let id = m.reserve();
        let (s, _) = fake();
        m.insert(id.clone(), s);
        assert!(m.remove(&id).is_some());
        m.finish(&id);
        assert_eq!(m.len(), 0);

        let id = m.reserve();
        m.cancel(&id);
        assert_eq!(m.len(), 0);
        let id = m.reserve();
        m.finish(&id);
        m.cancel(&id);
        assert_eq!(m.len(), 0);
    }

    #[test]
    fn racing_exit_never_leaks() {
        for _ in 0..200 {
            let m = Arc::new(SessionManager::default());
            let id = m.reserve();
            let (m2, id2) = (m.clone(), id.clone());
            let exit = std::thread::spawn(move || {
                m2.finish(&id2);
            });
            let (s, _) = fake();
            m.insert(id.clone(), s);
            exit.join().unwrap();
            // Whichever ran first, the exit wins and the map ends up empty.
            assert_eq!(m.len(), 0);
        }
    }
}
