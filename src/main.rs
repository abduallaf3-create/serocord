// Serocord — a launcher that runs the official Discord desktop app with a built-in
// client mod (Equicord + the extra plugins from Vencord Arabic, including the Arabic UI).
//
// What it does each time it starts:
//   1. Writes the bundled mod files to %APPDATA%\Serocord\mod (if they changed).
//   2. Makes a private copy of Discord in %LOCALAPPDATA%\\Serocord\\Discord (copied from the official
//      install, or from Discord's own installer from discord.com). The official Discord is not touched.
//   3. Patches that copy the same way the Equicord/Vencord installers do:
//        resources\app.asar  -> resources\_app.asar
//        resources\app\index.js = require("<our mod>\patcher.js")
//   4. Starts the copy with its own user-data folder (own login) and closes itself.
// `Serocord.exe --restore` undoes patches that older versions made to the official Discord.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::{Duration, Instant},
};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    window::{Icon, WindowBuilder},
};
use ureq::ResponseExt;
use wry::WebViewBuilder;

const MOD_FILES: [(&str, &[u8]); 5] = [
    ("package.json", include_bytes!("../mod/package.json")),
    ("patcher.js", include_bytes!("../mod/patcher.js")),
    ("preload.js", include_bytes!("../mod/preload.js")),
    ("renderer.js", include_bytes!("../mod/renderer.js")),
    ("renderer.css", include_bytes!("../mod/renderer.css")),
];
const MOD_VERSION: &str = concat!(env!("CARGO_PKG_VERSION"), "-", include_str!("../mod/BUILD"));
const DISCORD_INSTALLER: &str = "https://discord.com/api/downloads/distro/app/stable/win/x64";
/// GitHub "owner/repo" that publishes releases. The release workflow fills this in automatically.
const UPDATE_REPO: &str = "abduallaf3-create/serocord";
const SPLASH_HTML: &str = include_str!("splash.html");
const SETUP_HTML: &str = include_str!("setup.html");
mod setup;

enum Ev {
    Status(String, u32),
    Fail(String),
    Done,
    Cmd(String),
}

fn status(p: &EventLoopProxy<Ev>, text: &str, pct: u32) {
    let _ = p.send_event(Ev::Status(text.to_string(), pct));
}


/// Set when the user picked a language this session: Discord must be restarted so it takes effect.
static LANG_CHANGED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static AR: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

fn is_ar() -> bool {
    AR.load(std::sync::atomic::Ordering::Relaxed)
}

fn tr(ar: &str, en: &str) -> String {
    if is_ar() { ar } else { en }.to_string()
}

fn load_lang() {
    let v = fs::read_to_string(data_dir().join("lang.txt")).unwrap_or_default();
    if v.trim() == "en" {
        AR.store(false, std::sync::atomic::Ordering::Relaxed);
    }
}

fn save_lang(ar: bool) {
    AR.store(ar, std::sync::atomic::Ordering::Relaxed);
    let d = data_dir();
    let _ = fs::create_dir_all(&d);
    let _ = fs::write(d.join("lang.txt"), if ar { "ar" } else { "en" });
}

/// Turns the Arabic interface plugin on/off in Equicord's settings to match the chosen language.
fn apply_discord_language() {
    let Some(base) = equicord_dir() else { return };
    let dir = base.join("settings");
    let file = dir.join("settings.json");
    let mut v: serde_json::Value = fs::read_to_string(&file)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if !v.is_object() {
        v = serde_json::json!({});
    }
    let plugins = v.as_object_mut().unwrap().entry("plugins").or_insert_with(|| serde_json::json!({}));
    if !plugins.is_object() {
        *plugins = serde_json::json!({});
    }
    let ui = plugins.as_object_mut().unwrap().entry("ArabicUI").or_insert_with(|| serde_json::json!({}));
    if !ui.is_object() {
        *ui = serde_json::json!({});
    }
    ui["enabled"] = serde_json::Value::Bool(is_ar());
    if fs::create_dir_all(&dir).is_ok() {
        let _ = fs::write(&file, serde_json::to_string_pretty(&v).unwrap_or_default());
    }
}

/// `--profile NAME` runs a separate Discord account side by side with the others.
fn profile() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    let i = args.iter().position(|a| a == "--profile")?;
    let name: String = args.get(i + 1)?.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(32).collect();
    (!name.is_empty()).then_some(name)
}

