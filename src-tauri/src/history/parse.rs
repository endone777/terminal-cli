//! Parsers for shell history files (bash, zsh, fish, PowerShell).

/// Returns commands oldest → newest, deduplicated (latest occurrence wins).
pub fn parse(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in text.lines() {
        let line = raw.trim_end();
        let cmd = if let Some(rest) = line.strip_prefix("- cmd: ") {
            // fish: "- cmd: git status" (\\n escapes for multi-line commands)
            rest.replace("\\n", "\n")
        } else if line.starts_with("  when:")
            || line.starts_with("  paths:")
            || line.starts_with("    - ")
        {
            continue;
        } else if let Some(rest) = line.strip_prefix(": ") {
            // zsh extended: ": 1700000000:0;command"
            match rest.split_once(';') {
                Some((meta, cmd))
                    if meta
                        .split(':')
                        .all(|p| p.chars().all(|c| c.is_ascii_digit())) =>
                {
                    cmd.to_string()
                }
                _ => line.to_string(),
            }
        } else if line.starts_with('#') && line[1..].chars().all(|c| c.is_ascii_digit()) {
            // bash HISTTIMEFORMAT timestamp lines
            continue;
        } else {
            line.to_string()
        };
        let cmd = cmd.trim().to_string();
        if cmd.is_empty() || cmd.len() > 2000 {
            continue;
        }
        out.retain(|c| c != &cmd);
        out.push(cmd);
    }
    out
}

/// Local history files that exist on this machine.
pub fn local_files() -> Vec<std::path::PathBuf> {
    let mut v = Vec::new();
    if let Some(h) = dirs::home_dir() {
        v.push(h.join(".bash_history"));
        v.push(h.join(".zsh_history"));
        v.push(h.join(".local/share/fish/fish_history"));
    }
    if let Some(d) = dirs::data_dir() {
        // Windows: %APPDATA%\Microsoft\Windows\PowerShell\PSReadLine
        v.push(d.join("Microsoft/Windows/PowerShell/PSReadLine/ConsoleHost_history.txt"));
    }
    v.into_iter().filter(|p| p.is_file()).collect()
}

/// Shell snippet printing the tail of the usual history files on a server.
pub const REMOTE_COMMAND: &str = "for f in ~/.bash_history ~/.zsh_history ~/.local/share/fish/fish_history; do [ -r \"$f\" ] && tail -n 3000 \"$f\"; done; true";

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn parses_formats() {
        let text = "#1700000000\nls -la\n: 1700000001:0;git status\n- cmd: cargo build\n  when: 1700000002\ngit status\n\n";
        assert_eq!(parse(text), ["ls -la", "cargo build", "git status"]);
    }
}
