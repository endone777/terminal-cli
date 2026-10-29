//! Runs plugin steps on a server over an SSH exec channel: the script goes in
//! on stdin (never on a command line), output streams back, the exit code
//! ends it. Steps that need root go through sudo with the password fed on
//! stdin; root users and passwordless sudo skip that.

use russh::ChannelMsg;
use tokio::sync::oneshot;

use crate::error::{Error, Result};
use crate::ssh::client::{ClosingChannel, Connection};

/// Exit code of the wrapper when sudo refused the password.
pub const SUDO_FAILED: u32 = 97;

#[derive(Debug, Clone, PartialEq)]
pub enum RunEvent {
    Out(String),
    Err(String),
}

/// Reads the password line, then becomes root (as needed) and runs the script
/// that follows on stdin with bash.
const AS_ROOT: &str = r#"IFS= read -r p
if [ "$(id -u)" = 0 ]; then exec bash -s
elif sudo -n true 2>/dev/null; then exec sudo bash -s
else
  printf '%s\n' "$p" | sudo -S -p '' -v 2>/dev/null || { echo 'sudo: authentication failed' >&2; exit 97; }
  exec sudo bash -s
fi"#;

/// Runs `script` and returns its exit code (None if the server gave none).
/// `cancel` firing closes the channel, which hangs the remote command up.
pub async fn run(
    conn: &Connection,
    script: &str,
    as_root: bool,
    sudo_password: Option<&str>,
    cancel: oneshot::Receiver<()>,
    on: impl Fn(RunEvent),
) -> Result<Option<u32>> {
    let other = |e: russh::Error| Error::Other(e.to_string());
    // Closed when dropped, also if the caller's task is aborted mid-run.
    let mut ch = ClosingChannel::open(conn).await?;
    let command = if as_root {
        format!("sh -c '{}'", AS_ROOT.replace('\'', r"'\''"))
    } else {
        "bash -s".to_string()
    };
    ch.exec(true, command).await.map_err(other)?;
    let mut input = Vec::new();
    if as_root {
        input.extend_from_slice(sudo_password.unwrap_or_default().as_bytes());
        input.push(b'\n');
    }
    input.extend_from_slice(script.as_bytes());
    if !script.ends_with('\n') {
        input.push(b'\n');
    }
    ch.data(&input[..]).await.map_err(other)?;
    ch.eof().await.map_err(other)?;

    let mut cancel = cancel;
    let mut code = None;
    loop {
        tokio::select! {
            _ = &mut cancel => {
                let _ = ch.close().await;
                return Err(Error::coded("runner.cancelled", "cancelled"));
            }
            msg = ch.wait() => match msg {
                Some(ChannelMsg::Data { data }) => on(RunEvent::Out(String::from_utf8_lossy(&data).into_owned())),
                Some(ChannelMsg::ExtendedData { data, .. }) => {
                    on(RunEvent::Err(String::from_utf8_lossy(&data).into_owned()))
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => code = Some(exit_status),
                Some(ChannelMsg::Eof) | Some(_) => {}
                None => break,
            }
        }
    }
    Ok(code)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::ssh::auth::{AuthMethod, Credentials};
    use crate::ssh::client::{connect, Target};
    use crate::ssh::prompts::{PromptRequest, ScriptedPrompter};
    use crate::ssh::test_server as ts;

    async fn conn() -> (ts::TestServer, Connection) {
        let srv = ts::start(1, None).await;
        let target = Target {
            host: "127.0.0.1".into(),
            port: srv.port,
            user: ts::USER.into(),
            creds: Credentials {
                method: AuthMethod::Password,
                password: Some(ts::PASSWORD.into()),
                ..Default::default()
            },
            jumps: vec![],
            known_hosts: Some(ts::temp_dir().join("kh")),
        };
        let p = Arc::new(ScriptedPrompter {
            answer: Box::new(|r| {
                matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "save".into())
            }),
        });
        let c = connect(&target, p).await.unwrap();
        (srv, c)
    }

    type Log = Arc<Mutex<(String, String)>>;

    fn collect() -> (Log, impl Fn(RunEvent)) {
        let log = Arc::new(Mutex::new((String::new(), String::new())));
        let l = log.clone();
        (log, move |e| match e {
            RunEvent::Out(t) => l.lock().unwrap().0.push_str(&t),
            RunEvent::Err(t) => l.lock().unwrap().1.push_str(&t),
        })
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn streams_output_and_exit_code() {
        let (_srv, c) = conn().await;
        let (log, on) = collect();
        let (_tx, rx) = oneshot::channel();
        let script = "echo 'it'\"'\"'s here'\necho oops >&2\nexit 3";
        let code = run(&c, script, false, None, rx, on).await.unwrap();
        assert_eq!(code, Some(3));
        let (out, err) = log.lock().unwrap().clone();
        assert_eq!(out, "it's here\n");
        assert_eq!(err, "oops\n");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn root_wrapper_reads_the_password_line_first() {
        // The test user is no root and has no sudo here, unless the machine runs
        // tests as root: either way the password line must not reach bash.
        let (_srv, c) = conn().await;
        let (log, on) = collect();
        let (_tx, rx) = oneshot::channel();
        let code = run(
            &c,
            "echo ran-as-$(id -u)",
            true,
            Some("not-a-command"),
            rx,
            on,
        )
        .await
        .unwrap();
        let (out, err) = log.lock().unwrap().clone();
        assert!(
            !out.contains("not-a-command") && !err.contains("not-a-command: command"),
            "{out:?} {err:?}"
        );
        if code == Some(0) {
            assert!(out.starts_with("ran-as-0"), "{out:?}");
        } else {
            assert_eq!(code, Some(SUDO_FAILED), "{out:?} {err:?}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancel_hangs_up() {
        let (_srv, c) = conn().await;
        let (_log, on) = collect();
        let (tx, rx) = oneshot::channel();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            let _ = tx.send(());
        });
        let started = std::time::Instant::now();
        let err = run(&c, "sleep 20", false, None, rx, on).await.unwrap_err();
        assert_eq!(err.code(), Some("runner.cancelled"));
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }
}
