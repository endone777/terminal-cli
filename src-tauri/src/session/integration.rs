//! Shell integration: makes shells report prompt/command boundaries and the
//! working directory. Local shells load a small script after the user's own rc
//! files; SSH shells get the same hooks typed in once at login (see `remote_bootstrap`).

use std::path::{Path, PathBuf};

use super::shells::ShellProfile;

const BASH_HOOKS: &str = include_str!("../../shell-integration/hooks.bash");
const ZSH_HOOKS: &str = include_str!("../../shell-integration/hooks.zsh");
const BASH: &str = concat!(
    include_str!("../../shell-integration/orbit.bash"),
    "\n",
    include_str!("../../shell-integration/hooks.bash"),
);
const FISH: &str = include_str!("../../shell-integration/orbit.fish");
const PWSH: &str = include_str!("../../shell-integration/orbit.ps1");
const ZSH: [(&str, &str); 4] = [
    (
        ".zshenv",
        include_str!("../../shell-integration/zsh/.zshenv"),
    ),
    (
        ".zprofile",
        include_str!("../../shell-integration/zsh/.zprofile"),
    ),
    (
        ".zlogin",
        include_str!("../../shell-integration/zsh/.zlogin"),
    ),
    (
        ".zshrc",
        concat!(
            include_str!("../../shell-integration/zsh/.zshrc"),
            "\n",
            include_str!("../../shell-integration/hooks.zsh"),
        ),
    ),
];

fn write(path: &Path, content: &str) -> std::io::Result<()> {
    if std::fs::read_to_string(path).ok().as_deref() != Some(content) {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(path, content)?;
    }
    Ok(())
}

/// Which integration flavour a profile gets, judged by the executable name.
fn kind(profile: &ShellProfile) -> Option<&'static str> {
    let exe = Path::new(&profile.command)
        .file_stem()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match exe.as_str() {
        "bash" => Some("bash"),
        "zsh" => Some("zsh"),
        "fish" => Some("fish"),
        "pwsh" | "powershell" => Some("pwsh"),
        _ => None,
    }
}

/// Returns the profile with arguments/environment changed to load the integration.
/// Unknown shells (cmd, nu, WSL launchers…) are returned unchanged.
pub fn apply(profile: &ShellProfile, dir: &Path) -> ShellProfile {
    let mut p = profile.clone();
    let res: std::io::Result<()> = (|| {
        match kind(profile) {
            Some("bash") => {
                let script = dir.join("orbit.bash");
                write(&script, BASH)?;
                let login = p.args.iter().any(|a| a == "-l" || a == "--login");
                // --init-file replaces ~/.bashrc; the script loads the user's files itself.
                p.args = vec![
                    "--init-file".into(),
                    script.to_string_lossy().into_owned(),
                    "-i".into(),
                ];
                if login {
                    p.env.push(("ORBIT_LOGIN".into(), "1".into()));
                }
            }
            Some("zsh") => {
                let zdir = dir.join("zsh");
                for (name, content) in ZSH {
                    write(&zdir.join(name), content)?;
                }
                let user = std::env::var("ZDOTDIR")
                    .ok()
                    .or_else(|| dirs::home_dir().map(|h| h.to_string_lossy().into_owned()))
                    .unwrap_or_default();
                p.env.push(("ORBIT_USER_ZDOTDIR".into(), user));
                p.env
                    .push(("ZDOTDIR".into(), zdir.to_string_lossy().into_owned()));
            }
            Some("fish") => {
                let script = dir.join("orbit.fish");
                write(&script, FISH)?;
                p.args.push("--init-command".into());
                p.args.push(format!("source '{}'", script.display()));
            }
            Some("pwsh") => {
                let script = dir.join("orbit.ps1");
                write(&script, PWSH)?;
                p.args = vec![
                    "-NoLogo".into(),
                    "-NoExit".into(),
                    "-Command".into(),
                    format!(". '{}'", script.display()),
                ];
            }
            _ => return Ok(()),
        }
        p.env.push(("ORBIT_SHELL_INTEGRATION".into(), "1".into()));
        Ok(())
    })();
    match res {
        Ok(()) => p,
        Err(e) => {
            log::warn!("shell integration unavailable: {e}");
            profile.clone()
        }
    }
}

