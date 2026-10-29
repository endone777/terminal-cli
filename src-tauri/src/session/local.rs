//! Local shell running in a pseudo-terminal (ConPTY on Windows, openpty on Unix).

use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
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
    /// Input queue of the writer thread: a program that does not read its
    /// input fills the PTY buffer, and the write then blocks that thread
    /// only, not the caller (which holds the session list lock).
    input: mpsc::Sender<Vec<u8>>,
    /// Cleared when the program exits or the session is dropped: a writer
    /// waiting for room in a PTY nobody reads any more then gives up.
    alive: Arc<AtomicBool>,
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

        // Unix: the PTY is non-blocking and both threads wait in poll(). A
        // blocked write could not be stopped otherwise: on Linux it waits
        // forever once the program is gone and nothing reads the other side.
        #[cfg(unix)]
        let fd = match pty.master.as_raw_fd() {
            Some(fd) => {
                set_nonblocking(fd)?;
                Some(fd)
            }
            None => None,
        };
        #[cfg(not(unix))]
        let fd: Option<i32> = None;

        let alive = Arc::new(AtomicBool::new(true));
        let (input, input_rx) = mpsc::channel::<Vec<u8>>();
        let writer_alive = alive.clone();
        thread::Builder::new()
            .name("pty-writer".into())
            .spawn(move || write_loop(writer, input_rx, fd, &writer_alive))?;

        let (tx, rx) = mpsc::channel::<Event>();

        let data_tx = tx.clone();
        thread::Builder::new()
            .name("pty-reader".into())
            .spawn(move || {
                let mut buf = vec![0u8; BATCH_BYTES];
                loop {
                    match reader.read(&mut buf) {
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            wait_ready(fd, false);
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if data_tx.send(Event::Data(buf[..n].to_vec())).is_err() {
                                break;
                            }
                        }
                    }
                }
            })?;

        let wait_alive = alive.clone();
        thread::Builder::new()
            .name("pty-wait".into())
            .spawn(move || {
                let code = child.wait().ok().map(|s| s.exit_code());
                wait_alive.store(false, Ordering::Relaxed);
                let _ = tx.send(Event::Exit(code));
            })?;

        thread::Builder::new()
            .name("pty-batch".into())
            .spawn(move || batch_loop(rx, on_data, on_exit))?;

        Ok(Self {
            pid,
            master: pty.master,
            input,
            alive,
            killer,
        })
    }
}

impl Drop for LocalPty {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::Relaxed);
    }
}

#[cfg(unix)]
fn set_nonblocking(fd: i32) -> Result<()> {
    // SAFETY: fcntl on a descriptor this PTY owns; no memory is involved.
    let ok = unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        flags >= 0 && libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) >= 0
    };
    if ok {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error().into())
    }
}

/// Waits up to 200 ms for the PTY to become readable (or writable).
fn wait_ready(fd: Option<i32>, write: bool) {
    #[cfg(unix)]
    if let Some(fd) = fd {
        let mut p = libc::pollfd {
            fd,
            events: if write { libc::POLLOUT } else { libc::POLLIN },
            revents: 0,
        };
        // SAFETY: one valid pollfd for the duration of the call.
        unsafe { libc::poll(&mut p, 1, 200) };
        return;
    }
    let _ = (fd, write);
    thread::sleep(Duration::from_millis(20));
}

/// Writes queued input in order until the session is dropped (the queue
/// closes), the PTY stops accepting it, or the program is gone while the
/// PTY is full.
fn write_loop(
    mut writer: impl Write,
    input: mpsc::Receiver<Vec<u8>>,
    fd: Option<i32>,
    alive: &AtomicBool,
) {
    for chunk in input {
        let mut rest = &chunk[..];
        while !rest.is_empty() {
            match writer.write(rest) {
                Ok(0) => return,
                Ok(n) => rest = &rest[n..],
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if !alive.load(Ordering::Relaxed) {
                        return;
                    }
                    wait_ready(fd, true);
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(_) => return,
            }
        }
        if writer.flush().is_err() {
            return;
        }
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
        self.input
            .send(data.to_vec())
            .map_err(|_| other("session closed"))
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

#[cfg(all(test, unix))]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;

    type Output = Arc<Mutex<Vec<u8>>>;

    fn spawn(command: &str, args: &[&str]) -> (LocalPty, Output, mpsc::Receiver<Option<u32>>) {
        let profile = ShellProfile {
            id: "test".into(),
            name: "test".into(),
            command: command.into(),
            args: args.iter().map(|a| a.to_string()).collect(),
            env: Vec::new(),
        };
        let out = Arc::new(Mutex::new(Vec::new()));
        let o2 = out.clone();
        let (tx, rx) = mpsc::channel();
        let pty = LocalPty::spawn(
            SpawnOptions {
                profile,
                cwd: None,
                cols: 80,
                rows: 24,
            },
            move |b| o2.lock().unwrap().extend(b),
            move |c| {
                let _ = tx.send(c);
            },
        )
        .unwrap();
        (pty, out, rx)
    }

    #[test]
    fn write_loop_keeps_order() {
        let (tx, rx) = mpsc::channel();
        for i in 0..100 {
            tx.send(format!("{i},").into_bytes()).unwrap();
        }
        drop(tx);
        let mut out = Vec::new();
        write_loop(&mut out, rx, None, &AtomicBool::new(true));
        let want: String = (0..100).map(|i| format!("{i},")).collect();
        assert_eq!(String::from_utf8(out).unwrap(), want);
    }

    #[test]
    fn write_does_not_block_when_the_program_does_not_read() {
        // `sleep` never reads its input: the PTY buffer fills after a few KiB.
        let (mut pty, _, exited) = spawn("/bin/sleep", &["30"]);
        let chunk = vec![b'x'; 64 * 1024];
        let start = Instant::now();
        for _ in 0..64 {
            pty.write(&chunk).unwrap();
        }
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "{:?}",
            start.elapsed()
        );
        pty.kill().unwrap();
        exited.recv_timeout(Duration::from_secs(10)).unwrap();
        // Once the program is gone the blocked write fails and the writer
        // thread ends instead of hanging on with the queued input.
        let start = Instant::now();
        while pty.write(b"x").is_ok() {
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "writer still running"
            );
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn input_arrives_in_order() {
        // No echo, so the output is exactly what `cat` read.
        let (mut pty, out, exited) = spawn("/bin/sh", &["-c", "stty -echo; echo ready; cat"]);
        let start = Instant::now();
        while !String::from_utf8_lossy(&out.lock().unwrap()).contains("ready") {
            assert!(start.elapsed() < Duration::from_secs(10), "no prompt");
            thread::sleep(Duration::from_millis(20));
        }
        for i in 0..200 {
            pty.write(format!("line{i}\n").as_bytes()).unwrap();
        }
        // ^D on an empty line ends `cat`.
        pty.write(b"\x04").unwrap();
        exited.recv_timeout(Duration::from_secs(10)).unwrap();
        let text = String::from_utf8_lossy(&out.lock().unwrap()).into_owned();
        let lines: Vec<&str> = text
            .split(['\r', '\n'])
            .filter(|l| l.starts_with("line"))
            .collect();
        let want: Vec<String> = (0..200).map(|i| format!("line{i}")).collect();
        assert_eq!(lines, want);
    }
}
