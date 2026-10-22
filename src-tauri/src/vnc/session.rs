//! A running VNC connection: reads framebuffer updates and forwards them to
//! the view as compact binary frames; sends the view's input to the server.

use std::collections::HashMap;
use std::sync::Mutex;

use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

use super::rfb::{self, Decoder, Rect, ServerInit, ServerMessage};
use crate::error::Result;

/// Any byte stream a VNC connection can run over (TCP, an SSH channel, a test pipe).
pub trait Stream: AsyncRead + AsyncWrite + Unpin + Send + 'static {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + 'static> Stream for T {}

/// What happens on the connection, besides pixels.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Bell,
    Clipboard(String),
    Closed(Option<String>),
}

pub struct Callbacks {
    /// One encoded frame per framebuffer update (see `encode_rects`).
    pub on_frame: Box<dyn Fn(Vec<u8>) + Send + Sync>,
    pub on_event: Box<dyn Fn(Event) + Send + Sync>,
}

/// Handle to a running connection.
pub struct VncSession {
    tx: mpsc::UnboundedSender<Vec<u8>>,
    reader: tokio::task::JoinHandle<()>,
    /// Keeps the SSH connection of a tunnel alive.
    _keep: Option<Box<dyn std::any::Any + Send + Sync>>,
}

impl VncSession {
    /// Runs the handshake on `stream` and starts the read and write loops.
    pub async fn start<S: Stream>(
        mut stream: S,
        password: Option<&str>,
        cb: Callbacks,
        keep: Option<Box<dyn std::any::Any + Send + Sync>>,
    ) -> Result<(Self, ServerInit)> {
        let init = rfb::handshake(&mut stream, password).await?;
        let (mut rd, mut wr) = tokio::io::split(stream);
        let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();

        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if wr.write_all(&msg).await.is_err() {
                    break;
                }
            }
        });

        let next = tx.clone();
        let (mut w, mut h) = (init.width, init.height);
        let reader = tokio::spawn(async move {
            let mut dec = Decoder::default();
            let reason = loop {
                match dec.read(&mut rd).await {
                    Ok(ServerMessage::Update(rects)) => {
                        for r in &rects {
                            if let Rect::Resize { w: nw, h: nh } = r {
                                (w, h) = (*nw, *nh);
                            }
                        }
                        if !rects.is_empty() {
                            (cb.on_frame)(encode_rects(&rects));
                        }
                        // Ask for the next change right away; the server answers when there is one.
                        let _ = next.send(rfb::update_request(true, 0, 0, w, h));
                    }
                    Ok(ServerMessage::Bell) => (cb.on_event)(Event::Bell),
                    Ok(ServerMessage::CutText(t)) => (cb.on_event)(Event::Clipboard(t)),
                    Err(crate::error::Error::Io(e))
                        if e.kind() == std::io::ErrorKind::UnexpectedEof =>
                    {
                        break None
                    }
                    Err(e) => break Some(e.to_string()),
                }
            };
            (cb.on_event)(Event::Closed(reason));
        });

        Ok((
            Self {
                tx,
                reader,
                _keep: keep,
            },
            init,
        ))
    }

    pub fn send(&self, msg: Vec<u8>) {
        let _ = self.tx.send(msg);
    }
}

impl Drop for VncSession {
    fn drop(&mut self) {
        self.reader.abort();
    }
}

/// Frames for the view, little-endian: per rectangle a kind byte, x, y, w, h
/// (u16), then for kind 0 (pixels) `w*h*4` RGBA bytes, for kind 1 (copy)
/// src x and y (u16), for kind 2 (resize) nothing.
pub fn encode_rects(rects: &[Rect]) -> Vec<u8> {
    let size: usize = rects
        .iter()
        .map(|r| match r {
            Rect::Pixels { rgba, .. } => 9 + rgba.len(),
            Rect::Copy { .. } => 13,
            Rect::Resize { .. } => 9,
        })
        .sum();
    let mut out = Vec::with_capacity(size);
    let head = |out: &mut Vec<u8>, kind: u8, v: [u16; 4]| {
        out.push(kind);
        for x in v {
            out.extend_from_slice(&x.to_le_bytes());
        }
    };
    for r in rects {
        match r {
            Rect::Pixels { x, y, w, h, rgba } => {
                head(&mut out, 0, [*x, *y, *w, *h]);
                out.extend_from_slice(rgba);
            }
            Rect::Copy {
                x,
                y,
                w,
                h,
                src_x,
                src_y,
            } => {
                head(&mut out, 1, [*x, *y, *w, *h]);
                out.extend_from_slice(&src_x.to_le_bytes());
                out.extend_from_slice(&src_y.to_le_bytes());
            }
            Rect::Resize { w, h } => head(&mut out, 2, [0, 0, *w, *h]),
        }
    }
    out
}

/// The open VNC connections by id.
#[derive(Default)]
pub struct VncHub {
    sessions: Mutex<HashMap<String, VncSession>>,
}

impl VncHub {
    pub fn insert(&self, id: String, s: VncSession) {
        self.sessions.lock().unwrap().insert(id, s);
    }

    pub fn send(&self, id: &str, msg: Vec<u8>) {
        if let Some(s) = self.sessions.lock().unwrap().get(id) {
            s.send(msg);
        }
    }

    pub fn remove(&self, id: &str) {
        self.sessions.lock().unwrap().remove(id);
    }
}
