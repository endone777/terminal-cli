use serde::Serialize;

/// True when running inside Windows Subsystem for Linux.
pub fn is_wsl() -> bool {
    cfg!(target_os = "linux")
        && (std::env::var_os("WSL_DISTRO_NAME").is_some()
            || std::fs::read_to_string("/proc/sys/kernel/osrelease")
                .map(|r| r.to_lowercase().contains("microsoft"))
                .unwrap_or(false))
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