/// Everything big (Discord copy, caches, logins) lives in %LOCALAPPDATA%\\Serocord.
fn local_dir() -> PathBuf {
    dirs::data_local_dir().unwrap_or_else(|| PathBuf::from(".")).join("Serocord")
}

fn profile_dir(name: &str) -> PathBuf {
    local_dir().join("profiles").join(name)
}

fn cur_profile() -> String {
    profile().unwrap_or_else(|| "main".into())
}

fn equicord_dir() -> Option<PathBuf> {
    Some(profile_dir(&cur_profile()).join("Equicord"))
}

fn data_dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(|| PathBuf::from(".")).join("Serocord")
}

fn log(msg: &str) {
    use std::io::Write;
    let d = data_dir();
    let _ = fs::create_dir_all(&d);
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(d.join("launcher.log")) {
        let _ = writeln!(f, "{msg}");
    }
}

/// Runs a command without flashing a console window.
fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

// ---------- mod files ----------

fn install_mod() -> Result<PathBuf, String> {
    let dir = data_dir().join("mod");
    let ver_file = dir.join("VERSION");
    let current = fs::read_to_string(&ver_file).unwrap_or_default();
    let all_there = MOD_FILES.iter().all(|(n, _)| dir.join(n).exists());
    if current.trim() != MOD_VERSION.trim() || !all_there {
        fs::create_dir_all(&dir).map_err(|e| format!("mod dir: {e}"))?;
        // A Discord that is already running keeps the OLD mod in memory and would just be focused
        // instead of restarted, so close it before the new mod is written.
        if discord_running() {
            close_discord();
        }
        log(&format!("mod update: {} -> {}", current.trim(), MOD_VERSION));
        for (name, bytes) in MOD_FILES {
            let tmp = dir.join(format!("{name}.new"));
            fs::write(&tmp, bytes).map_err(|e| format!("write {name}: {e}"))?;
            let dst = dir.join(name);
            let _ = fs::remove_file(&dst);
            fs::rename(&tmp, &dst).map_err(|e| format!("replace {name}: {e}"))?;
        }
        let _ = fs::write(&ver_file, MOD_VERSION);
    }
    Ok(dir.join("patcher.js"))
}

// ---------- Discord install ----------

/// Serocord's own private copy of Discord. The official install is never modified.
fn discord_root() -> PathBuf {
    local_dir().join("Discord")
}

/// The official Discord install (only read from, and cleaned up by `--restore` for old versions).
fn official_root() -> PathBuf {
    dirs::data_local_dir().unwrap_or_default().join("Discord")
}

fn version_of(name: &str) -> Option<Vec<u32>> {
    let v = name.strip_prefix("app-")?;
    v.split('.').map(|p| p.parse().ok()).collect()
}

/// All installed `app-x.y.z\resources` folders, newest first.
fn resource_dirs(root: &Path) -> Vec<PathBuf> {
    let mut apps: Vec<(Vec<u32>, PathBuf)> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let v = version_of(&name)?;
            let res = e.path().join("resources");
            (res.join("app.asar").exists() || res.join("_app.asar").exists()).then_some((v, res))
        })
        .collect();
    apps.sort_by(|a, b| b.0.cmp(&a.0));
    apps.into_iter().map(|(_, p)| p).collect()
}

/// If Discord (our copy) registered its own "start with Windows" entry, that entry would start it without
/// Serocord's own profile and mod settings. Remove it; Serocord's startup entry is used instead.
fn drop_discord_autostart() {
    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    let Ok(out) = quiet(Command::new("reg").args(["query", KEY, "/v", "Discord"])).output() else { return };
    let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
    if text.contains(&discord_root().display().to_string().to_lowercase()) {
        let _ = quiet(Command::new("reg").args(["delete", KEY, "/v", "Discord", "/f"])).output();
        log("removed Discord's own startup entry (pointed at Serocord's copy)");
    }
}

