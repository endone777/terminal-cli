//! Agentless remote metrics: a shell loop on the server prints /proc snapshots
//! between markers; deltas (CPU, network, per-process CPU) are computed here.

use std::collections::HashMap;
use std::time::Duration;

use russh::ChannelMsg;

use super::{is_noise_fs, DiskUsage, MetricsEvent, ProcessInfo, Snapshot, TOP_PROCESSES};
use crate::error::{other, Result};
use crate::ssh::client::{ClosingChannel, Connection};

/// Runs the sampling loop on `conn` until `emit` returns false or the channel ends.
/// One exec channel serves the whole subscription; it is closed on the server
/// whenever this returns or is cancelled (the subscriber's task is aborted).
pub async fn stream(
    conn: &Connection,
    interval: Duration,
    procs: bool,
    emit: impl Fn(MetricsEvent) -> bool,
) -> Result<()> {
    let mut channel = ClosingChannel::open(conn).await?;
    let secs = interval.as_secs().max(1) as u32;
    channel
        .exec(true, script(secs, procs))
        .await
        .map_err(other)?;

    let mut parser = RemoteParser::default();
    let mut buf = String::new();
    let mut have_info = false;
    while let Some(msg) = channel.wait().await {
        let data = match msg {
            ChannelMsg::Data { data } => data,
            ChannelMsg::ExitStatus { .. } | ChannelMsg::Eof | ChannelMsg::Close => break,
            _ => continue,
        };
        buf.push_str(&String::from_utf8_lossy(&data));
        while let Some(end) = buf.find("@@END\n") {
            let block: String = buf.drain(..end + "@@END\n".len()).collect();
            if !have_info {
                parser.info(&block);
                have_info = true;
            }
            let event = match parser.sample(&block) {
                Some(snapshot) => MetricsEvent::Sample { snapshot },
                None => MetricsEvent::Unsupported {
                    reason: "the server has no Linux /proc".into(),
                },
            };
            let unsupported = matches!(event, MetricsEvent::Unsupported { .. });
            if !emit(event) || unsupported {
                return Ok(());
            }
        }
        // Guard against a server that never prints markers.
        if buf.len() > 4 * 1024 * 1024 {
            buf.clear();
        }
    }
    Ok(())
}

/// The loop sent to the server. Only POSIX sh + /proc are required.
pub fn script(interval_secs: u32, with_procs: bool) -> String {
    let procs = if with_procs {
        "echo @@PROCS; cat /proc/[0-9]*/stat 2>/dev/null;"
    } else {
        ""
    };
    format!(
        "export LC_ALL=C; \
         echo @@INFO; uname -n; uname -sr; getconf CLK_TCK 2>/dev/null || echo 100; getconf PAGESIZE 2>/dev/null || echo 4096; \
         while :; do \
           echo @@STAT; grep '^cpu' /proc/stat; \
           echo @@MEM; grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo; \
           echo @@NET; cat /proc/net/dev; \
           echo @@LOAD; cat /proc/loadavg; \
           echo @@UP; cat /proc/uptime; \
           echo @@DF; df -kPT 2>/dev/null || df -kP 2>/dev/null; \
           {procs} \
           echo @@END; sleep {interval_secs}; \
         done"
    )
}

#[derive(Default)]
struct CpuTimes {
    total: u64,
    idle: u64,
}

pub struct RemoteParser {
    host: String,
    os: String,
    clk_tck: f64,
    page_size: u64,
    prev_cpu: Vec<CpuTimes>,
    prev_net: Option<(u64, u64, f64)>,
    prev_procs: HashMap<u32, u64>,
    prev_uptime: Option<f64>,
}

impl Default for RemoteParser {
    fn default() -> Self {
        Self {
            host: String::new(),
            os: String::new(),
            clk_tck: 100.0,
            page_size: 4096,
            prev_cpu: Vec::new(),
            prev_net: None,
            prev_procs: HashMap::new(),
            prev_uptime: None,
        }
    }
}

/// Splits a block into `@@SECTION` → lines.
fn sections(block: &str) -> HashMap<&str, Vec<&str>> {
    let mut out: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut current = "";
    for line in block.lines() {
        if let Some(name) = line.strip_prefix("@@") {
            current = name.trim();
            out.entry(current).or_default();
        } else if !current.is_empty() {
            out.entry(current).or_default().push(line);
        }
    }
    out
}

fn nums(line: &str) -> Vec<u64> {
    line.split_whitespace()
        .filter_map(|w| w.parse().ok())
        .collect()
}

