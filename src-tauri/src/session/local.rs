//! Local shell running in a pseudo-terminal (ConPTY on Windows, openpty on Unix).

use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};

use super::shells::ShellProfile;
use super::Session;
use crate::error::{other, Result};

/// Max bytes coalesced into one IPC message.
const BATCH_BYTES: usize = 64 * 1024;
/// How long to wait for more output before flushing a partial batch.
const BATCH_WINDOW: Duration = Duration::from_millis(4);
/// After the child exits, keep draining output this long (ConPTY may never send EOF).
const EXIT_DRAIN: Duration = Duration::from_millis(100);

pub struct SpawnOptions {
    pub profile: ShellProfile,
    pub cwd: Option<PathBuf>,
    pub cols: u16,
    pub rows: u16,
}

pub struct LocalPty {
    pid: Option<u32>,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

enum Event {
    Data(Vec<u8>),
    Exit(Option<u32>),
}

impl LocalPty {
    /// Spawns the shell. `on_data` receives batched output; `on_exit` fires once,
    /// after all output has been delivered, with the exit code if known.
    pub fn spawn(
        opts: SpawnOptions,
        on_data: impl Fn(Vec<u8>) + Send + 'static,
        on_exit: impl FnOnce(Option<u32>) + Send + 'static,
    ) -> Result<Self> {
        let pty = native_pty_system()
            .openpty(PtySize {
                rows: opts.rows.max(1),
                cols: opts.cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(other)?;

        let mut cmd = CommandBuilder::new(&opts.profile.command);
        cmd.args(&opts.profile.args);
        for (k, v) in &opts.profile.env {
            cmd.env(k, v);
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Orbit");
        if let Some(cwd) = opts.cwd.or_else(dirs::home_dir) {
            cmd.cwd(cwd);
        }

        let mut child = pty.slave.spawn_command(cmd).map_err(other)?;
        // Drop the slave so the reader sees EOF once the shell exits (on Unix).
        drop(pty.slave);

        let mut reader = pty.master.try_clone_reader().map_err(other)?;
        let writer = pty.master.take_writer().map_err(other)?;
        let killer = child.clone_killer();
        let pid = child.process_id();

        let (tx, rx) = mpsc::channel::<Event>();

        let data_tx = tx.clone();
        thread::Builder::new()
            .name("pty-reader".into())
            .spawn(move || {
                let mut buf = vec![0u8; BATCH_BYTES];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if data_tx.send(Event::Data(buf[..n].to_vec())).is_err() {
                                break;
                            }
                        }
                    }
                }
            })?;

        thread::Builder::new()
            .name("pty-wait".into())
            .spawn(move || {
                let code = child.wait().ok().map(|s| s.exit_code());
                let _ = tx.send(Event::Exit(code));
            })?;

        thread::Builder::new()
            .name("pty-batch".into())
            .spawn(move || batch_loop(rx, on_data, on_exit))?;

        Ok(Self {
            pid,
            master: pty.master,
            writer,
            killer,
        })
    }
}

/// Coalesces small reads into larger IPC messages to keep the frontend responsive.
fn batch_loop(
    rx: mpsc::Receiver<Event>,
    on_data: impl Fn(Vec<u8>),
    on_exit: impl FnOnce(Option<u32>),
) {
    let mut pending: Vec<u8> = Vec::with_capacity(BATCH_BYTES);
    let mut exit: Option<Option<u32>> = None;
    let mut deadline: Option<Instant> = None;

    loop {
        let timeout = match (exit.is_some(), pending.is_empty()) {
            (true, _) => {
                deadline.map_or(EXIT_DRAIN, |d| d.saturating_duration_since(Instant::now()))
            }
            (false, true) => Duration::from_secs(3600),
            (false, false) => BATCH_WINDOW,
        };
        match rx.recv_timeout(timeout) {
            Ok(Event::Data(chunk)) => {
                pending.extend_from_slice(&chunk);
                if pending.len() >= BATCH_BYTES {
                    on_data(std::mem::take(&mut pending));
                }
            }
            Ok(Event::Exit(code)) => {
                exit = Some(code);
                deadline = Some(Instant::now() + EXIT_DRAIN);
            }
            Err(RecvTimeoutError::Timeout) => {
                if !pending.is_empty() {
                    on_data(std::mem::take(&mut pending));
                }
                if exit.is_some() && deadline.is_some_and(|d| Instant::now() >= d) {
                    break;
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    if !pending.is_empty() {
        on_data(pending);
    }
    on_exit(exit.flatten());
}

impl Session for LocalPty {
    fn write(&mut self, data: &[u8]) -> Result<()> {
        self.writer.write_all(data)?;
        self.writer.flush()?;
        Ok(())
    }

    fn resize(&mut self, cols: u16, rows: u16) -> Result<()> {
        self.master
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(other)
    }

    fn kill(&mut self) -> Result<()> {
        self.killer.kill()?;
        Ok(())
    }

    fn cwd(&self) -> Option<String> {
        #[cfg(target_os = "linux")]
        {
            let pid = self.pid?;
            std::fs::read_link(format!("/proc/{pid}/cwd"))
                .ok()
                .map(|p| p.to_string_lossy().into_owned())
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = self.pid;
            None
        }
    }
}
