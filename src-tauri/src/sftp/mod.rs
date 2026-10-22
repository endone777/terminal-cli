//! SFTP over an existing SSH connection: browsing, file operations, transfers.

pub mod client;
#[cfg(test)]
pub mod fs_server;
pub mod transfer;