impl RemoteParser {
    /// Feeds the one-time `@@INFO` block.
    pub fn info(&mut self, block: &str) {
        let s = sections(block);
        if let Some(lines) = s.get("INFO") {
            self.host = lines
                .first()
                .map(|l| l.trim().to_string())
                .unwrap_or_default();
            self.os = lines
                .get(1)
                .map(|l| l.trim().to_string())
                .unwrap_or_default();
            if let Some(t) = lines.get(2).and_then(|l| l.trim().parse::<f64>().ok()) {
                self.clk_tck = t.max(1.0);
            }
            if let Some(p) = lines.get(3).and_then(|l| l.trim().parse::<u64>().ok()) {
                self.page_size = p.max(1);
            }
        }
    }

    /// Parses one `@@STAT … @@END` block. `None` if the server has no usable /proc.
    pub fn sample(&mut self, block: &str) -> Option<Snapshot> {
        let s = sections(block);
        let stat = s.get("STAT").filter(|l| !l.is_empty())?;

        // CPU: the first line is the total, then cpu0, cpu1, …
        let mut usages = Vec::new();
        let mut current = Vec::new();
        for (i, line) in stat.iter().enumerate() {
            let v = nums(line);
            if v.len() < 4 {
                continue;
            }
            // user nice system idle iowait irq softirq steal (guest is already in user)
            let total: u64 = v.iter().take(8).sum();
            let idle = v[3] + v.get(4).copied().unwrap_or(0);
            let prev = self.prev_cpu.get(i);
            let usage = match prev {
                Some(p) if total > p.total => {
                    let dt = (total - p.total) as f64;
                    let di = idle.saturating_sub(p.idle) as f64;
                    ((1.0 - di / dt) * 100.0).clamp(0.0, 100.0) as f32
                }
                _ => 0.0,
            };
            usages.push(usage);
            current.push(CpuTimes { total, idle });
        }
        self.prev_cpu = current;
        let cpu = usages.first().copied().unwrap_or(0.0);
        let cores = usages.into_iter().skip(1).collect();

        // Memory (kB).
        let mut mem: HashMap<&str, u64> = HashMap::new();
        for line in s.get("MEM").into_iter().flatten() {
            if let Some((k, v)) = line.split_once(':') {
                if let Some(n) = nums(v).first() {
                    mem.insert(k.trim(), n * 1024);
                }
            }
        }
        let mem_total = mem.get("MemTotal").copied().unwrap_or(0);
        let mem_used =
            mem_total.saturating_sub(mem.get("MemAvailable").copied().unwrap_or(mem_total));
        let swap_total = mem.get("SwapTotal").copied().unwrap_or(0);
        let swap_used =
            swap_total.saturating_sub(mem.get("SwapFree").copied().unwrap_or(swap_total));

        // Uptime doubles as the clock for rate calculations.
        let uptime_f = s
            .get("UP")
            .and_then(|l| l.first())
            .and_then(|l| l.split_whitespace().next())
            .and_then(|w| w.parse::<f64>().ok())
            .unwrap_or(0.0);
        let dt = self.prev_uptime.map(|p| (uptime_f - p).max(0.001));
        self.prev_uptime = Some(uptime_f);

        // Network: "iface: rx_bytes … (8 fields) tx_bytes …"
        let (mut rx, mut tx) = (0u64, 0u64);
        for line in s.get("NET").into_iter().flatten() {
            let Some((name, rest)) = line.split_once(':') else {
                continue;
            };
            if name.trim() == "lo" {
                continue;
            }
            let v = nums(rest);
            if v.len() >= 9 {
                rx += v[0];
                tx += v[8];
            }
        }
        let (rx_rate, tx_rate) = match (self.prev_net, dt) {
            (Some((prx, ptx, _)), Some(dt)) if rx >= prx && tx >= ptx => {
                ((rx - prx) as f64 / dt, (tx - ptx) as f64 / dt)
            }
            _ => (0.0, 0.0),
        };
        self.prev_net = Some((rx, tx, uptime_f));

        let load = s.get("LOAD").and_then(|l| l.first()).and_then(|l| {
            let v: Vec<f64> = l
                .split_whitespace()
                .take(3)
                .filter_map(|w| w.parse().ok())
                .collect();
            (v.len() == 3).then(|| [v[0], v[1], v[2]])
        });

        let disks = parse_df(s.get("DF").map(|v| v.as_slice()).unwrap_or(&[]));

        let procs = match s.get("PROCS") {
            Some(lines) => self.parse_procs(lines, dt),
            None => Vec::new(),
        };

        Some(Snapshot {
            host: self.host.clone(),
            os: self.os.clone(),
            cpu,
            cores,
            mem_total,
            mem_used,
            swap_total,
            swap_used,
            disks,
            rx_rate,
            tx_rate,
            load,
            uptime: uptime_f as u64,
            procs,
        })
    }

