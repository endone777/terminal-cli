use serde::Serialize;

/// True when running inside Windows Subsystem for Linux.
pub fn is_wsl() -> bool {
    cfg!(target_os = "linux")
        && (std::env::var_os("WSL_DISTRO_NAME").is_some()
            || std::fs::read_to_string("/proc/sys/kernel/osrelease")
                .map(|r| r.to_lowercase().contains("microsoft"))
                .unwrap_or(false))
}

/// WebKitGTK's GPU paths misbehave without a real GPU (VMs, Astra Linux):
/// compositing over software GL kept the web process at half a core while
/// idle and let its memory grow for hours. Must run before the webview starts;
/// variables the user set themselves win.
#[cfg(target_os = "linux")]
pub fn tune_webkit(gpu: &str) {
    let set = |name: &str| {
        if std::env::var_os(name).is_none() {
            std::env::set_var(name, "1");
        }
    };
    // The DMA-BUF renderer: blank windows and leaks on many drivers, no gain for a terminal.
    set("WEBKIT_DISABLE_DMABUF_RENDERER");
    if gpu == "off" || (gpu == "auto" && !has_render_node()) {
        set("WEBKIT_DISABLE_COMPOSITING_MODE");
    }
}

/// A DRM render node means a GPU driver; without one, GL is software only.
#[cfg(target_os = "linux")]
fn has_render_node() -> bool {
    std::fs::read_dir("/dev/dri")
        .map(|dir| {
            dir.flatten()
                .any(|e| e.file_name().to_string_lossy().starts_with("renderD"))
        })
        .unwrap_or(false)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub os: &'static str,
    pub wsl: bool,
    /// The window uses the system title bar, so the app must not draw its own controls.
    pub native_decorations: bool,
    /// The OS cannot place a maximized undecorated window correctly (WSLg),
    /// so "maximize" is emulated with fullscreen.
    pub maximize_via_fullscreen: bool,
    /// The window is transparent, so the app can draw rounded corners itself.
    pub transparent: bool,
}

pub fn info() -> PlatformInfo {
    let wsl = is_wsl();
    PlatformInfo {
        os: std::env::consts::OS,
        wsl,
        native_decorations: cfg!(target_os = "macos"),
        maximize_via_fullscreen: wsl,
        transparent: cfg!(target_os = "linux"),
    }
}