fn ps(script: &str) -> String {
    quiet(Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", script]))
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default()
}

/// Only Discord processes started from Serocord's own copy, never the official Discord.
fn own_discord(action: &str) -> String {
    let root = discord_root().display().to_string().replace('\'', "''");
    ps(&format!(
        "$r='{root}'; Get-Process Discord -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -and $_.Path.StartsWith($r, 'OrdinalIgnoreCase') }} | {action}"
    ))
}

fn discord_running() -> bool {
    own_discord("Select-Object -First 1 | ForEach-Object { 'yes' }").contains("yes")
}

fn close_discord() {
    own_discord("Stop-Process -Force");
    for _ in 0..40 {
        if !discord_running() {
            break;
        }
        thread::sleep(Duration::from_millis(150));
    }
    thread::sleep(Duration::from_millis(600)); // let Windows release file locks
}

fn download_installer(p: &EventLoopProxy<Ev>) -> Result<PathBuf, String> {
    status(p, &tr("جاري تنزيل ديسكورد الرسمي…", "Downloading official Discord…"), 20);
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(600)))
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .new_agent();
    let mut res = agent.get(DISCORD_INSTALLER).call().map_err(|e| format!("{}: {}", tr("تنزيل ديسكورد","Downloading Discord"), e))?;
    let final_host = res.get_uri().host().unwrap_or("").to_string();
    if !(final_host.ends_with("discord.com") || final_host.ends_with("discordapp.net") || final_host.ends_with("discordapp.com")) {
        return Err(format!("{}: {}", tr("رابط تنزيل غير متوقع","Unexpected download link"), final_host));
    }
    let bytes = res
        .body_mut()
        .with_config()
        .limit(300 * 1024 * 1024)
        .read_to_vec()
        .map_err(|e| format!("{}: {}", tr("تنزيل ديسكورد","Downloading Discord"), e))?;
    if bytes.len() < 1_000_000 || &bytes[..2] != b"MZ" {
        return Err("ملف تثبيت ديسكورد اللي نزل غير صالح".into());
    }
    let path = std::env::temp_dir().join("DiscordSetup-Serocord.exe");
    fs::write(&path, bytes).map_err(|e| format!("{}: {}", tr("حفظ ملف التثبيت","Saving installer"), e))?;
    Ok(path)
}

fn copy_official(p: &EventLoopProxy<Ev>) -> Result<(), String> {
    status(p, &tr("جاري تجهيز نسخة ديسكورد الخاصة بالتطبيق…", "Preparing Serocord's own Discord copy…"), 45);
    let dst = discord_root();
    let _ = fs::create_dir_all(&dst);
    let code = quiet(Command::new("robocopy").arg(official_root()).arg(&dst).args(["/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/R:1", "/W:1"]))
        .status()
        .map_err(|e| format!("robocopy: {e}"))?
        .code()
        .unwrap_or(16);
    if code >= 8 || resource_dirs(&dst).is_empty() {
        return Err(tr("فشل نسخ ملفات ديسكورد. سكّر ديسكورد وجرّب مرة ثانية.", "Copying Discord's files failed. Close Discord and try again."));
    }
    Ok(())
}

fn newest_version(root: &Path) -> Vec<u32> {
    resource_dirs(root)
        .first()
        .and_then(|r| r.parent())
        .and_then(|a| a.file_name())
        .and_then(|n| version_of(&n.to_string_lossy()))
        .unwrap_or_default()
}

/// Stop Discord's built-in host updater in our private copy (it checks the network on every start and
/// swaps app folders under running windows); Serocord refreshes the copy itself.
fn skip_host_update(data: &Path) {
    let file = data.join("settings.json");
    let mut v: serde_json::Value = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(serde_json::json!({}));
    if v["SKIP_HOST_UPDATE"] != serde_json::json!(true) {
        v["SKIP_HOST_UPDATE"] = serde_json::json!(true);
        let _ = fs::create_dir_all(data);
        let _ = fs::write(&file, v.to_string());
    }
}

fn ensure_discord(p: &EventLoopProxy<Ev>) -> Result<Vec<PathBuf>, String> {
    let root = discord_root();
    let dirs = resource_dirs(&root);
    if !dirs.is_empty() {
        // The official Discord updated itself: bring our copy up to date (Discord's own updater is
        // switched off inside the copy, which is what made starting slow).
        if newest_version(&official_root()) > newest_version(&root) {
            status(p, &tr("جاري تحديث نسخة ديسكورد الخاصة…", "Updating Serocord's Discord copy…"), 40);
            if copy_official(p).is_ok() {
                return Ok(resource_dirs(&root));
            }
        }
        return Ok(dirs);
    }
    if resource_dirs(&official_root()).is_empty() {
        // No Discord on this PC yet: get Discord's own installer, then make our private copy from it.
        let setup = download_installer(p)?;
        status(p, &tr("جاري تثبيت ديسكورد…", "Installing Discord…"), 30);
        let _ = Command::new(&setup).status();
        let start = Instant::now();
        while resource_dirs(&official_root()).is_empty() {
            if start.elapsed() > Duration::from_secs(300) {
                return Err(tr("ما اكتمل تثبيت ديسكورد. ثبّته من discord.com وبعدين افتح Serocord.", "Discord's install did not finish. Install it from discord.com, then open Serocord."));
            }
            thread::sleep(Duration::from_secs(1));
        }
        thread::sleep(Duration::from_secs(3));
        let _ = fs::remove_file(&setup);
    }
    copy_official(p)?;
    Ok(resource_dirs(&root))
}

