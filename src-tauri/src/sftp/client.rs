use russh_sftp::client::SftpSession;
use russh_sftp::protocol::{FileAttributes, FileType};
use serde::Serialize;

use crate::error::{Error, Result};
use crate::ssh::client::Connection;

pub async fn open(conn: &Connection) -> Result<SftpSession> {
    let channel =
        conn.handle.channel_open_session().await.map_err(|e| {
            Error::coded_arg("sftp.unavailable", e.to_string(), format!("SFTP: {e}"))
        })?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(|e| Error::coded_arg("sftp.unavailable", e.to_string(), format!("SFTP: {e}")))?;
    SftpSession::new(channel.into_stream())
        .await
        .map_err(|e| Error::coded_arg("sftp.unavailable", e.to_string(), format!("SFTP: {e}")))
}

pub fn sftp_err(e: russh_sftp::client::error::Error) -> Error {
    let text = e.to_string();
    let code = if text.contains("No such file") || text.contains("NoSuchFile") {
        "sftp.not_found"
    } else if text.contains("Permission denied") || text.contains("PermissionDenied") {
        "sftp.denied"
    } else {
        "sftp.failed"
    };
    Error::coded_arg(code, text.clone(), text)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    /// "dir", "file", "link" or "other".
    pub kind: &'static str,
    /// For links: whether the target is a directory.
    pub link_dir: bool,
    pub size: u64,
    /// Unix seconds.
    pub mtime: u64,
    /// Permission bits (e.g. 0o755).
    pub mode: u32,
}

pub fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

fn kind(attrs: &FileAttributes) -> &'static str {
    match attrs.file_type() {
        FileType::Dir => "dir",
        FileType::File => "file",
        FileType::Symlink => "link",
        FileType::Other => "other",
    }
}

pub async fn list(sftp: &SftpSession, dir: &str) -> Result<Vec<Entry>> {
    let rd = sftp.read_dir(dir).await.map_err(sftp_err)?;
    let mut out = Vec::new();
    for e in rd {
        let name = e.file_name();
        if name == "." || name == ".." {
            continue;
        }
        let attrs = e.metadata();
        let path = join(dir, &name);
        let k = kind(&attrs);
        let link_dir = if k == "link" {
            sftp.metadata(path.clone())
                .await
                .map(|m| m.is_dir())
                .unwrap_or(false)
        } else {
            false
        };
        out.push(Entry {
            name,
            path,
            kind: k,
            link_dir,
            size: attrs.len(),
            mtime: attrs.mtime.unwrap_or(0) as u64,
            mode: attrs.permissions.unwrap_or(0) & 0o7777,
        });
    }
    out.sort_by(|a, b| {
        let da = a.kind == "dir" || a.link_dir;
        let db = b.kind == "dir" || b.link_dir;
        db.cmp(&da)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

pub async fn realpath(sftp: &SftpSession, path: &str) -> Result<String> {
    sftp.canonicalize(path).await.map_err(sftp_err)
}

pub async fn mkdir(sftp: &SftpSession, path: &str) -> Result<()> {
    sftp.create_dir(path).await.map_err(sftp_err)
}

pub async fn rename(sftp: &SftpSession, from: &str, to: &str) -> Result<()> {
    sftp.rename(from, to).await.map_err(sftp_err)
}

pub async fn chmod(sftp: &SftpSession, path: &str, mode: u32) -> Result<()> {
    // Keep the file type bits, replace the permission bits.
    let current = sftp.metadata(path).await.map_err(sftp_err)?;
    let attrs = FileAttributes {
        permissions: Some((current.permissions.unwrap_or(0) & !0o7777) | (mode & 0o7777)),
        ..FileAttributes::empty()
    };
    sftp.set_metadata(path, attrs).await.map_err(sftp_err)
}

/// Deletes a file, link or (recursively) a directory.
pub async fn remove(sftp: &SftpSession, path: &str) -> Result<()> {
    let meta = sftp.symlink_metadata(path).await.map_err(sftp_err)?;
    if meta.is_dir() {
        // Iterative depth-first walk: delete contents, then the directories bottom-up.
        let mut stack = vec![path.to_string()];
        let mut dirs = Vec::new();
        while let Some(dir) = stack.pop() {
            for e in sftp.read_dir(dir.clone()).await.map_err(sftp_err)? {
                let name = e.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let p = join(&dir, &name);
                if e.metadata().is_dir() {
                    stack.push(p);
                } else {
                    sftp.remove_file(p).await.map_err(sftp_err)?;
                }
            }
            dirs.push(dir);
        }
        for d in dirs.into_iter().rev() {
            sftp.remove_dir(d).await.map_err(sftp_err)?;
        }
        Ok(())
    } else {
        sftp.remove_file(path).await.map_err(sftp_err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths() {
        assert_eq!(join("/a", "b"), "/a/b");
        assert_eq!(join("/", "b"), "/b");
    }
}
