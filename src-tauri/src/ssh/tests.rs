//! End-to-end client tests against the in-process server.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::keys::ssh_key::LineEnding;
use tokio::sync::mpsc;

use super::auth::{AuthMethod, Credentials};
use super::client::{connect, Target};
use super::prompts::{PromptRequest, ScriptedPrompter, SharedPrompter};
use super::test_server::{self as ts, key_from_seed};
use crate::session::ssh::{ShellCallbacks, SshShell};
use crate::session::Session;

type Log = Arc<Mutex<Vec<PromptRequest>>>;

fn prompter(
    answer: impl Fn(&PromptRequest) -> Option<String> + Send + Sync + 'static,
) -> (SharedPrompter, Log) {
    let log: Log = Default::default();
    let l = log.clone();
    let p = ScriptedPrompter {
        answer: Box::new(move |r| {
            l.lock().unwrap().push(r.clone());
            answer(r)
        }),
    };
    (Arc::new(p), log)
}

fn target(port: u16, user: &str, creds: Credentials, known_hosts: PathBuf) -> Target {
    Target {
        host: "127.0.0.1".into(),
        port,
        user: user.into(),
        creds,
        jumps: vec![],
        known_hosts: Some(known_hosts),
    }
}

fn kinds(log: &Log) -> Vec<&'static str> {
    log.lock()
        .unwrap()
        .iter()
        .map(|r| match r {
            PromptRequest::MasterPassword { .. } => "master",
            PromptRequest::Password { .. } => "password",
            PromptRequest::Passphrase { .. } => "passphrase",
            PromptRequest::KeyboardInteractive { .. } => "kbd",
            PromptRequest::HostKeyUnknown { .. } => "hostkey-unknown",
            PromptRequest::HostKeyChanged { .. } => "hostkey-changed",
        })
        .collect()
}

