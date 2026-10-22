//! Metrics subscriptions: a background sampler per subscription streams snapshots.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tauri::ipc::Channel;
use tauri::State;

use crate::error::{Error, Result};
use crate::metrics::local::LocalSampler;
use crate::metrics::remote;
use crate::metrics::MetricsEvent;
use crate::session::SessionManager;
use crate::ssh::client::Connection;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MetricsSource {
    Local,
    #[serde(rename_all = "camelCase")]
    Session {
        session_id: String,
    },
}

enum Stop {
    Flag(Arc<AtomicBool>),
    Task(tauri::async_runtime::JoinHandle<()>),
}

#[derive(Default)]
pub struct MetricsHub {
    subs: Mutex<HashMap<String, Stop>>,
}

impl MetricsHub {
    fn add(&self, stop: Stop) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        self.subs.lock().unwrap().insert(id.clone(), stop);
        id
    }

    fn remove(&self, id: &str) {
        match self.subs.lock().unwrap().remove(id) {
            Some(Stop::Flag(f)) => f.store(true, Ordering::Relaxed),
            Some(Stop::Task(t)) => t.abort(),
            None => {}
        }
    }
}

#[tauri::command]
pub fn metrics_subscribe(
    hub: State<'_, Arc<MetricsHub>>,
    manager: State<'_, Arc<SessionManager>>,
    source: MetricsSource,
    interval_ms: u32,
    procs: bool,
    on_event: Channel<MetricsEvent>,
) -> Result<String> {
    let interval = Duration::from_millis(interval_ms.clamp(500, 60_000) as u64);
    match source {
        MetricsSource::Local => Ok(hub.add(Stop::Flag(spawn_local(interval, procs, on_event)))),
        MetricsSource::Session { session_id } => {
            let conn = manager
                .with(&session_id, |s| Ok(s.ssh_connection()))?
                .ok_or_else(|| Error::Other("not an SSH session".into()))?;
            let task = tauri::async_runtime::spawn(run_remote(conn, interval, procs, on_event));
            Ok(hub.add(Stop::Task(task)))
        }
    }
}

#[tauri::command]
pub fn metrics_unsubscribe(hub: State<'_, Arc<MetricsHub>>, id: String) {
    hub.remove(&id);
}

fn spawn_local(interval: Duration, procs: bool, events: Channel<MetricsEvent>) -> Arc<AtomicBool> {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    std::thread::Builder::new()
        .name("metrics-local".into())
        .spawn(move || {
            let mut sampler = LocalSampler::new();
            // CPU usage needs two readings; take the first one quickly.
            std::thread::sleep(Duration::from_millis(300));
            while !flag.load(Ordering::Relaxed) {
                let snapshot = sampler.sample(procs);
                if events.send(MetricsEvent::Sample { snapshot }).is_err() {
                    break;
                }
                std::thread::sleep(interval);
            }
        })
        .expect("spawn metrics thread");
    stop
}

async fn run_remote(
    conn: Arc<Connection>,
    interval: Duration,
    procs: bool,
    events: Channel<MetricsEvent>,
) {
    let emit = |e: MetricsEvent| events.send(e).is_ok();
    if let Err(e) = remote::stream(&conn, interval, procs, emit).await {
        log::info!("remote metrics stopped: {e}");
    }
}
