//! Uploads and downloads of files and directory trees, with progress and cancel.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use russh_sftp::client::SftpSession;
use russh_sftp::protocol::FileAttributes;
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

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

/// What to do when a transferred file's destination already exists
/// (config `sftp.conflict`). Applies to every file of a folder transfer too.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Conflict {
    /// Save under a free numbered name: "name (1).txt".
    #[default]
    Rename,
    /// Replace the existing file.
    Overwrite,
    /// Leave the existing file alone and move on.
    Skip,
}

impl Conflict {
    /// Unknown values fall back to the safe default, renaming.
    pub fn from_config(value: &str) -> Self {
        match value {
            "overwrite" => Self::Overwrite,
            "skip" => Self::Skip,
            _ => Self::Rename,
        }
    }

    fn resolve(self, exists: bool) -> Resolution {
        match (exists, self) {
            (false, _) => Resolution::Write,
            (true, Self::Rename) => Resolution::Rename,
            (true, Self::Overwrite) => Resolution::Replace,
            (true, Self::Skip) => Resolution::Skip,
        }
    }
}

/// The outcome of [`Conflict::resolve`] for one file.
#[derive(Debug, PartialEq, Eq)]
enum Resolution {
    /// Nothing there yet: write to the path as is.
    Write,
    /// Replace the existing file.
    Replace,
    /// Write under a free numbered name instead.
    Rename,
    /// Do not transfer this file.
    Skip,
}

pub struct Progress<'a> {
    pub cancel: &'a AtomicBool,
    /// What to do with files that already exist at the destination.
    pub conflict: Conflict,
    pub emit: &'a (dyn Fn(TransferEvent) + Send + Sync),
    done: u64,
    total: u64,
    last: Instant,
}

impl<'a> Progress<'a> {
    pub fn new(cancel: &'a AtomicBool, emit: &'a (dyn Fn(TransferEvent) + Send + Sync)) -> Self {
        Self {
            cancel,
            conflict: Conflict::Rename,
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
            // Names come from the server: one that is a path ("../x", "/etc/x",
            // "a\\b") would put the download outside its folder.
            if !safe_name(&name) {
                log::warn!("skipping unsafe remote name {name:?} in {dir}");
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

/// A single plain file name: not empty, not "." or "..", no separators.
pub fn safe_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', '\0'])
}

/// Name a file is written under until it is complete: hidden, in the same
/// folder as the target (so the final rename stays on one filesystem), and
/// unique per transfer via `tag`.
fn part_name(name: &str, tag: &str) -> String {
    format!(".{name}.orbit-part-{tag}")
}

fn part_tag() -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    id[..8].to_string()
}

/// "name.txt", 1 → "name (1).txt". A leading dot is not an extension:
/// ".bashrc" → ".bashrc (1)".
fn numbered(name: &str, i: u32) -> String {
    match name.rfind('.') {
        Some(dot) if dot > 0 => format!("{} ({i}){}", &name[..dot], &name[dot..]),
        _ => format!("{name} ({i})"),
    }
}

/// Splits a remote path into its folder and file name.
fn split_remote(path: &str) -> (&str, &str) {
    match path.rsplit_once('/') {
        Some(("", name)) => ("/", name),
        Some((dir, name)) => (dir, name),
        None => (".", path),
    }
}

/// Copies `src` to `dst`, reporting progress under `label`; stops on cancel.
async fn copy<R, W>(src: &mut R, dst: &mut W, label: &str, p: &mut Progress<'_>) -> Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut buf = vec![0u8; CHUNK];
    loop {
        let n = src.read(&mut buf).await?;
        if n == 0 {
            return Ok(());
        }
        dst.write_all(&buf[..n]).await?;
        p.add(n as u64, label, false)?;
    }
}

/// Where a downloaded file goes under the conflict policy; None to skip it.
fn local_target(path: PathBuf, policy: Conflict) -> Option<PathBuf> {
    match policy.resolve(path.exists()) {
        Resolution::Write | Resolution::Replace => Some(path),
        Resolution::Rename => Some(unique(path)),
        Resolution::Skip => None,
    }
}

/// Downloads one file through a temporary name next to `target`, so an
/// interrupted transfer never leaves a partial file under the real name
/// (nor replaces a good one); the partial file is removed on failure or cancel.
async fn download_file(
    sftp: &SftpSession,
    remote: &str,
    target: &Path,
    p: &mut Progress<'_>,
) -> Result<()> {
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "download".into());
    let part = target.with_file_name(part_name(&name, &part_tag()));
    let r = async {
        let mut src = sftp.open(remote).await.map_err(sftp_err)?;
        let mut dst = tokio::fs::File::create(&part).await?;
        copy(&mut src, &mut dst, remote, p).await?;
        dst.flush().await?;
        Ok(())
    }
    .await;
    // Both files are closed here (Windows cannot rename an open file).
    let r = match r {
        Ok(()) => tokio::fs::rename(&part, target).await.map_err(Error::from),
        Err(e) => Err(e),
    };
    if r.is_err() {
        let _ = tokio::fs::remove_file(&part).await;
    }
    r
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
    // Under "rename" the whole item (a folder too) gets a free name; otherwise
    // an existing folder is merged into and the policy applies per file.
    let target = match p.conflict {
        Conflict::Rename => unique(local_dir.join(&name)),
        _ => local_dir.join(&name),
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
            Some(size) => {
                if let Some(dir) = lpath.parent() {
                    tokio::fs::create_dir_all(dir).await?;
                }
                match local_target(lpath, p.conflict) {
                    Some(dest) => download_file(sftp, rpath, &dest, p).await?,
                    None => p.add(*size, rpath, false)?,
                }
            }
        }
    }
    p.add(0, remote, true)?;
    Ok(target)
}