fn password_only() -> Credentials {
    Credentials {
        method: AuthMethod::Password,
        ..Default::default()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn password_prompt_and_known_hosts() {
    let srv = ts::start(1, None).await;
    let dir = ts::temp_dir();
    let kh = dir.join("known_hosts");

    let (p, log) = prompter(|r| match r {
        PromptRequest::HostKeyUnknown { .. } => Some("save".into()),
        PromptRequest::Password { .. } => Some(ts::PASSWORD.into()),
        _ => None,
    });
    connect(&target(srv.port, ts::USER, password_only(), kh.clone()), p)
        .await
        .unwrap();
    assert_eq!(kinds(&log), ["hostkey-unknown", "password"]);
    assert!(std::fs::read_to_string(&kh)
        .unwrap()
        .contains("ssh-ed25519"));

    // Second time: key is known, saved password is used, no prompts at all.
    let (p, log) = prompter(|_| None);
    let creds = Credentials {
        password: Some(ts::PASSWORD.into()),
        ..password_only()
    };
    connect(&target(srv.port, ts::USER, creds, kh), p)
        .await
        .unwrap();
    assert!(kinds(&log).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn wrong_password_retries_then_fails() {
    let srv = ts::start(1, None).await;
    let dir = ts::temp_dir();
    let (p, log) = prompter(|r| match r {
        PromptRequest::HostKeyUnknown { .. } => Some("once".into()),
        PromptRequest::Password { .. } => Some("nope".into()),
        _ => None,
    });
    let err = connect(
        &target(srv.port, ts::USER, password_only(), dir.join("kh")),
        p,
    )
    .await
    .err()
    .unwrap();
    assert!(err.to_string().contains("authentication failed"), "{err}");
    assert_eq!(kinds(&log).iter().filter(|k| **k == "password").count(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn changed_host_key_is_rejected() {
    let srv = ts::start(1, None).await;
    let dir = ts::temp_dir();
    let kh = dir.join("known_hosts");
    // Record a different key for this host.
    let other = key_from_seed(99);
    russh::keys::known_hosts::learn_known_hosts_path(
        "127.0.0.1",
        srv.port,
        other.public_key(),
        &kh,
    )
    .unwrap();

    let (p, log) = prompter(|_| None);
    let err = connect(&target(srv.port, ts::USER, password_only(), kh), p)
        .await
        .err()
        .unwrap();
    assert_eq!(kinds(&log), ["hostkey-changed"]);
    assert!(err.to_string().contains("rejected"), "{err}");
}

#[tokio::test(flavor = "multi_thread")]
async fn changed_host_key_can_be_replaced() {
    let srv = ts::start(1, None).await;
    let dir = ts::temp_dir();
    let kh = dir.join("known_hosts");
    let other = key_from_seed(99);
    russh::keys::known_hosts::learn_known_hosts_path(
        "127.0.0.1",
        srv.port,
        other.public_key(),
        &kh,
    )
    .unwrap();

    let (p, log) = prompter(|r| match r {
        PromptRequest::HostKeyChanged { .. } => Some("replace".into()),
        _ => Some(ts::PASSWORD.into()),
    });
    connect(&target(srv.port, ts::USER, password_only(), kh.clone()), p)
        .await
        .unwrap();
    assert_eq!(kinds(&log), ["hostkey-changed", "password"]);

    // The next connection, as another user too, trusts the new key silently.
    let (p, log) = prompter(|_| Some(ts::PASSWORD.into()));
    connect(&target(srv.port, ts::USER, password_only(), kh), p)
        .await
        .unwrap();
    assert_eq!(kinds(&log), ["password"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn key_file_auth() {
    let client_key = key_from_seed(5);
    let srv = ts::start(1, Some(client_key.public_key().clone())).await;
    let dir = ts::temp_dir();
    let key_path = dir.join("id_ed25519");
    std::fs::write(&key_path, client_key.to_openssh(LineEnding::LF).unwrap()).unwrap();

    let (p, log) =
        prompter(|r| matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "once".into()));
    let creds = Credentials {
        method: AuthMethod::Key,
        key_path: Some(key_path),
        ..Default::default()
    };
    connect(&target(srv.port, ts::USER, creds, dir.join("kh")), p)
        .await
        .unwrap();
    assert_eq!(kinds(&log), ["hostkey-unknown"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn encrypted_key_asks_passphrase() {
    let dir = ts::temp_dir();
    let key_path = dir.join("id_enc");
    let ok = std::process::Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "hunter2", "-f"])
        .arg(&key_path)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !ok {
        eprintln!("ssh-keygen not available; skipping");
        return;
    }
    let public = russh::keys::load_public_key(key_path.with_extension("pub")).unwrap();
    let srv = ts::start(1, Some(public)).await;

    let (p, log) = prompter(|r| match r {
        PromptRequest::HostKeyUnknown { .. } => Some("once".into()),
        PromptRequest::Passphrase { .. } => Some("hunter2".into()),
        _ => None,
    });
    let creds = Credentials {
        method: AuthMethod::Key,
        key_path: Some(key_path),
        ..Default::default()
    };
    connect(&target(srv.port, ts::USER, creds, dir.join("kh")), p)
        .await
        .unwrap();
    assert_eq!(kinds(&log), ["hostkey-unknown", "passphrase"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn keyboard_interactive_otp() {
    let srv = ts::start(1, None).await;
    let dir = ts::temp_dir();
    let (p, log) = prompter(|r| match r {
        PromptRequest::HostKeyUnknown { .. } => Some("once".into()),
        PromptRequest::KeyboardInteractive { prompts, .. } => {
            assert_eq!(prompts[0].prompt, "Verification code: ");
            Some(format!("[\"{}\"]", ts::OTP_CODE))
        }
        _ => None,
    });
    connect(
        &target(srv.port, ts::OTP_USER, password_only(), dir.join("kh")),
        p,
    )
    .await
    .unwrap();
    assert_eq!(kinds(&log), ["hostkey-unknown", "kbd"]);
}

async fn wait_for(rx: &mut mpsc::UnboundedReceiver<Vec<u8>>, out: &mut String, needle: &str) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !out.contains(needle) {
            out.push_str(&String::from_utf8_lossy(&rx.recv().await.unwrap()));
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {needle:?}; got {out:?}"));
}

#[tokio::test(flavor = "multi_thread")]
async fn shell_io_resize_and_exit() {
    let srv = ts::start(1, None).await;
    let dir = ts::temp_dir();
    let (p, _) =
        prompter(|r| matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "once".into()));
    let creds = Credentials {
        password: Some(ts::PASSWORD.into()),
        ..password_only()
    };
    let conn = connect(&target(srv.port, ts::USER, creds, dir.join("kh")), p)
        .await
        .unwrap();

    let (data_tx, mut data_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let (exit_tx, mut exit_rx) = mpsc::unbounded_channel();
    let mut shell = SshShell::open(
        conn,
        80,
        24,
        ShellCallbacks {
            on_data: Box::new(move |b| {
                let _ = data_tx.send(b);
            }),
            on_latency: Box::new(|_| {}),
            on_exit: Box::new(move |code, reason| {
                let _ = exit_tx.send((code, reason));
            }),
        },
    )
    .await
    .unwrap();

    let mut out = String::new();
    wait_for(&mut data_rx, &mut out, "welcome").await;
    shell.write(b"hello").unwrap();
    wait_for(&mut data_rx, &mut out, "echo:hello").await;
    shell.write(b"size?").unwrap();
    wait_for(&mut data_rx, &mut out, "size=80x24").await;
    shell.resize(132, 40).unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    shell.write(b"size?").unwrap();
    wait_for(&mut data_rx, &mut out, "size=132x40").await;
    shell.write(b"exit").unwrap();
    let (code, reason) = tokio::time::timeout(Duration::from_secs(5), exit_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(code, Some(7));
    assert_eq!(reason, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn through_jump_host() {
    let jump = ts::start(1, None).await;
    let dest = ts::start(2, None).await;
    let dir = ts::temp_dir();
    let kh = dir.join("kh");

    let (p, log) =
        prompter(|r| matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "save".into()));
    let creds = Credentials {
        password: Some(ts::PASSWORD.into()),
        ..password_only()
    };
    let mut t = target(dest.port, ts::USER, creds.clone(), kh.clone());
    t.jumps = vec![target(jump.port, ts::USER, creds, kh.clone())];
    connect(&t, p).await.unwrap();

    assert_eq!(
        kinds(&log),
        ["hostkey-unknown", "hostkey-unknown"],
        "both hosts verified"
    );
    assert_eq!(
        *jump.forwarded.lock().unwrap(),
        [format!("127.0.0.1:{}", dest.port)]
    );
    // The destination's own key (not the jump's) was recorded for its port.
    let known =
        russh::keys::known_hosts::known_host_keys_path("127.0.0.1", dest.port, &kh).unwrap();
    assert_eq!(known[0].1, dest.host_key);
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_auth() {
    use std::process::{Command, Stdio};
    let dir = ts::temp_dir();
    let key_path = dir.join("id_agent");
    // Unix socket paths are capped at ~104 bytes, and macOS's temp dir is long.
    let sock = std::path::PathBuf::from(format!("/tmp/orbit-agent-{}.sock", std::process::id()));
    let keygen = Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-f"])
        .arg(&key_path)
        .status();
    if !keygen.map(|s| s.success()).unwrap_or(false) {
        eprintln!("ssh-keygen not available; skipping");
        return;
    }
    let Ok(mut agent) = Command::new("ssh-agent")
        .arg("-D")
        .arg("-a")
        .arg(&sock)
        .stdout(Stdio::null())
        .spawn()
    else {
        eprintln!("ssh-agent not available; skipping");
        return;
    };
    for _ in 0..50 {
        if sock.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let added = Command::new("ssh-add")
        .arg("-q")
        .arg(&key_path)
        .env("SSH_AUTH_SOCK", &sock)
        .status()
        .unwrap();
    assert!(added.success());
    // Only this test reads SSH_AUTH_SOCK (the others pick explicit methods).
    std::env::set_var("SSH_AUTH_SOCK", &sock);

    let public = russh::keys::load_public_key(key_path.with_extension("pub")).unwrap();
    let srv = ts::start(1, Some(public)).await;
    let (p, log) =
        prompter(|r| matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "once".into()));
    let creds = Credentials {
        method: AuthMethod::Agent,
        ..Default::default()
    };
    let res = connect(&target(srv.port, ts::USER, creds, dir.join("kh")), p).await;
    let _ = agent.kill();
    let _ = std::fs::remove_file(&sock);
    res.unwrap();
    assert_eq!(kinds(&log), ["hostkey-unknown"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn remote_metrics_over_exec() {
    use crate::metrics::{remote, MetricsEvent};
    if !std::path::Path::new("/proc/stat").exists() {
        eprintln!("no /proc; skipping");
        return;
    }
    let srv = ts::start(1, None).await;
    let dir = ts::temp_dir();
    let (p, _) =
        prompter(|r| matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "once".into()));
    let creds = Credentials {
        password: Some(ts::PASSWORD.into()),
        ..password_only()
    };
    let conn = connect(&target(srv.port, ts::USER, creds, dir.join("kh")), p)
        .await
        .unwrap();

    let samples = Arc::new(Mutex::new(Vec::new()));
    let s2 = samples.clone();
    let res = tokio::time::timeout(
        Duration::from_secs(10),
        remote::stream(&conn, Duration::from_secs(1), true, move |e| {
            let MetricsEvent::Sample { snapshot } = e else {
                panic!("unsupported")
            };
            let mut v = s2.lock().unwrap();
            v.push(snapshot);
            v.len() < 2
        }),
    )
    .await;
    res.expect("timed out").unwrap();
    let v = samples.lock().unwrap();
    let last = v.last().unwrap();
    assert!(last.mem_total > 0);
    assert!(!last.cores.is_empty());
    assert!(!last.host.is_empty());
    assert!(!last.procs.is_empty());
    assert!(
        last.disks.iter().any(|d| d.mount == "/"),
        "{:?}",
        last.disks
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn remote_paths_and_history_over_exec() {
    use crate::complete;
    use crate::history::parse;
    let srv = ts::start(1, None).await;
    let dir = ts::temp_dir();
    std::fs::create_dir_all(dir.join("logs dir")).unwrap();
    std::fs::write(dir.join("lone.txt"), "").unwrap();
    std::fs::write(
        dir.join("hist"),
        ": 1700000000:0;docker ps\nkubectl get pods\n",
    )
    .unwrap();
    let (p, _) =
        prompter(|r| matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "once".into()));
    let creds = Credentials {
        password: Some(ts::PASSWORD.into()),
        ..password_only()
    };
    let conn = connect(&target(srv.port, ts::USER, creds, dir.join("kh")), p)
        .await
        .unwrap();

    let cwd = dir.to_string_lossy().to_string();
    let out = super::client::exec(
        &conn,
        &complete::remote_command(&cwd, "l"),
        Duration::from_secs(5),
        1 << 16,
    )
    .await
    .unwrap();
    let entries = complete::parse_ls(&out, "l");
    let names: Vec<_> = entries.iter().map(|e| (e.name.as_str(), e.dir)).collect();
    assert_eq!(names, [("logs dir", true), ("lone.txt", false)]);

    let cmd = format!(
        "cat {}",
        complete::sh_quote(&dir.join("hist").to_string_lossy())
    );
    let text = super::client::exec(&conn, &cmd, Duration::from_secs(5), 1 << 16)
        .await
        .unwrap();
    assert_eq!(parse::parse(&text), ["docker ps", "kubectl get pods"]);
    let _ = parse::REMOTE_COMMAND;
}

#[tokio::test(flavor = "multi_thread")]
async fn sftp_browse_transfer_and_edit() {
    use crate::sftp::{client as sftp, transfer};
    use std::sync::atomic::AtomicBool;

    let srv = ts::start(1, None).await;
    let dir = ts::temp_dir();
    let (p, _) =
        prompter(|r| matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "once".into()));
    let creds = Credentials {
        password: Some(ts::PASSWORD.into()),
        ..password_only()
    };
    let conn = connect(&target(srv.port, ts::USER, creds, dir.join("kh")), p)
        .await
        .unwrap();
    let s = sftp::open(&conn).await.unwrap();

    // A local tree to upload: two levels, one larger-than-a-chunk file.
    let local = dir.join("src tree");
    std::fs::create_dir_all(local.join("sub")).unwrap();
    std::fs::write(local.join("a.txt"), b"hello").unwrap();
    let big: Vec<u8> = (0..700_000u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(local.join("sub/big.bin"), &big).unwrap();

    let remote_root = dir.join("remote").to_string_lossy().to_string();
    sftp::mkdir(&s, &remote_root).await.unwrap();

    let cancel = AtomicBool::new(false);
    let events = std::sync::Mutex::new(Vec::new());
    let emit = |e: transfer::TransferEvent| events.lock().unwrap().push(e);
    let uploaded = transfer::upload(
        &s,
        &local,
        &remote_root,
        &mut transfer::Progress::new(&cancel, &emit),
    )
    .await
    .unwrap();
    assert!(uploaded.ends_with("/src tree"));
    let last = events.lock().unwrap().last().cloned().unwrap();
    assert!(
        matches!(last, transfer::TransferEvent::Progress { done, total, .. } if done == total && total == 700_005)
    );

    let listing = sftp::list(&s, &uploaded).await.unwrap();
    let names: Vec<_> = listing.iter().map(|e| (e.name.as_str(), e.kind)).collect();
    assert_eq!(names, [("sub", "dir"), ("a.txt", "file")], "dirs first");

    // Download the tree back and compare bytes.
    let back = dir.join("back");
    std::fs::create_dir_all(&back).unwrap();
    let got = transfer::download(
        &s,
        &uploaded,
        &back,
        &mut transfer::Progress::new(&cancel, &emit),
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(got.join("sub/big.bin")).unwrap(), big);
    assert_eq!(std::fs::read(got.join("a.txt")).unwrap(), b"hello");
    // A second download does not overwrite: it gets a numbered name.
    let again = transfer::download(
        &s,
        &uploaded,
        &back,
        &mut transfer::Progress::new(&cancel, &emit),
    )
    .await
    .unwrap();
    assert!(again.ends_with("src tree (1)"), "{again:?}");

    // Copy on the server: a tree into another folder, then a file next to itself.
    let copies = format!("{remote_root}/copies");
    sftp::mkdir(&s, &copies).await.unwrap();
    let copied = transfer::copy_remote(
        &s,
        &uploaded,
        &copies,
        &mut transfer::Progress::new(&cancel, &emit),
    )
    .await
    .unwrap();
    assert_eq!(copied, format!("{copies}/src tree"));
    let (head, size, cut) = transfer::read_head(&s, &format!("{copied}/sub/big.bin"), 1000)
        .await
        .unwrap();
    assert_eq!((head.as_slice(), size, cut), (&big[..1000], 700_000, true));
    let twin = transfer::copy_remote(
        &s,
        &format!("{copied}/a.txt"),
        &copied,
        &mut transfer::Progress::new(&cancel, &emit),
    )
    .await
    .unwrap();
    assert!(twin.ends_with("/a (1).txt"), "{twin}");
    assert_eq!(
        transfer::read_head(&s, &twin, 100).await.unwrap(),
        (b"hello".to_vec(), 5, false)
    );
    let into_itself = transfer::copy_remote(
        &s,
        &copied,
        &format!("{copied}/sub"),
        &mut transfer::Progress::new(&cancel, &emit),
    )
    .await;
    assert_eq!(
        into_itself.unwrap_err().code(),
        Some("sftp.copy_into_itself")
    );
    // The same folder written differently, with "overwrite": a new name, the source intact.
    let mut over = transfer::Progress::new(&cancel, &emit);
    over.conflict = transfer::Conflict::Overwrite;
    let again = transfer::copy_remote(
        &s,
        &format!("{copied}/a.txt"),
        &format!("{copied}//"),
        &mut over,
    )
    .await
    .unwrap();
    assert!(again.ends_with("/a (2).txt"), "{again}");
    assert_eq!(
        transfer::read_head(&s, &format!("{copied}/a.txt"), 100)
            .await
            .unwrap()
            .0,
        b"hello"
    );
    sftp::remove(&s, &copies).await.unwrap();

    // Rename, chmod, recursive delete.
    let renamed = format!("{remote_root}/renamed");
    sftp::rename(&s, &uploaded, &renamed).await.unwrap();
    sftp::chmod(&s, &format!("{renamed}/a.txt"), 0o600)
        .await
        .unwrap();
    let a = sftp::list(&s, &renamed)
        .await
        .unwrap()
        .into_iter()
        .find(|e| e.name == "a.txt")
        .unwrap();
    assert_eq!(a.mode, 0o600);
    sftp::remove(&s, &renamed).await.unwrap();
    assert!(sftp::list(&s, &remote_root).await.unwrap().is_empty());

    // Cancelling stops the transfer and removes the partial file.
    let cancel_now = AtomicBool::new(true);
    let r = transfer::download(
        &s,
        &local.join("sub/big.bin").to_string_lossy(),
        &back,
        &mut transfer::Progress::new(&cancel_now, &emit),
    )
    .await;
    assert_eq!(r.unwrap_err().code(), Some("transfer.cancelled"));
    assert!(!back.join("big.bin").exists());

    assert_eq!(
        sftp::realpath(&s, ".").await.unwrap(),
        dirs::home_dir()
            .unwrap()
            .canonicalize()
            .unwrap()
            .to_string_lossy()
    );
}