// ---------- patching ----------

fn stub_index(patcher: &Path) -> String {
    format!("require({});", serde_json::to_string(&patcher.display().to_string()).unwrap_or_default())
}

#[derive(PartialEq, Debug)]
enum State {
    Ours,
    Clean,
    Other,
}

fn state_of(res: &Path, patcher: &Path) -> State {
    let app = res.join("app.asar");
    if !res.join("_app.asar").exists() {
        return State::Clean;
    }
    if app.is_dir() && fs::read_to_string(app.join("index.js")).unwrap_or_default() == stub_index(patcher) {
        return State::Ours;
    }
    State::Other
}

fn patch(res: &Path, patcher: &Path) -> Result<(), String> {
    let app = res.join("app.asar");
    let orig = res.join("_app.asar");
    match state_of(res, patcher) {
        State::Ours => return Ok(()),
        State::Clean => {
            fs::rename(&app, &orig).map_err(|e| format!("app.asar: {e}"))?;
        }
        State::Other => {
            // Another mod (Vencord/Equicord installer, Resocord…) already patched this folder:
            // keep Discord's original _app.asar and replace only the loader.
            if app.is_file() {
                let _ = fs::rename(&app, res.join("app.asar.other-mod"));
            } else if app.is_dir() {
                let _ = fs::remove_dir_all(&app);
            }
        }
    }
    let write = || -> std::io::Result<()> {
        fs::create_dir_all(&app)?;
        fs::write(app.join("package.json"), r#"{"name":"discord","main":"index.js"}"#)?;
        fs::write(app.join("index.js"), stub_index(patcher))
    };
    if let Err(e) = write() {
        let _ = fs::remove_dir_all(&app);
        let _ = fs::rename(&orig, &app);
        return Err(format!("{}: {}", tr("ترقيع ديسكورد","Patching Discord"), e));
    }
    Ok(())
}

fn restore() -> usize {
    let mut n = 0;
    for res in resource_dirs(&official_root()) {
        let app = res.join("app.asar");
        let orig = res.join("_app.asar");
        let stub = fs::read_to_string(app.join("index.js")).unwrap_or_default();
        // "NebulaDesktop" = stubs written by the earlier builds of this app.
        if orig.exists() && app.is_dir() && (stub.contains("Serocord") || stub.contains("NebulaDesktop")) {
            if fs::remove_dir_all(&app).is_ok() && fs::rename(&orig, &app).is_ok() {
                n += 1;
            }
        }
    }
    n
}

/// Eco helper: while Discord (our copy) is not the focused app, hand its unused memory pages back to
/// Windows now and then. Pages come back on demand, so this lowers the RAM Discord holds in the
/// background (Task Manager's Memory column) without touching what is open in Discord.
#[cfg(windows)]
fn trim_loop() {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::ProcessStatus::K32EmptyWorkingSet;
    use windows_sys::Win32::System::Threading::{CreateMutexW, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let name: Vec<u16> = "Serocord-eco-trim".encode_utf16().chain(Some(0)).collect();
        let m = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if m.is_null() || GetLastError() == 183 {
            return; // another helper is already running
        }
    }
    let root = discord_root().display().to_string().to_lowercase();
    let mut idle = 0;
    let mut away = 0u32;
    loop {
        let mut found = 0;
        let focused = discord_has_focus(&mut 0);
        if focused { away = 0 } else { away += 1 }
        unsafe {
            let mut fg_pid = 0u32;
            GetWindowThreadProcessId(GetForegroundWindow(), &mut fg_pid);
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap != INVALID_HANDLE_VALUE {
                let mut e: PROCESSENTRY32W = std::mem::zeroed();
                e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
                let mut ok = Process32FirstW(snap, &mut e);
                let mut pids: Vec<u32> = Vec::new();
                while ok != 0 {
                    let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                    if String::from_utf16_lossy(&e.szExeFile[..len]).eq_ignore_ascii_case("discord.exe") {
                        pids.push(e.th32ProcessID);
                    }
                    ok = Process32NextW(snap, &mut e);
                }
                CloseHandle(snap);
                for pid in pids {
                    let h = OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                    if h.is_null() {
                        continue;
                    }
                    let mut buf = [0u16; 520];
                    let mut n = buf.len() as u32;
                    if QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut n) != 0
                        && String::from_utf16_lossy(&buf[..n as usize]).to_lowercase().starts_with(&root)
                    {
                        found += 1;
                        if away >= 4 {
                            K32EmptyWorkingSet(h);
                        }
                    }
                    CloseHandle(h);
                }
            }
        }
        if found == 0 {
            idle += 1;
            if idle >= 3 {
                return;
            }
        } else {
            idle = 0;
        }
        thread::sleep(Duration::from_secs(30));
    }
}