/// Replaces a remote file's content. `SftpSession::write` opens without
/// TRUNCATE, so a shorter save left the old file's tail behind.
pub async fn overwrite(sftp: &SftpSession, path: &str, data: &[u8]) -> Result<()> {
    let mut f = sftp.create(path).await.map_err(sftp_err)?;
    f.write_all(data).await?;
    f.shutdown().await?;
    Ok(())
}

/// Where an uploaded file named `name` goes in `dir` under the conflict
/// policy, and whether it replaces an existing file; None to skip it.
/// `fresh`: the folder was just created by this transfer, so nothing clashes.
async fn remote_target(
    sftp: &SftpSession,
    dir: &str,
    name: &str,
    policy: Conflict,
    fresh: bool,
) -> Option<(String, bool)> {
    let path = join(dir, name);
    let exists = !fresh && sftp.try_exists(path.clone()).await.unwrap_or(false);
    match policy.resolve(exists) {
        Resolution::Write => Some((path, false)),
        Resolution::Replace => Some((path, true)),
        Resolution::Rename => Some((unique_remote(sftp, dir, name).await, false)),
        Resolution::Skip => None,
    }
}

/// Moves a finished upload onto its target. Plain SFTP rename refuses an
/// existing target on many servers (OpenSSH among them) and russh-sftp has
/// no posix-rename, so when replacing, the old file is removed and the
/// rename retried. The replaced file's permission bits are kept.
async fn commit_remote(sftp: &SftpSession, part: &str, target: &str, replace: bool) -> Result<()> {
    if replace {
        if let Some(mode) = sftp.metadata(target).await.ok().and_then(|m| m.permissions) {
            let attrs = FileAttributes {
                permissions: Some(mode & 0o7777),
                ..FileAttributes::empty()
            };
            let _ = sftp.set_metadata(part, attrs).await;
        }
    }
    match sftp.rename(part, target).await {
        Ok(()) => Ok(()),
        Err(_) if replace && sftp.try_exists(target).await.unwrap_or(false) => {
            sftp.remove_file(target).await.map_err(sftp_err)?;
            sftp.rename(part, target).await.map_err(sftp_err)
        }
        Err(e) => Err(sftp_err(e)),
    }
}