    /// `/proc/<pid>/stat`: "pid (comm) state ppid … utime(14) stime(15) … rss(24)".
    fn parse_procs(&mut self, lines: &[&str], dt: Option<f64>) -> Vec<ProcessInfo> {
        let mut seen: HashMap<u32, u64> = HashMap::new();
        let mut out = Vec::new();
        for line in lines {
            let (Some(open), Some(close)) = (line.find('('), line.rfind(')')) else {
                continue;
            };
            let Ok(pid) = line[..open].trim().parse::<u32>() else {
                continue;
            };
            let name = line[open + 1..close].to_string();
            // Fields after ")" start at field 3 (state).
            let rest: Vec<&str> = line[close + 1..].split_whitespace().collect();
            let field = |n: usize| {
                rest.get(n - 3)
                    .and_then(|w| w.parse::<u64>().ok())
                    .unwrap_or(0)
            };
            let ticks = field(14) + field(15);
            let rss = field(24) * self.page_size;
            let cpu = match (self.prev_procs.get(&pid), dt) {
                (Some(&prev), Some(dt)) if ticks >= prev => {
                    ((ticks - prev) as f64 / self.clk_tck / dt * 100.0) as f32
                }
                _ => 0.0,
            };
            seen.insert(pid, ticks);
            out.push(ProcessInfo {
                pid,
                name,
                cpu,
                mem: rss,
            });
        }
        self.prev_procs = seen;
        out.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.mem.cmp(&a.mem)));
        out.truncate(TOP_PROCESSES);
        out
    }
}