/// Drops the bootstrap line from bash history, unless a leading space already
/// keeps it out (`history -d -1` needs bash 5; older ones take the number).
const BASH_FORGET: &str = r#"
case ":${HISTCONTROL:-}:" in
  *:ignorespace:* | *:ignoreboth:*) ;;
  *) history -d -1 2>/dev/null || history -d "$HISTCMD" 2>/dev/null ;;
esac
"#;

/// The line typed into an SSH shell to load the hooks: a base64 payload for
/// the server's login shell, guarded so another shell only prints the marker.
/// The marker (OSC 6973 "ready") tells the terminal where the hidden
/// bootstrap output ends (see `src/lib/remoteIntegration.ts`).
/// `None` for shells without hooks (fish, sh, network devices…).
pub fn remote_bootstrap(login_shell: &str) -> Option<String> {
    use base64::Engine;
    let name = login_shell.trim().rsplit('/').next().unwrap_or_default();
    let (guard, script) = match name {
        "bash" => ("BASH_VERSION", format!("{BASH_HOOKS}{BASH_FORGET}")),
        "zsh" => ("ZSH_VERSION", ZSH_HOOKS.to_string()),
        _ => return None,
    };
    let payload = base64::engine::general_purpose::STANDARD.encode(script);
    // The leading space keeps the line out of history where HISTCONTROL allows.
    Some(format!(
        " [ -n \"${guard}\" ] && eval \"$(printf %s '{payload}' | base64 -d)\"; printf '\\033]6973;ready\\007'\r"
    ))
}

pub fn default_dir() -> PathBuf {
    crate::config::config_dir().join("shell-integration")
}

#[cfg(test)]
mod tests {
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::Duration;

    use super::*;
    use crate::session::local::{LocalPty, SpawnOptions};

    const READY_MARKER: &str = "\x1b]6973;ready\x07";
    use crate::session::{shells, Session};

    fn run(profile_id: &str, input: &str) -> Option<String> {
        let profile = shells::detect().into_iter().find(|p| p.id == profile_id)?;
        let dir = std::env::temp_dir().join(format!("orbit-si-{}", uuid::Uuid::new_v4()));
        let profile = apply(&profile, &dir);
        let out = Arc::new(Mutex::new(Vec::new()));
        let o2 = out.clone();
        let (tx, rx) = mpsc::channel();
        let mut pty = LocalPty::spawn(
            SpawnOptions {
                profile,
                cwd: None,
                cols: 120,
                rows: 30,
            },
            move |b| o2.lock().unwrap().extend(b),
            move |c| tx.send(c).unwrap(),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(800));
        pty.write(input.as_bytes()).unwrap();
        rx.recv_timeout(Duration::from_secs(10)).unwrap();
        let s = String::from_utf8_lossy(&out.lock().unwrap()).into_owned();
        Some(s)
    }

    #[test]
    fn bash_reports_boundaries_and_cwd() {
        let Some(out) = run("bash", "cd /tmp\nfalse\nexit\n") else {
            return;
        };
        for needle in [
            "\x1b]133;A\x07",
            "\x1b]133;B\x07",
            "\x1b]133;C\x07",
            "\x1b]133;D;1\x07",
            "/tmp\x07",
            "\x1b]6973;path;",
            "\x1b]6973;aliases;",
            "\x1b]6973;context;git=",
        ] {
            assert!(out.contains(needle), "missing {needle:?} in {out:?}");
        }
        // The shell's own names are reported (builtins at least).
        let names = out
            .split("\x1b]6973;commands;")
            .nth(1)
            .expect("commands report");
        let names = &names[..names.find('\x07').unwrap()];
        assert!(names.split(' ').any(|n| n == "cd"), "{names:?}");
        // The user's own prompt (from their rc files) is still there.
        let user = std::env::var("USER").unwrap_or_default();
        if !user.is_empty()
            && std::path::Path::new(&format!(
                "{}/.bashrc",
                std::env::var("HOME").unwrap_or_default()
            ))
            .exists()
        {
            assert!(out.contains(&user), "user prompt missing: {out:?}");
        }
    }