/// Uploads one file through a temporary name next to `target`, so an
/// interrupted transfer never truncates or replaces the existing file; the
/// partial file is removed on failure or cancel.
async fn upload_file(
    sftp: &SftpSession,
    local: &Path,
    target: &str,
    replace: bool,
    p: &mut Progress<'_>,
) -> Result<()> {
    let (dir, name) = split_remote(target);
    let part = join(dir, &part_name(name, &part_tag()));
    let r = async {
        let mut src = tokio::fs::File::open(local).await?;
        let mut dst = sftp.create(part.clone()).await.map_err(sftp_err)?;
        copy(&mut src, &mut dst, target, p).await?;
        dst.shutdown().await?;
        Ok(())
    }
    .await;
    if let Err(e) = r {
        let _ = sftp.remove_file(part).await;
        return Err(e);
    }
    let r = commit_remote(sftp, &part, target, replace).await;
    // The old file was removed but the rename still failed: the finished
    // upload under its temporary name is then the only copy, so it stays.
    if r.is_err() && sftp.try_exists(target).await.unwrap_or(true) {
        let _ = sftp.remove_file(part).await;
    }
    r
}

/// Uploads a local file or directory into `remote_dir`; returns the remote path.
/// An existing folder is merged into, with the conflict policy applied per file.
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
    let policy = p.conflict;
    if !local.is_dir() {
        let size = std::fs::metadata(local)?.len();
        p.total += size;
        let target = match remote_target(sftp, remote_dir, &name, policy, false).await {
            Some((target, replace)) => {
                upload_file(sftp, local, &target, replace, p).await?;
                target
            }
            None => {
                let target = join(remote_dir, &name);
                p.add(size, &target, false)?;
                target
            }
        };
        p.add(0, &target, true)?;
        return Ok(target);
    }

    let mut root = join(remote_dir, &name);
    // A file is in the way of the folder: "rename" picks a free name, the
    // other policies fail at mkdir rather than delete it.
    if let Ok(m) = sftp.metadata(root.clone()).await {
        if !m.is_dir() && policy == Conflict::Rename {
            root = unique_remote(sftp, remote_dir, &name).await;
        }
    }
    // Walk the local tree first to know the total: (local, remote folder, name, size).
    let mut files: Vec<(PathBuf, String, String, Option<u64>)> = Vec::new();
    let mut stack = vec![(local.to_path_buf(), root.clone())];
    while let Some((dir, rdir)) = stack.pop() {
        for e in std::fs::read_dir(&dir)?.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            let ft = e.file_type()?;
            if ft.is_dir() {
                stack.push((e.path(), join(&rdir, &n)));
                files.push((e.path(), rdir.clone(), n, None));
            } else if ft.is_file() {
                files.push((e.path(), rdir.clone(), n, Some(e.metadata()?.len())));
            }
        }
    }
    p.total += files.iter().filter_map(|(_, _, _, s)| *s).sum::<u64>();
    // Folders this transfer created: files in them need no existence check.
    let mut fresh = HashSet::new();
    if !sftp.try_exists(root.clone()).await.unwrap_or(false) {
        sftp.create_dir(root.clone()).await.map_err(sftp_err)?;
        fresh.insert(root.clone());
    }
    for (lpath, rdir, n, size) in &files {
        let is_fresh = fresh.contains(rdir);
        match size {
            None => {
                let rpath = join(rdir, n);
                if is_fresh || !sftp.try_exists(rpath.clone()).await.unwrap_or(false) {
                    sftp.create_dir(rpath.clone()).await.map_err(sftp_err)?;
                    fresh.insert(rpath);
                }
            }
            Some(size) => match remote_target(sftp, rdir, n, policy, is_fresh).await {
                Some((target, replace)) => upload_file(sftp, lpath, &target, replace, p).await?,
                None => p.add(*size, &join(rdir, n), false)?,
            },
        }
    }
    p.add(0, &root, true)?;
    Ok(root)
}

