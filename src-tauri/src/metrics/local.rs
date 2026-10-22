use std::time::Instant;

use sysinfo::{Disks, Networks, ProcessesToUpdate, System};

use super::{is_noise_fs, DiskUsage, ProcessInfo, Snapshot, TOP_PROCESSES};

pub struct LocalSampler {
    sys: System,
    nets: Networks,
    disks: Disks,
    last: Instant,
    ticks: u32,
    host: String,
    os: String,
}

impl LocalSampler {
    pub fn new() -> Self {
        let mut sys = System::new();
        sys.refresh_cpu_usage();
        Self {
            sys,
            nets: Networks::new_with_refreshed_list(),
            disks: Disks::new_with_refreshed_list(),
            last: Instant::now(),
            ticks: 0,
            host: System::host_name().unwrap_or_default(),
            os: System::long_os_version().unwrap_or_default(),
        }
    }

    pub fn sample(&mut self, with_procs: bool) -> Snapshot {
        let dt = self.last.elapsed().as_secs_f64().max(0.001);
        self.last = Instant::now();
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();
        self.nets.refresh(true);
        // Disk sizes change slowly; refresh every ~10 samples.
        if self.ticks % 10 == 0 {
            self.disks.refresh(true);
        }
        self.ticks = self.ticks.wrapping_add(1);

        let (mut rx, mut tx) = (0u64, 0u64);
        for (name, data) in self.nets.list() {
            if name == "lo" || name.starts_with("lo0") || name.starts_with("Loopback") {
                continue;
            }
            rx += data.received();
            tx += data.transmitted();
        }

        let mut disks: Vec<DiskUsage> = Vec::new();
        for d in self.disks.list() {
            let mount = d.mount_point().to_string_lossy().into_owned();
            let fs = d.file_system().to_string_lossy().into_owned();
            if d.total_space() == 0
                || is_noise_fs(&fs, &mount)
                || disks.iter().any(|x| x.mount == mount)
            {
                continue;
            }
            disks.push(DiskUsage {
                mount,
                fs,
                total: d.total_space(),
                used: d.total_space().saturating_sub(d.available_space()),
            });
        }

        let procs = if with_procs {
            self.sys.refresh_processes(ProcessesToUpdate::All, true);
            let mut p: Vec<ProcessInfo> = self
                .sys
                .processes()
                .values()
                .map(|p| ProcessInfo {
                    pid: p.pid().as_u32(),
                    name: p.name().to_string_lossy().into_owned(),
                    cpu: p.cpu_usage(),
                    mem: p.memory(),
                })
                .collect();
            p.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.mem.cmp(&a.mem)));
            p.truncate(TOP_PROCESSES);
            p
        } else {
            Vec::new()
        };

        let load = System::load_average();
        Snapshot {
            host: self.host.clone(),
            os: self.os.clone(),
            cpu: self.sys.global_cpu_usage(),
            cores: self.sys.cpus().iter().map(|c| c.cpu_usage()).collect(),
            mem_total: self.sys.total_memory(),
            mem_used: self.sys.used_memory(),
            swap_total: self.sys.total_swap(),
            swap_used: self.sys.used_swap(),
            disks,
            rx_rate: rx as f64 / dt,
            tx_rate: tx as f64 / dt,
            load: (cfg!(unix)).then_some([load.one, load.five, load.fifteen]),
            uptime: System::uptime(),
            procs,
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn samples_something() {
        let mut s = super::LocalSampler::new();
        std::thread::sleep(std::time::Duration::from_millis(250));
        let snap = s.sample(true);
        assert!(snap.mem_total > 0);
        assert!(!snap.cores.is_empty());
        assert!((0.0..=100.0).contains(&snap.cpu));
        assert!(!snap.procs.is_empty());
    }
}