    #[test]
    fn zsh_reports_boundaries() {
        let Some(out) = run("zsh", "false\nexit\n") else {
            eprintln!("zsh not installed; skipping");
            return;
        };
        for needle in ["\x1b]133;A\x07", "\x1b]133;C\x07", "\x1b]133;D;1\x07"] {
            assert!(out.contains(needle), "missing {needle:?} in {out:?}");
        }
    }

    /// Plays the SSH path on a plain local shell: type the bootstrap line and
    /// expect the marker, then boundaries for the next command.
    fn bootstrap_session(
        command: &str,
        args: &[&str],
        env: &[(&str, &str)],
        then: &str,
    ) -> Option<String> {
        let path = which(command)?;
        let line = remote_bootstrap(&path)?;
        let profile = ShellProfile {
            id: command.into(),
            name: command.into(),
            command: path,
            args: args.iter().map(|a| a.to_string()).collect(),
            env: env
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        };
        let out = Arc::new(Mutex::new(Vec::new()));
        let o2 = out.clone();
        let (tx, rx) = mpsc::channel();
        let mut pty = LocalPty::spawn(
            SpawnOptions {
                profile,
                cwd: None,
                cols: 120,
                rows: 30,
            },
            move |b| o2.lock().unwrap().extend(b),
            move |c| tx.send(c).unwrap(),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(600));
        pty.write(line.as_bytes()).unwrap();
        std::thread::sleep(Duration::from_millis(600));
        pty.write(then.as_bytes()).unwrap();
        rx.recv_timeout(Duration::from_secs(10)).unwrap();
        let s = String::from_utf8_lossy(&out.lock().unwrap()).into_owned();
        Some(s)
    }

    fn which(cmd: &str) -> Option<String> {
        std::env::var("PATH")
            .ok()?
            .split(':')
            .map(|d| format!("{d}/{cmd}"))
            .find(|p| std::path::Path::new(p).is_file())
    }

    #[test]
    fn remote_bootstrap_loads_bash_hooks_and_forgets_itself() {
        let Some(out) = bootstrap_session(
            "bash",
            &["--norc", "-i"],
            &[
                ("HISTCONTROL", ""),
                ("HISTFILE", "/dev/null"),
                ("PS1", "$ "),
            ],
            "echo one\nfalse\nhistory\nexit\n",
        ) else {
            return;
        };
        let ready = out.find(READY_MARKER).expect("ready marker");
        let after = &out[ready..];
        for needle in [
            "\x1b]133;A\x07",
            "\x1b]133;B\x07",
            "\x1b]133;C\x07",
            "\x1b]133;D;1\x07",
        ] {
            assert!(after.contains(needle), "missing {needle:?} in {after:?}");
        }
        // `history` lists the user's commands but not the bootstrap line.
        assert!(after.contains("echo one"), "{after:?}");
        assert!(
            !after.contains("base64 -d"),
            "bootstrap left in history: {after:?}"
        );
    }

    #[test]
    fn remote_bootstrap_loads_zsh_hooks() {
        let Some(out) = bootstrap_session("zsh", &["-f", "-i"], &[], "false\nexit\n") else {
            eprintln!("zsh not installed; skipping");
            return;
        };
        let after = &out[out.find(READY_MARKER).expect("ready marker")..];
        for needle in ["\x1b]133;A\x07", "\x1b]133;C\x07", "\x1b]133;D;1\x07"] {
            assert!(after.contains(needle), "missing {needle:?} in {after:?}");
        }
    }

    #[test]
    fn remote_bootstrap_skips_unknown_shells() {
        assert!(remote_bootstrap("/usr/bin/fish").is_none());
        assert!(remote_bootstrap("").is_none());
        let line = remote_bootstrap("/bin/bash\n").unwrap();
        assert!(line.starts_with(" [ -n \"$BASH_VERSION\" ]") && line.ends_with('\r'));
        assert!(
            !line.contains(READY_MARKER),
            "the echoed line must not contain the marker"
        );
    }
}