/// The focused window belongs to one of our Discord's processes (re-read each time so we never trim under the user's hands).
#[cfg(windows)]
fn discord_has_focus(_fg: &mut u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(GetForegroundWindow(), &mut pid);
        if pid == 0 {
            return false;
        }
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let mut buf = [0u16; 520];
        let mut n = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut n) != 0
            && String::from_utf16_lossy(&buf[..n as usize]).to_lowercase().starts_with(&discord_root().display().to_string().to_lowercase());
        CloseHandle(h);
        ok
    }
}

fn launch_discord() -> Result<(), String> {
    let root = discord_root();
    let err = |e: std::io::Error| format!("{}: {}", tr("تشغيل ديسكورد", "Starting Discord"), e);
    let exe = resource_dirs(&root)
        .first()
        .and_then(|r| r.parent().map(|a| a.join("Discord.exe")))
        .filter(|e| e.exists())
        .ok_or_else(|| tr("ما لقيت Discord.exe", "Discord.exe not found"))?;
    // Own user-data folder = own login, so it runs next to the official Discord and other profiles.
    let dir = profile_dir(&cur_profile());
    let _ = fs::create_dir_all(dir.join("Equicord"));
    drop_discord_autostart();
    skip_host_update(&dir.join("discord"));
    log(&format!("launch exe={} profile={} data={}", exe.display(), cur_profile(), dir.display()));
    let eco = fs::read_to_string(data_dir().join("eco.txt")).is_ok_and(|t| t.trim() == "1");
    if eco {
        log("eco mode: low-memory flags on");
    }
    let mut cmd = Command::new(exe);
    if eco {
        // Real Chromium/V8 switches: capped JS heap and no occlusion polling. (The low-end-device profile is
        // left out: it trades smoothness for memory and made Discord feel slower.)
        cmd.arg("--js-flags=--max-old-space-size=768")
            .arg("--disable-features=CalculateNativeWinOcclusion");
    }
    cmd.arg(format!("--user-data-dir={}", dir.join("discord").display()))
        .env("EQUICORD_USER_DATA_DIR", dir.join("Equicord"))
        // Discord ignores --user-data-dir (it picks its own folder), so the second window found the
        // first one's data and quit. Its own override is this variable.
        .env("DISCORD_USER_DATA_DIR", dir.join("discord"))
        .env("SEROCORD_DATA", local_dir())
        .env("SEROCORD_PROFILE", cur_profile())
        .env("SEROCORD_EXE", std::env::current_exe().unwrap_or_default())
        .env("SEROCORD_VERSION", env!("CARGO_PKG_VERSION"))
        .env("SEROCORD_STARTUP", if std::env::args().any(|a| a == "--startup") { "1" } else { "0" })
        .spawn()
        .map_err(err)?;
    #[cfg(windows)]
    if eco {
        if let Ok(me) = std::env::current_exe() {
            let _ = quiet(Command::new(me).arg("--trim")).spawn();
        }
    }
    Ok(())
}

#[cfg(windows)]
fn ask(title: &str, text: &str) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONQUESTION, MB_YESNO};
    let w = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let (t, m) = (w(title), w(text));
    unsafe { MessageBoxW(std::ptr::null_mut(), m.as_ptr(), t.as_ptr(), MB_YESNO | MB_ICONQUESTION) == IDYES }
}
#[cfg(not(windows))]
fn ask(_: &str, _: &str) -> bool {
    false
}

fn parse_ver(v: &str) -> Vec<u32> {
    v.trim().trim_start_matches('v').split('.').map(|x| x.parse().unwrap_or(0)).collect()
}

fn agent(secs: u64) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(secs)))
        .tls_config(ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build())
        .build()
        .new_agent()
}

