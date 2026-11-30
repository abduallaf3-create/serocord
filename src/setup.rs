// Setup and uninstall screens for Serocord (shown by `Serocord.exe --setup` / `--uninstall`).
// The small installer only unpacks the files; this module does the rest: shortcuts, registry, options.
use super::*;

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const UNINSTALL_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Serocord";

#[derive(Clone, Copy)]
pub struct Opts {
    pub desktop: bool,
    pub autostart: bool,
}

pub fn exe_dir() -> PathBuf {
    std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default()
}

fn q(p: &Path) -> String {
    p.display().to_string().replace('\'', "''")
}

fn reg(args: &[&str]) {
    let _ = quiet(Command::new("reg").args(args)).output();
}

fn shortcuts(o: Opts) -> Result<(), String> {
    let dir = exe_dir();
    let exe = dir.join("Serocord.exe");
    let ico = dir.join("icon.ico");
    let script = format!(
        r#"$ErrorActionPreference='Stop'; $ws=New-Object -ComObject WScript.Shell
function L($p,$a){{ $s=$ws.CreateShortcut($p); $s.TargetPath='{exe}'; $s.Arguments=$a; $s.IconLocation='{ico}'; $s.WorkingDirectory='{dir}'; $s.Save() }}
$m=Join-Path ([Environment]::GetFolderPath('Programs')) 'Serocord'; New-Item -ItemType Directory -Force $m | Out-Null
L (Join-Path $m 'Serocord.lnk') ''
L (Join-Path $m 'Serocord - Account 2.lnk') '--profile account2'
L (Join-Path $m 'Serocord - Account 3.lnk') '--profile account3'
L (Join-Path $m 'Serocord - Language.lnk') '--language'
L (Join-Path $m 'Serocord - Restore original Discord.lnk') '--restore'
{desk}"#,
        exe = q(&exe),
        ico = q(&ico),
        dir = q(&dir),
        desk = if o.desktop { "L (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Serocord.lnk') ''" } else { "" },
    );
    let out = quiet(Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", &script]))
        .output()
        .map_err(|e| format!("shortcuts: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("shortcuts: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

pub fn install(p: &EventLoopProxy<Ev>, o: Opts) -> Result<(), String> {
    let exe = exe_dir().join("Serocord.exe");
    if !exe.exists() {
        return Err(tr("ملفات التطبيق ناقصة. شغّل المثبّت من جديد.", "The app files are missing. Run the installer again."));
    }
    status(p, &tr("جاري إنشاء الاختصارات…", "Creating shortcuts…"), 25);
    shortcuts(o)?;
    // leftovers of the old NSIS installer
    let _ = fs::remove_file(exe_dir().join("Uninstall.exe"));

    status(p, &tr("جاري تسجيل التطبيق في ويندوز…", "Registering with Windows…"), 60);
    let exe_s = exe.display().to_string();
    let ico_s = exe_dir().join("icon.ico").display().to_string();
    let un = format!("\"{exe_s}\" --uninstall");
    for (name, ty, data) in [
        ("DisplayName", "REG_SZ", "Serocord"),
        ("DisplayVersion", "REG_SZ", env!("CARGO_PKG_VERSION")),
        ("Publisher", "REG_SZ", "hoj2el"),
        ("DisplayIcon", "REG_SZ", ico_s.as_str()),
        ("UninstallString", "REG_SZ", un.as_str()),
        ("NoModify", "REG_DWORD", "1"),
        ("NoRepair", "REG_DWORD", "1"),
    ] {
        reg(&["add", UNINSTALL_KEY, "/v", name, "/t", ty, "/d", data, "/f"]);
    }
    if o.autostart {
        status(p, &tr("جاري ضبط التشغيل مع ويندوز…", "Setting up Start with Windows…"), 85);
        reg(&["add", RUN_KEY, "/v", "Serocord", "/t", "REG_SZ", "/d", &format!("\"{exe_s}\" --startup"), "/f"]);
        reg(&["delete", RUN_KEY, "/v", "Discord", "/f"]);
    }
    status(p, &tr("جاهز ✨", "Ready ✨"), 100);
    Ok(())
}

/// `Serocord.exe --uninstall`: asks, puts the official Discord back, removes everything Serocord made.
pub fn uninstall() {
    let yes = ask(
        "Serocord",
        &tr("تبي تشيل Serocord ونسخة ديسكورد الخاصة فيه وبياناتها؟", "Remove Serocord, its private Discord copy and its data?"),
    );
    if !yes {
        return;
    }
    let _ = restore();
    close_discord();
    reg(&["delete", RUN_KEY, "/v", "Serocord", "/f"]);
    reg(&["delete", UNINSTALL_KEY, "/f"]);
    let script = "$d=[Environment]::GetFolderPath('Desktop'); Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $d 'Serocord.lnk'); \
                  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath('Programs')) 'Serocord')";
    let _ = ps(script);
    let _ = fs::remove_dir_all(local_dir());
    let _ = fs::remove_dir_all(data_dir());
    // This exe is running, so a helper removes the install folder a moment after we exit.
    let dir = exe_dir();
    let _ = quiet(Command::new("cmd").args(["/C", &format!("ping -n 3 127.0.0.1 >nul & rmdir /s /q \"{}\"", dir.display())])).spawn();
    message("Serocord", &tr("تم حذف Serocord.", "Serocord was removed."));
}
