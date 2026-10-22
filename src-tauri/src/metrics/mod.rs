//! Resource metrics: local (sysinfo) and remote (agentless, over an SSH exec channel).

pub mod local;
pub mod remote;

use serde::Serialize;

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiskUsage {
    pub mount: String,
    pub fs: String,
    pub total: u64,
    pub used: u64,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub pid: u32,
    pub name: String,
    /// Percent of one core (can exceed 100 for multi-threaded processes).
    pub cpu: f32,
    /// Resident memory in bytes.
    pub mem: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub host: String,
    pub os: String,
    /// Overall CPU usage, 0–100.
    pub cpu: f32,
    pub cores: Vec<f32>,
    pub mem_total: u64,
    pub mem_used: u64,
    pub swap_total: u64,
    pub swap_used: u64,
    pub disks: Vec<DiskUsage>,
    /// Bytes per second, summed over non-loopback interfaces.
    pub rx_rate: f64,
    pub tx_rate: f64,
    pub load: Option<[f64; 3]>,
    pub uptime: u64,
    /// Top processes by CPU; empty unless requested.
    pub procs: Vec<ProcessInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MetricsEvent {
    Sample {
        snapshot: Snapshot,
    },
    /// The source cannot be monitored (e.g. a non-Linux server).
    Unsupported {
        reason: String,
    },
}

pub const TOP_PROCESSES: usize = 40;

/// Pseudo and virtual filesystems that only clutter a disk list.
pub fn is_noise_fs(fs: &str, mount: &str) -> bool {
    const FS: &[&str] = &[
        "tmpfs",
        "devtmpfs",
        "overlay",
        "squashfs",
        "proc",
        "sysfs",
        "cgroup",
        "cgroup2",
        "devpts",
        "mqueue",
        "debugfs",
        "tracefs",
        "securityfs",
        "pstore",
        "bpf",
        "autofs",
        "fusectl",
        "configfs",
        "efivarfs",
        "ramfs",
        "nsfs",
        "hugetlbfs",
        "binfmt_misc",
    ];
    FS.contains(&fs)
        || mount.starts_with("/snap/")
        || mount.starts_with("/sys")
        || mount.starts_with("/proc")
        || mount.starts_with("/run")
        || mount.starts_with("/dev")
        || mount.starts_with("/usr/lib/wsl")
        || mount.starts_with("/mnt/wsl")
        || mount == "/init"
}