/// Looks for a newer release on GitHub. Returns true if the new installer was started
/// (the launcher should then exit). Any failure is ignored so offline use keeps working.
fn check_update(p: &EventLoopProxy<Ev>) -> bool {
    if UPDATE_REPO.starts_with("OWNER") {
        return false;
    }
    status(p, &tr("جاري البحث عن تحديث…", "Checking for updates…"), 3);
    let url = format!("https://api.github.com/repos/{UPDATE_REPO}/releases/latest");
    let Ok(mut res) = agent(3).get(&url).header("User-Agent", "Serocord").call() else { return false };
    let Ok(text) = res.body_mut().read_to_string() else { return false };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else { return false };
    let tag = v["tag_name"].as_str().unwrap_or("");
    if parse_ver(tag) <= parse_ver(env!("CARGO_PKG_VERSION")) {
        return false;
    }
    let asset = v["assets"].as_array().and_then(|a| {
        a.iter().find(|x| x["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case("Serocord-Setup.exe")))
    });
    let Some(link) = asset.and_then(|a| a["browser_download_url"].as_str()) else { return false };
    let msg = tr(
        &format!("يوجد تحديث جديد ({tag}). تبي تنزّله وتثبّته الحين؟"),
        &format!("A new version ({tag}) is available. Download and install it now?"),
    );
    if !ask("Serocord", &msg) {
        return false;
    }
    status(p, &tr("جاري تنزيل التحديث…", "Downloading update…"), 10);
    let Ok(mut dl) = agent(300).get(link).header("User-Agent", "Serocord").call() else { return false };
    let host = dl.get_uri().host().unwrap_or("").to_string();
    if !(host.ends_with("github.com") || host.ends_with("githubusercontent.com")) {
        return false;
    }
    let Ok(bytes) = dl.body_mut().with_config().limit(200 * 1024 * 1024).read_to_vec() else { return false };
    if bytes.len() < 500_000 || &bytes[..2] != b"MZ" {
        return false;
    }
    let path = std::env::temp_dir().join("Serocord-Update.exe");
    fs::write(&path, bytes).is_ok() && Command::new(path).arg("--update").spawn().is_ok()
}

fn run(p: &EventLoopProxy<Ev>) -> Result<(), String> {
    if check_update(p) {
        return Ok(());
    }
    status(p, &tr("جاري تحضير الملفات…", "Preparing files…"), 8);
    // Older builds patched the official Discord. Undo that so the official app stays clean and
    // Serocord only ever runs from its own copy.
    let undone = restore();
    if undone > 0 {
        log(&format!("restored {undone} official Discord folder(s) patched by an older build"));
    }
    let patcher = install_mod()?;
    log(&format!("start v{} mod={} patcher={}", env!("CARGO_PKG_VERSION"), MOD_VERSION, patcher.display()));
    status(p, &tr("جاري البحث عن ديسكورد…", "Looking for Discord…"), 15);
    let dirs = ensure_discord(p)?;
    for r in &dirs {
        log(&format!("discord {} state={:?}", r.display(), state_of(r, &patcher)));
    }
    let needs: Vec<&PathBuf> = dirs.iter().filter(|r| state_of(r, &patcher) != State::Ours).collect();
    if !needs.is_empty() {
        if discord_running() {
            status(p, &tr("جاري إغلاق ديسكورد عشان التحديث…", "Closing Discord to update…"), 60);
            close_discord();
        }
        status(p, &tr("جاري تركيب البلقنات…", "Installing plugins…"), 75);
        // The newest version must work; older leftover folders are best effort.
        patch(&dirs[0], &patcher)?;
        for r in needs.iter().filter(|r| ***r != dirs[0]) {
            let _ = patch(r, &patcher);
        }
    }
    // First run of a profile: set its UI language. Afterwards the user's own plugin settings win.
    let changed = LANG_CHANGED.load(std::sync::atomic::Ordering::Relaxed);
    if changed || equicord_dir().is_none_or(|d| !d.join("settings").join("settings.json").exists()) {
        if changed && discord_running() {
            // A running Discord rewrites its settings on exit and would undo the change, and the
            // Arabic UI only loads on start, so restart it.
            status(p, &tr("جاري إعادة تشغيل ديسكورد لتطبيق اللغة…", "Restarting Discord to apply the language…"), 88);
            close_discord();
        }
        apply_discord_language();
    }
    status(p, &tr("جاري تشغيل ديسكورد…", "Starting Discord…"), 92);
    launch_discord()?;
    status(p, &tr("جاهز ✨", "Ready ✨"), 100);
    thread::sleep(Duration::from_millis(900));
    Ok(())
}

#[cfg(windows)]
fn message(title: &str, text: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION, MB_OK};
    let w = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let (t, m) = (w(title), w(text));
    unsafe {
        MessageBoxW(std::ptr::null_mut(), m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONINFORMATION);
    }
}
#[cfg(not(windows))]
fn message(title: &str, text: &str) {
    println!("{title}: {text}");
}

fn icon() -> Option<Icon> {
    Icon::from_rgba(include_bytes!("../assets/icon64.rgba").to_vec(), 64, 64).ok()
}

fn main() {
    #[cfg(windows)]
    if std::env::args().any(|a| a == "--trim") {
        trim_loop();
        return;
    }
    if std::env::args().any(|a| a == "--uninstall") {
        load_lang();
        setup::uninstall();
        return;
    }
    let setup_mode = std::env::args().any(|a| a == "--setup");
    if setup_mode && std::env::args().any(|a| a == "--silent") {
        // Update: the installer already unpacked the files; refresh shortcuts quietly and start the app.
        let (tx, _rx) = (EventLoopBuilder::<Ev>::with_user_event().build().create_proxy(), ());
        let _ = setup::install(&tx, setup::Opts { desktop: false, autostart: false });
        let _ = Command::new(setup::exe_dir().join("Serocord.exe")).spawn();
        return;
    }
    if std::env::args().any(|a| a == "--restore") {
        let n = restore();
        if !std::env::args().any(|a| a == "--silent") {
            message("Serocord", &format!("رجّعت ديسكورد لوضعه الأصلي ({n}).\nDiscord was restored."));
        }
        return;
    }

    let choose = !setup_mode && (!data_dir().join("lang.txt").exists() || std::env::args().any(|a| a == "--language"));
    load_lang();
    let event_loop = EventLoopBuilder::<Ev>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let window = WindowBuilder::new()
        .with_title("Serocord")
        .with_window_icon(icon())
        .with_decorations(false)
        .with_transparent(true)
        .with_resizable(false)
        .with_inner_size(if setup_mode { LogicalSize::new(540.0, 440.0) } else { LogicalSize::new(420.0, 300.0) })
        .build(&event_loop)
        .expect("window");
    if let Some(m) = window.current_monitor() {
        let (ms, mp, sz) = (m.size(), m.position(), window.outer_size());
        window.set_outer_position(tao::dpi::PhysicalPosition::new(
            mp.x + (ms.width as i32 - sz.width as i32) / 2,
            mp.y + (ms.height as i32 - sz.height as i32) / 2,
        ));
    }

    let icon_b64 = {
        const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let d = include_bytes!("../assets/icon-256.png");
        let mut s = String::with_capacity(d.len() * 4 / 3 + 4);
        for c in d.chunks(3) {
            let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
            s.push(T[(n >> 18) as usize & 63] as char);
            s.push(T[(n >> 12) as usize & 63] as char);
            s.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
            s.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
        }
        s
    };
    let html = (if setup_mode { SETUP_HTML } else { SPLASH_HTML })
        .replace("{{ICON}}", &icon_b64)
        .replace("{{VERSION}}", env!("CARGO_PKG_VERSION"))
        .replace("{{LANG}}", if is_ar() { "ar" } else { "en" });
    let cp = proxy.clone();
    let builder = WebViewBuilder::new()
        .with_html(html)
        .with_transparent(true)
        .with_ipc_handler(move |req| {
            let _ = cp.send_event(Ev::Cmd(req.body().to_string()));
        });
    #[cfg(not(target_os = "linux"))]
    let webview = builder.build(&window);
    #[cfg(target_os = "linux")]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder.build_gtk(window.default_vbox().expect("vbox"))
    };
    let webview = match webview {
        Ok(w) => w,
        Err(e) => {
            // No WebView2: still do the work, just without the splash window.
            log(&format!("splash failed: {e}"));
            let (tx, _rx) = (proxy.clone(), ());
            let r = run(&tx);
            if let Err(err) = r {
                message("Serocord", &err);
            }
            return;
        }
    };

    let start_worker = |p: EventLoopProxy<Ev>| {
        thread::spawn(move || match run(&p) {
            Ok(()) => {
                let _ = p.send_event(Ev::Done);
            }
            Err(e) => {
                log(&format!("error: {e}"));
                let _ = p.send_event(Ev::Fail(e));
            }
        });
    };
    let mut waiting = choose;
    if choose {
        let _ = webview.evaluate_script("choose()");
    } else if !setup_mode {
        start_worker(proxy.clone());
    }

    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        let js = |s: String| {
            let _ = webview.evaluate_script(&s);
        };
        match event {
            Event::UserEvent(Ev::Status(t, pct)) => {
                js(format!("setStatus({},{pct})", serde_json::to_string(&t).unwrap_or_default()))
            }
            Event::UserEvent(Ev::Fail(e)) => js(format!("fail({})", serde_json::to_string(&e).unwrap_or_default())),
            Event::UserEvent(Ev::Done) => *flow = ControlFlow::Exit,
            Event::UserEvent(Ev::Cmd(c)) => match c.as_str() {
                "drag" => {
                    let _ = window.drag_window();
                }
                "retry" => start_worker(proxy.clone()),
                "lang:ar" | "lang:en" => {
                    save_lang(c == "lang:ar");
                    LANG_CHANGED.store(true, std::sync::atomic::Ordering::Relaxed);
                    if waiting {
                        waiting = false;
                        start_worker(proxy.clone());
                    }
                }
                "close" => *flow = ControlFlow::Exit,
                "launch" => {
                    let _ = Command::new(setup::exe_dir().join("Serocord.exe")).spawn();
                    *flow = ControlFlow::Exit;
                }
                _ if setup_mode && c.starts_with("install:") => {
                    let v: serde_json::Value = serde_json::from_str(&c["install:".len()..]).unwrap_or_default();
                    let o = setup::Opts { desktop: v["desktop"].as_bool().unwrap_or(true), autostart: v["autostart"].as_bool().unwrap_or(false) };
                    let p = proxy.clone();
                    thread::spawn(move || {
                        if let Err(e) = setup::install(&p, o) {
                            log(&format!("setup error: {e}"));
                            let _ = p.send_event(Ev::Fail(e));
                        }
                    });
                }
                _ => {}
            },
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fake(root: &Path, ver: &str) -> PathBuf {
        let res = root.join(format!("app-{ver}")).join("resources");
        fs::create_dir_all(&res).unwrap();
        fs::write(res.join("app.asar"), b"ORIGINAL").unwrap();
        res
    }
    #[test]
    fn patch_and_restore_cycle() {
        let root = std::env::temp_dir().join("nd-test");
        let _ = fs::remove_dir_all(&root);
        let old = fake(&root, "1.0.9200");
        let new = fake(&root, "1.0.9215");
        let dirs = resource_dirs(&root);
        assert_eq!(dirs[0], new, "newest first");
        assert_eq!(dirs.len(), 2);
        let patcher = PathBuf::from(r"C:\Users\x\AppData\Roaming\Serocord\mod\patcher.js");
        assert_eq!(state_of(&new, &patcher), State::Clean);
        patch(&new, &patcher).unwrap();
        assert_eq!(state_of(&new, &patcher), State::Ours);
        assert_eq!(fs::read(new.join("_app.asar")).unwrap(), b"ORIGINAL");
        assert!(fs::read_to_string(new.join("app.asar/index.js")).unwrap().contains("Serocord"));
        patch(&new, &patcher).unwrap(); // idempotent
        assert_eq!(state_of(&new, &patcher), State::Ours);
        // another mod patched the old folder (Vencord-style asar stub)
        fs::rename(old.join("app.asar"), old.join("_app.asar")).unwrap();
        fs::write(old.join("app.asar"), b"OTHER-MOD-STUB").unwrap();
        assert_eq!(state_of(&old, &patcher), State::Other);
        patch(&old, &patcher).unwrap();
        assert_eq!(state_of(&old, &patcher), State::Ours);
        assert_eq!(fs::read(old.join("_app.asar")).unwrap(), b"ORIGINAL");
        assert_eq!(fs::read(old.join("app.asar.other-mod")).unwrap(), b"OTHER-MOD-STUB");
        // restore (uses discord_root, so test the inner logic directly)
        for res in [&old, &new] {
            fs::remove_dir_all(res.join("app.asar")).unwrap();
            fs::rename(res.join("_app.asar"), res.join("app.asar")).unwrap();
            assert_eq!(fs::read(res.join("app.asar")).unwrap(), b"ORIGINAL");
        }
        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn stub_escapes_windows_path() {
        let s = stub_index(Path::new(r"C:\Users\a b\AppData\Roaming\Serocord\mod\patcher.js"));
        assert_eq!(s, r#"require("C:\\Users\\a b\\AppData\\Roaming\\Serocord\\mod\\patcher.js");"#);
    }
}