/// Copies a remote file or directory into `dest_dir` on the same server
/// (SFTP has no copy request, so the bytes go through this machine); returns
/// the new path. Like an upload: an existing folder is merged into, the
/// conflict policy applies per file, and each file is written under a
/// temporary name first. A copy into its own folder always gets a new name.
pub async fn copy_remote(
    sftp: &SftpSession,
    src: &str,
    dest_dir: &str,
    p: &mut Progress<'_>,
) -> Result<String> {
    // Compare resolved folders: "~/", ".", "//" or a relative path must not
    // look different from the source folder, or "overwrite" would replace the source.
    let src = src.trim_end_matches('/');
    let (parent, name) = split_remote(src);
    let name = name.to_string();
    let src = join(&sftp.canonicalize(parent).await.map_err(sftp_err)?, &name);
    let dest = sftp.canonicalize(dest_dir).await.map_err(sftp_err)?;
    if dest == src || dest.starts_with(&format!("{src}/")) {
        return Err(Error::coded(
            "sftp.copy_into_itself",
            "a folder cannot be copied into itself",
        ));
    }
    let beside = join(&dest, &name) == src;
    let policy = if beside { Conflict::Rename } else { p.conflict };
    let tree = remote_tree(sftp, &src).await?;
    p.total += tree.iter().filter_map(|(_, _, s)| *s).sum::<u64>();

    // A single file.
    if let [(_, rel, Some(size))] = tree.as_slice() {
        if rel.is_empty() {
            let target = match remote_target(sftp, &dest, &name, policy, false).await {
                Some((target, replace)) => {
                    copy_file_remote(sftp, &src, &target, replace, p).await?;
                    target
                }
                None => {
                    let target = join(&dest, &name);
                    p.add(*size, &target, false)?;
                    target
                }
            };
            p.add(0, &target, true)?;
            return Ok(target);
        }
    }

    let mut root = join(&dest, &name);
    if beside {
        root = unique_remote(sftp, &dest, &name).await;
    } else if let Ok(m) = sftp.metadata(root.clone()).await {
        // A file is in the way of the folder: as for uploads.
        if !m.is_dir() && policy == Conflict::Rename {
            root = unique_remote(sftp, &dest, &name).await;
        }
    }
    let mut fresh = HashSet::new();
    if !sftp.try_exists(root.clone()).await.unwrap_or(false) {
        sftp.create_dir(root.clone()).await.map_err(sftp_err)?;
        fresh.insert(root.clone());
    }
    for (from, rel, size) in &tree {
        if rel.is_empty() {
            continue;
        }
        let (rdir, n) = match rel.rsplit_once('/') {
            Some((d, n)) => (join(&root, d), n),
            None => (root.clone(), rel.as_str()),
        };
        let is_fresh = fresh.contains(&rdir);
        match size {
            None => {
                let to = join(&rdir, n);
                if is_fresh || !sftp.try_exists(to.clone()).await.unwrap_or(false) {
                    sftp.create_dir(to.clone()).await.map_err(sftp_err)?;
                    fresh.insert(to);
                }
            }
            Some(size) => match remote_target(sftp, &rdir, n, policy, is_fresh).await {
                Some((target, replace)) => {
                    copy_file_remote(sftp, from, &target, replace, p).await?
                }
                None => p.add(*size, &join(&rdir, n), false)?,
            },
        }
    }
    p.add(0, &root, true)?;
    Ok(root)
}

/// [`upload_file`] with a remote source: through a temporary name next to
/// `target`, keeping the source's permission bits (scripts stay executable).
async fn copy_file_remote(
    sftp: &SftpSession,
    from: &str,
    target: &str,
    replace: bool,
    p: &mut Progress<'_>,
) -> Result<()> {
    let (dir, name) = split_remote(target);
    let part = join(dir, &part_name(name, &part_tag()));
    let r = async {
        let mut src = sftp.open(from).await.map_err(sftp_err)?;
        let mut dst = sftp.create(part.clone()).await.map_err(sftp_err)?;
        copy(&mut src, &mut dst, target, p).await?;
        dst.shutdown().await?;
        if let Some(mode) = sftp.metadata(from).await.ok().and_then(|m| m.permissions) {
            let attrs = FileAttributes {
                permissions: Some(mode & 0o7777),
                ..FileAttributes::empty()
            };
            let _ = sftp.set_metadata(part.clone(), attrs).await;
        }
        Ok(())
    }
    .await;
    if let Err(e) = r {
        let _ = sftp.remove_file(part).await;
        return Err(e);
    }
    let r = commit_remote(sftp, &part, target, replace).await;
    if r.is_err() && sftp.try_exists(target).await.unwrap_or(true) {
        let _ = sftp.remove_file(part).await;
    }
    r
}