/// `df -kPT` (with type) or `df -kP`, in 1K blocks.
fn parse_df(lines: &[&str]) -> Vec<DiskUsage> {
    let mut out: Vec<DiskUsage> = Vec::new();
    let Some(header) = lines.first() else {
        return out;
    };
    let typed = header.contains("Type");
    for line in &lines[1..] {
        let w: Vec<&str> = line.split_whitespace().collect();
        let (fs, rest) = if typed {
            if w.len() < 7 {
                continue;
            }
            (w[1], &w[2..])
        } else {
            if w.len() < 6 {
                continue;
            }
            ("", &w[1..])
        };
        let (Ok(total), Ok(used)) = (rest[0].parse::<u64>(), rest[1].parse::<u64>()) else {
            continue;
        };
        let mount = rest[4..].join(" ");
        let source = w[0];
        let fs = if fs.is_empty() { source } else { fs };
        if total == 0 || is_noise_fs(fs, &mount) || out.iter().any(|d| d.mount == mount) {
            continue;
        }
        out.push(DiskUsage {
            mount,
            fs: fs.to_string(),
            total: total * 1024,
            used: used * 1024,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(cpu: &str, cpu0: &str, rx: u64, tx: u64, up: f64, procs: &str) -> String {
        format!(
            "@@STAT\n{cpu}\n{cpu0}\n\
             @@MEM\nMemTotal:       8000000 kB\nMemAvailable:   6000000 kB\nSwapTotal:      1000000 kB\nSwapFree:        750000 kB\n\
             @@NET\nInter-|   Receive\n face |bytes    packets\n    lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0\n  eth0: {rx} 10 0 0 0 0 0 0 {tx} 10 0 0 0 0 0 0\n\
             @@LOAD\n0.50 0.40 0.30 1/200 1234\n\
             @@UP\n{up} 1000.00\n\
             @@DF\nFilesystem     Type  1024-blocks    Used Available Capacity Mounted on\n/dev/sda1      ext4     1000000  250000    750000      25% /\ntmpfs          tmpfs     100000       0    100000       0% /run\n/dev/sdb1      xfs      2000000 1000000   1000000      50% /data disk\n\
             @@PROCS\n{procs}\n@@END\n"
        )
    }

    #[test]
    fn computes_deltas() {
        let mut p = RemoteParser::default();
        p.info("@@INFO\nweb1\nLinux 6.1.0\n100\n4096\n");
        // pid (comm) state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime … rss is field 24
        let proc_line = |pid: u32, comm: &str, ut: u64, rss: u64| {
            format!("{pid} ({comm}) S 1 1 1 0 -1 0 0 0 0 0 {ut} 0 0 0 20 0 1 0 100 1000 {rss} 0")
        };
        let first = block(
            "cpu  100 0 100 800 0 0 0 0 0 0",
            "cpu0 100 0 100 800 0 0 0 0 0 0",
            1000,
            500,
            100.0,
            &format!(
                "{}\n{}",
                proc_line(1, "init", 10, 100),
                proc_line(42, "my app", 100, 2000)
            ),
        );
        let s1 = p.sample(&first).unwrap();
        assert_eq!(s1.cpu, 0.0, "no previous sample yet");
        assert_eq!(s1.host, "web1");

        // +1000 jiffies total, +500 idle → 50% busy. 2 seconds later.
        let second = block(
            "cpu  300 0 400 1300 0 0 0 0 0 0",
            "cpu0 300 0 400 1300 0 0 0 0 0 0",
            3000,
            1500,
            102.0,
            &format!(
                "{}\n{}",
                proc_line(1, "init", 10, 100),
                proc_line(42, "my app", 200, 2000)
            ),
        );
        let s2 = p.sample(&second).unwrap();
        assert!((s2.cpu - 50.0).abs() < 0.01, "{}", s2.cpu);
        assert_eq!(s2.cores.len(), 1);
        assert_eq!(s2.mem_total, 8_000_000 * 1024);
        assert_eq!(s2.mem_used, 2_000_000 * 1024);
        assert_eq!(s2.swap_used, 250_000 * 1024);
        assert_eq!(
            (s2.rx_rate, s2.tx_rate),
            (1000.0, 500.0),
            "loopback excluded"
        );
        assert_eq!(s2.load, Some([0.5, 0.4, 0.3]));
        assert_eq!(s2.uptime, 102);
        let mounts: Vec<_> = s2.disks.iter().map(|d| d.mount.as_str()).collect();
        assert_eq!(
            mounts,
            ["/", "/data disk"],
            "tmpfs skipped, spaces in mount kept"
        );
        // "my app": 100 ticks over 2 s at 100 Hz = 50% of a core; comm with a space parsed.
        assert_eq!(s2.procs[0].name, "my app");
        assert!((s2.procs[0].cpu - 50.0).abs() < 0.01);
        assert_eq!(s2.procs[0].mem, 2000 * 4096);
    }

    #[test]
    fn no_proc_means_unsupported() {
        let mut p = RemoteParser::default();
        assert!(p.sample("@@STAT\n@@MEM\n@@END\n").is_none());
    }
}

#[cfg(test)]
mod channel_tests {
    use std::sync::Arc;

    use super::*;
    use crate::ssh::auth::{AuthMethod, Credentials};
    use crate::ssh::client::{connect, exec, Target};
    use crate::ssh::prompts::{PromptRequest, ScriptedPrompter};
    use crate::ssh::test_server as ts;

    async fn conn(srv: &ts::TestServer) -> Connection {
        let target = Target {
            host: "127.0.0.1".into(),
            port: srv.port,
            user: ts::USER.into(),
            creds: Credentials {
                method: AuthMethod::Password,
                password: Some(ts::PASSWORD.into()),
                ..Default::default()
            },
            jumps: vec![],
            known_hosts: Some(ts::temp_dir().join("kh")),
        };
        let p = Arc::new(ScriptedPrompter {
            answer: Box::new(|r| {
                matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "save".into())
            }),
        });
        connect(&target, p).await.unwrap()
    }

    async fn wait_closed(srv: &ts::TestServer, n: usize) {
        let start = std::time::Instant::now();
        while srv.closed.lock().unwrap().len() < n {
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "channel left open on the server"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn stopped_subscriptions_close_their_channel() {
        let srv = ts::start(1, None).await;
        let conn = Arc::new(conn(&srv).await);
        for round in 1..=3 {
            // As the metrics command does: a task per subscription, aborted
            // on unsubscribe. (Without /proc the stream ends by itself after
            // the first block; the channel must be closed either way.)
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let c = conn.clone();
            let task = tokio::spawn(async move {
                let _ = stream(&c, Duration::from_secs(1), false, move |e| {
                    tx.send(matches!(e, MetricsEvent::Sample { .. })).is_ok()
                })
                .await;
            });
            tokio::time::timeout(Duration::from_secs(10), rx.recv())
                .await
                .expect("no first block");
            task.abort();
            wait_closed(&srv, round).await;
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn exec_timeout_closes_the_channel() {
        let srv = ts::start(1, None).await;
        let conn = conn(&srv).await;
        let err = exec(&conn, "sleep 20", Duration::from_millis(300), 1024).await;
        assert!(err.is_err());
        wait_closed(&srv, 1).await;
    }
}
