//! Detection of shells installed on this machine.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellProfile {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: Vec<(String, String)>,
}

impl ShellProfile {
    fn new(id: &str, name: &str, command: impl Into<String>, args: &[&str]) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            command: command.into(),
            args: args.iter().map(|s| s.to_string()).collect(),
            env: Vec::new(),
        }
    }
}

fn find(bin: &str) -> Option<String> {
    which::which(bin)
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

#[cfg(unix)]
pub fn detect() -> Vec<ShellProfile> {
    let mut out: Vec<ShellProfile> = Vec::new();
    let login_shell = std::env::var("SHELL").ok();

    let candidates: [(&str, &str, &[&str]); 5] = [
        ("zsh", "Zsh", &["-l"]),
        ("bash", "Bash", &["-l"]),
        ("fish", "Fish", &["-l"]),
        ("nu", "Nushell", &[]),
        ("pwsh", "PowerShell", &["-NoLogo"]),
    ];
    for (id, name, args) in candidates {
        if let Some(path) = find(id) {
            out.push(ShellProfile::new(id, name, path, args));
        }
    }
    if out.is_empty() {
        out.push(ShellProfile::new("sh", "sh", "/bin/sh", &[]));
    }
    // The user's login shell goes first: it is the default.
    if let Some(login) = login_shell {
        let base = std::path::Path::new(&login)
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        if let Some(pos) = out.iter().position(|p| p.id == base) {
            let p = out.remove(pos);
            out.insert(0, p);
        }
    }
    out
}

#[cfg(windows)]
pub fn detect() -> Vec<ShellProfile> {
    let mut out = Vec::new();
    if let Some(p) = find("pwsh") {
        out.push(ShellProfile::new("pwsh", "PowerShell 7", p, &["-NoLogo"]));
    }
    if let Some(p) = find("powershell") {
        out.push(ShellProfile::new(
            "powershell",
            "Windows PowerShell",
            p,
            &["-NoLogo"],
        ));
    }
    if let Some(p) = find("cmd") {
        out.push(ShellProfile::new("cmd", "Command Prompt", p, &[]));
    }
    for candidate in [
        r"C:\Program Files\Git\bin\bash.exe",
        r"C:\Program Files (x86)\Git\bin\bash.exe",
    ] {
        if std::path::Path::new(candidate).exists() {
            out.push(ShellProfile::new(
                "gitbash",
                "Git Bash",
                candidate,
                &["--login", "-i"],
            ));
            break;
        }
    }
    if let Some(wsl) = find("wsl") {
        for distro in wsl_distros() {
            out.push(ShellProfile::new(
                &format!("wsl-{distro}"),
                &format!("WSL: {distro}"),
                wsl.clone(),
                &["-d", &distro],
            ));
        }
    }
    out
}

/// `wsl -l -q` prints UTF-16LE names, one per line.
#[cfg(windows)]
fn wsl_distros() -> Vec<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Ok(out) = std::process::Command::new("wsl")
        .args(["-l", "-q"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return Vec::new();
    };
    let words: Vec<u16> = out
        .stdout
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16_lossy(&words)
        .lines()
        .map(|l| l.trim().trim_matches('\0').to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn detects_at_least_one_shell() {
        assert!(!super::detect().is_empty());
    }
}