/// The start of a remote file for viewing: up to `max` bytes, and whether it is longer.
pub async fn read_head(sftp: &SftpSession, path: &str, max: usize) -> Result<(Vec<u8>, u64, bool)> {
    let size = sftp.metadata(path).await.map_err(sftp_err)?.len();
    let mut f = sftp.open(path).await.map_err(sftp_err)?;
    let mut out = Vec::with_capacity(max.min(size as usize));
    let mut buf = vec![0u8; CHUNK.min(max.max(1))];
    while out.len() < max {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        out.extend_from_slice(&buf[..n.min(max - out.len())]);
    }
    let truncated = (out.len() as u64) < size;
    Ok((out, size, truncated))
}

/// Remote counterpart of [`unique`].
async fn unique_remote(sftp: &SftpSession, dir: &str, name: &str) -> String {
    let first = join(dir, name);
    if !sftp.try_exists(first.clone()).await.unwrap_or(false) {
        return first;
    }
    for i in 1..1000 {
        let candidate = join(dir, &numbered(name, i));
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
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    (1..)
        .map(|i| path.with_file_name(numbered(&name, i)))
        .find(|p| !p.exists())
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_names_that_are_paths() {
        for bad in ["", ".", "..", "../x", "/etc/passwd", "a/b", "a\\b", "x\0y"] {
            assert!(!safe_name(bad), "{bad:?}");
        }
        for ok in ["file.txt", ".bashrc", "..hidden", "имя файла"] {
            assert!(safe_name(ok), "{ok:?}");
        }
    }

    #[test]
    fn conflict_setting_and_resolution() {
        assert_eq!(Conflict::from_config("overwrite"), Conflict::Overwrite);
        assert_eq!(Conflict::from_config("skip"), Conflict::Skip);
        assert_eq!(Conflict::from_config("rename"), Conflict::Rename);
        assert_eq!(
            Conflict::from_config("ask"),
            Conflict::Rename,
            "unknown → safe default"
        );
        for c in [Conflict::Rename, Conflict::Overwrite, Conflict::Skip] {
            assert_eq!(c.resolve(false), Resolution::Write, "{c:?}");
        }
        assert_eq!(Conflict::Rename.resolve(true), Resolution::Rename);
        assert_eq!(Conflict::Overwrite.resolve(true), Resolution::Replace);
        assert_eq!(Conflict::Skip.resolve(true), Resolution::Skip);
    }

    #[test]
    fn temp_and_numbered_names() {
        assert_eq!(part_name("a.txt", "1234abcd"), ".a.txt.orbit-part-1234abcd");
        let (a, b) = (part_tag(), part_tag());
        assert_eq!(a.len(), 8);
        assert_ne!(a, b);
        assert!(safe_name(&part_name("report.pdf", &a)));

        assert_eq!(numbered("a.txt", 1), "a (1).txt");
        assert_eq!(numbered("a.tar.gz", 2), "a.tar (2).gz");
        assert_eq!(numbered(".bashrc", 1), ".bashrc (1)");
        assert_eq!(numbered("Makefile", 3), "Makefile (3)");

        assert_eq!(split_remote("/home/u/a.txt"), ("/home/u", "a.txt"));
        assert_eq!(split_remote("/a.txt"), ("/", "a.txt"));
        assert_eq!(split_remote("a.txt"), (".", "a.txt"));
    }

    fn temp_dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("orbit-transfer-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// An SFTP session to an in-process server over the local filesystem.
    async fn session() -> SftpSession {
        let (client, server) = tokio::io::duplex(1 << 20);
        russh_sftp::server::run(server, crate::sftp::fs_server::FsSftp::default()).await;
        SftpSession::new(client).await.unwrap()
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn folder_upload_applies_conflict_policy_per_file() {
        let s = session().await;
        let dir = temp_dir();
        let local = dir.join("src");
        std::fs::create_dir_all(local.join("sub")).unwrap();
        std::fs::write(local.join("a.txt"), b"new a").unwrap();
        std::fs::write(local.join("sub/b.txt"), b"new b").unwrap();
        let remote = dir.join("remote");
        std::fs::create_dir_all(remote.join("src/sub")).unwrap();
        std::fs::write(remote.join("src/a.txt"), b"old a").unwrap();
        let remote_dir = remote.to_string_lossy().into_owned();

        let cancel = AtomicBool::new(false);
        let emit = |_: TransferEvent| {};
        let run = |conflict| {
            let mut p = Progress::new(&cancel, &emit);
            p.conflict = conflict;
            p
        };

        // Rename: the existing file is kept, the new one gets a numbered name.
        upload(&s, &local, &remote_dir, &mut run(Conflict::Rename))
            .await
            .unwrap();
        assert_eq!(names(&remote.join("src")), ["a (1).txt", "a.txt", "sub"]);
        assert_eq!(std::fs::read(remote.join("src/a.txt")).unwrap(), b"old a");
        assert_eq!(
            std::fs::read(remote.join("src/sub/b.txt")).unwrap(),
            b"new b"
        );

        // Skip: nothing changes.
        std::fs::write(local.join("a.txt"), b"newer a").unwrap();
        upload(&s, &local, &remote_dir, &mut run(Conflict::Skip))
            .await
            .unwrap();
        assert_eq!(names(&remote.join("src")), ["a (1).txt", "a.txt", "sub"]);
        assert_eq!(std::fs::read(remote.join("src/a.txt")).unwrap(), b"old a");

        // Overwrite: replaced in place, keeping the old file's mode; no temp files left.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let perms = std::fs::Permissions::from_mode(0o640);
            std::fs::set_permissions(remote.join("src/a.txt"), perms).unwrap();
        }
        upload(&s, &local, &remote_dir, &mut run(Conflict::Overwrite))
            .await
            .unwrap();
        assert_eq!(names(&remote.join("src")), ["a (1).txt", "a.txt", "sub"]);
        assert_eq!(std::fs::read(remote.join("src/a.txt")).unwrap(), b"newer a");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(remote.join("src/a.txt"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o640);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancelled_transfers_keep_the_existing_file() {
        let s = session().await;
        let dir = temp_dir();
        let big: Vec<u8> = (0..700_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(dir.join("big.bin"), &big).unwrap();
        let remote = dir.join("remote");
        std::fs::create_dir_all(&remote).unwrap();
        std::fs::write(remote.join("big.bin"), b"good").unwrap();
        let local = dir.join("local");
        std::fs::create_dir_all(&local).unwrap();
        std::fs::write(local.join("big.bin"), b"good").unwrap();

        let cancel = AtomicBool::new(true);
        let emit = |_: TransferEvent| {};
        let mut p = Progress::new(&cancel, &emit);
        p.conflict = Conflict::Overwrite;

        let r = upload(&s, &dir.join("big.bin"), &remote.to_string_lossy(), &mut p).await;
        assert_eq!(r.unwrap_err().code(), Some("transfer.cancelled"));
        assert_eq!(names(&remote), ["big.bin"], "no partial file left");
        assert_eq!(std::fs::read(remote.join("big.bin")).unwrap(), b"good");

        let r = download(&s, &dir.join("big.bin").to_string_lossy(), &local, &mut p).await;
        assert_eq!(r.unwrap_err().code(), Some("transfer.cancelled"));
        assert_eq!(names(&local), ["big.bin"], "no partial file left");
        assert_eq!(std::fs::read(local.join("big.bin")).unwrap(), b"good");

        // Completed transfers replace the file and leave no temp files.
        cancel.store(false, Ordering::Relaxed);
        upload(&s, &dir.join("big.bin"), &remote.to_string_lossy(), &mut p)
            .await
            .unwrap();
        assert_eq!(names(&remote), ["big.bin"]);
        assert_eq!(std::fs::read(remote.join("big.bin")).unwrap(), big);
        download(&s, &dir.join("big.bin").to_string_lossy(), &local, &mut p)
            .await
            .unwrap();
        assert_eq!(names(&local), ["big.bin"]);
        assert_eq!(std::fs::read(local.join("big.bin")).unwrap(), big);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
