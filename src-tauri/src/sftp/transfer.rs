//! Uploads and downloads of files and directory trees, with progress and cancel.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use russh_sftp::client::SftpSession;
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::client::{join, sftp_err};
use crate::error::{Error, Result};

const CHUNK: usize = 256 * 1024;
const PROGRESS_EVERY: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TransferEvent {
    #[serde(rename_all = "camelCase")]
    Progress {
        done: u64,
        total: u64,
        file: String,
    },
    Done,
    Cancelled,
    #[serde(rename_all = "camelCase")]
    Failed {
        message: String,
    },
}

pub struct Progress<'a> {
    pub cancel: &'a AtomicBool,
    /// Replace existing files instead of saving under a new name ("name (1)").
    pub overwrite: bool,
    pub emit: &'a (dyn Fn(TransferEvent) + Send + Sync),
    done: u64,
    total: u64,
    last: Instant,
}

impl<'a> Progress<'a> {
    pub fn new(cancel: &'a AtomicBool, emit: &'a (dyn Fn(TransferEvent) + Send + Sync)) -> Self {
        Self {
            cancel,
            overwrite: false,
            emit,
            done: 0,
            total: 0,
            last: Instant::now() - PROGRESS_EVERY,
        }
    }

    fn add(&mut self, n: u64, file: &str, force: bool) -> Result<()> {
        self.done += n;
        if self.cancel.load(Ordering::Relaxed) {
            return Err(Error::coded("transfer.cancelled", "cancelled"));
        }
        if force || self.last.elapsed() >= PROGRESS_EVERY {
            self.last = Instant::now();
            (self.emit)(TransferEvent::Progress {
                done: self.done,
                total: self.total,
                file: file.to_string(),
            });
        }
        Ok(())
    }
}

/// Files of a remote tree as (remote path, relative path, size); dirs as size None.
async fn remote_tree(sftp: &SftpSession, root: &str) -> Result<Vec<(String, String, Option<u64>)>> {
    let meta = sftp.metadata(root).await.map_err(sftp_err)?;
    if !meta.is_dir() {
        return Ok(vec![(root.to_string(), String::new(), Some(meta.len()))]);
    }
    let mut out = vec![(root.to_string(), String::new(), None)];
    let mut stack = vec![(root.to_string(), String::new())];
    while let Some((dir, rel)) = stack.pop() {
        for e in sftp.read_dir(dir.clone()).await.map_err(sftp_err)? {
            let name = e.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let p = join(&dir, &name);
            let r = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            let m = e.metadata();
            if m.is_dir() {
                out.push((p.clone(), r.clone(), None));
                stack.push((p, r));
            } else if m.is_regular() {
                out.push((p, r, Some(m.len())));
            }
        }
    }
    Ok(out)
}

/// Downloads a remote file or directory into `local_dir`; returns the local path.
pub async fn download(
    sftp: &SftpSession,
    remote: &str,
    local_dir: &Path,
    p: &mut Progress<'_>,
) -> Result<PathBuf> {
    let name = remote
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("download")
        .to_string();
    let target = if p.overwrite {
        local_dir.join(&name)
    } else {
        unique(local_dir.join(&name))
    };
    let tree = remote_tree(sftp, remote).await?;
    // Totals accumulate, so one Progress can span several items of a batch.
    p.total += tree.iter().filter_map(|(_, _, s)| *s).sum::<u64>();
    for (rpath, rel, size) in &tree {
        let lpath = if rel.is_empty() {
            target.clone()
        } else {
            target.join(rel)
        };
        match size {
            None => tokio::fs::create_dir_all(&lpath).await?,
            Some(_) => {
                if let Some(dir) = lpath.parent() {
                    tokio::fs::create_dir_all(dir).await?;
                }
                let mut src = sftp.open(rpath.clone()).await.map_err(sftp_err)?;
                let mut dst = tokio::fs::File::create(&lpath).await?;
                let mut buf = vec![0u8; CHUNK];
                loop {
                    let n = src.read(&mut buf).await?;
                    if n == 0 {
                        break;
                    }
                    dst.write_all(&buf[..n]).await?;
                    if let Err(e) = p.add(n as u64, rpath, false) {
                        drop(dst);
                        let _ = tokio::fs::remove_file(&lpath).await;
                        return Err(e);
                    }
                }
                dst.flush().await?;
            }
        }
    }
    p.add(0, remote, true)?;
    Ok(target)
}

/// Uploads a local file or directory into `remote_dir`; returns the remote path.
pub async fn upload(
    sftp: &SftpSession,
    local: &Path,
    remote_dir: &str,
    p: &mut Progress<'_>,
) -> Result<String> {
    let name = local
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| Error::Other("bad path".into()))?;
    let mut target = join(remote_dir, &name);
    if !p.overwrite && !local.is_dir() {
        target = unique_remote(sftp, remote_dir, &name).await;
    }
    // Walk the local tree first to know the total.
    let mut files: Vec<(PathBuf, String, Option<u64>)> = Vec::new();
    if local.is_dir() {
        files.push((local.to_path_buf(), target.clone(), None));
        let mut stack = vec![(local.to_path_buf(), target.clone())];
        while let Some((dir, rdir)) = stack.pop() {
            for e in std::fs::read_dir(&dir)?.flatten() {
                let n = e.file_name().to_string_lossy().into_owned();
                let rp = join(&rdir, &n);
                let ft = e.file_type()?;
                if ft.is_dir() {
                    files.push((e.path(), rp.clone(), None));
                    stack.push((e.path(), rp));
                } else if ft.is_file() {
                    files.push((e.path(), rp, Some(e.metadata()?.len())));
                }
            }
        }
    } else {
        files.push((
            local.to_path_buf(),
            target.clone(),
            Some(std::fs::metadata(local)?.len()),
        ));
    }
    p.total += files.iter().filter_map(|(_, _, s)| *s).sum::<u64>();
    for (lpath, rpath, size) in &files {
        match size {
            None => {
                if sftp.try_exists(rpath.clone()).await.unwrap_or(false) {
                    continue;
                }
                sftp.create_dir(rpath.clone()).await.map_err(sftp_err)?;
            }
            Some(_) => {
                let mut src = tokio::fs::File::open(lpath).await?;
                let mut dst = sftp.create(rpath.clone()).await.map_err(sftp_err)?;
                let mut buf = vec![0u8; CHUNK];
                loop {
                    let n = src.read(&mut buf).await?;
                    if n == 0 {
                        break;
                    }
                    dst.write_all(&buf[..n]).await?;
                    p.add(n as u64, rpath, false)?;
                }
                dst.shutdown().await?;
            }
        }
    }
    p.add(0, &target, true)?;
    Ok(target)
}

/// Remote counterpart of [`unique`].
async fn unique_remote(sftp: &SftpSession, dir: &str, name: &str) -> String {
    let first = join(dir, name);
    if !sftp.try_exists(first.clone()).await.unwrap_or(false) {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    for i in 1..1000 {
        let candidate = join(dir, &format!("{stem} ({i}){ext}"));
        if !sftp.try_exists(candidate.clone()).await.unwrap_or(false) {
            return candidate;
        }
    }
    first
}

/// "name.txt" → "name (1).txt" when the file already exists.
pub fn unique(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
    (1..)
        .map(|i| dir.join(format!("{stem} ({i}){ext}")))
        .find(|p| !p.exists())
        .unwrap()
}
