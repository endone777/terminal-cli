use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("session not found: {0}")]
    SessionNotFound(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Other(String),
    /// An error the UI can recognize (and translate) by `code`; `arg` fills its placeholder.
    #[error("{message}")]
    Coded {
        code: &'static str,
        arg: Option<String>,
        message: String,
    },
}

impl Error {
    pub fn coded(code: &'static str, message: impl Into<String>) -> Self {
        Error::Coded {
            code,
            arg: None,
            message: message.into(),
        }
    }

    pub fn coded_arg(
        code: &'static str,
        arg: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Error::Coded {
            code,
            arg: Some(arg.into()),
            message: message.into(),
        }
    }

    pub fn code(&self) -> Option<&'static str> {
        match self {
            Error::Coded { code, .. } => Some(code),
            _ => None,
        }
    }
}

/// Errors reach the frontend as `{ code, arg, message }`.
impl Serialize for Error {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        let arg = match self {
            Error::Coded { arg, .. } => arg.as_deref(),
            _ => None,
        };
        let mut st = s.serialize_struct("Error", 3)?;
        st.serialize_field("code", &self.code())?;
        st.serialize_field("arg", &arg)?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// Wraps any displayable foreign error (portable-pty uses anyhow, etc.).
pub fn other<E: std::fmt::Display>(e: E) -> Error {
    Error::Other(e.to_string())
}
