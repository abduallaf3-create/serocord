/*
 * Serocord settings plugin (GPL-3.0-or-later)
 * Runs in Discord's main process: lists account profiles, stores who is logged in to each, opens them.
 */

import { IpcMainInvokeEvent } from "electron";

const NAME = /^[A-Za-z0-9_-]{1,32}$/;

export interface ProfileInfo {
    name: string;
    active: boolean;
    username?: string;
    globalName?: string;
    avatar?: string;
}

function profilesDir(): string | null {
    const { join } = require("path") as typeof import("path");
    const root = process.env.SEROCORD_DATA;
    return root ? join(root, "profiles") : null;
}

export async function listProfiles(_: IpcMainInvokeEvent): Promise<ProfileInfo[]> {
    const dir = profilesDir();
    if (!dir) return [];
    const fs = require("fs") as typeof import("fs");
    const { join } = require("path") as typeof import("path");
    const current = process.env.SEROCORD_PROFILE ?? "main";
    try {
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter(d => d.isDirectory() && NAME.test(d.name))
            .map(d => {
                let info: Partial<ProfileInfo> = {};
                try { info = JSON.parse(fs.readFileSync(join(dir, d.name, "info.json"), "utf8")); } catch { }
                return {
                    name: d.name,
                    active: d.name === current,
                    username: typeof info.username === "string" ? info.username : undefined,
                    globalName: typeof info.globalName === "string" ? info.globalName : undefined,
                    avatar: typeof info.avatar === "string" && info.avatar.startsWith("https://cdn.discordapp.com/") ? info.avatar : undefined,
                };
            });
    } catch {
        return [];
    }
}

/** Remembers which Discord user is logged in to the running profile. */
export async function saveInfo(_: IpcMainInvokeEvent, info: { username: string; globalName?: string; avatar?: string }): Promise<void> {
    const dir = profilesDir();
    if (!dir) return;
    const fs = require("fs") as typeof import("fs");
    const { join } = require("path") as typeof import("path");
    const name = process.env.SEROCORD_PROFILE ?? "main";
    if (!NAME.test(name)) return;
    const clean = {
        username: String(info.username ?? "").slice(0, 64),
        globalName: String(info.globalName ?? "").slice(0, 64),
        avatar: String(info.avatar ?? "").slice(0, 300),
    };
    fs.mkdirSync(join(dir, name), { recursive: true });
    fs.writeFileSync(join(dir, name, "info.json"), JSON.stringify(clean));
}

export async function openProfile(_: IpcMainInvokeEvent, name: string): Promise<boolean> {
    const exe = process.env.SEROCORD_EXE;
    if (!exe || !NAME.test(name)) return false;
    const { spawn } = require("child_process") as typeof import("child_process");
    spawn(exe, name === "main" ? [] : ["--profile", name], { detached: true, stdio: "ignore" }).unref();
    return true;
}

/** Forgets an inactive profile (deletes its folder: login, cache and settings). */
export async function removeProfile(_: IpcMainInvokeEvent, name: string): Promise<boolean> {
    const dir = profilesDir();
    if (!dir || !NAME.test(name) || name === (process.env.SEROCORD_PROFILE ?? "main")) return false;
    const fs = require("fs") as typeof import("fs");
    const { join } = require("path") as typeof import("path");
    try {
        fs.rmSync(join(dir, name), { recursive: true, force: true });
        return true;
    } catch {
        return false;
    }
}

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

/** Is "Start with Windows" on for Serocord? */
export async function getAutostart(_: IpcMainInvokeEvent): Promise<boolean> {
    const { spawnSync } = require("child_process") as typeof import("child_process");
    return spawnSync("reg", ["query", RUN_KEY, "/v", "Serocord"], { windowsHide: true }).status === 0;
}

/** Turns Serocord's own startup entry on/off (and switches Discord's own startup entry off when on). */
export async function setAutostart(_: IpcMainInvokeEvent, on: boolean): Promise<boolean> {
    const exe = process.env.SEROCORD_EXE;
    if (!exe) return false;
    const { spawnSync } = require("child_process") as typeof import("child_process");
    const run = (...a: string[]) => spawnSync("reg", a, { windowsHide: true }).status === 0;
    if (on) {
        const ok = run("add", RUN_KEY, "/v", "Serocord", "/t", "REG_SZ", "/d", `"${exe}" --startup`, "/f");
        run("delete", RUN_KEY, "/v", "Discord", "/f");
        return ok;
    }
    return run("delete", RUN_KEY, "/v", "Serocord", "/f");
}

const REPO = "abduallaf3-create/serocord";

function getJson(url: string): Promise<any> {
    const https = require("https") as typeof import("https");
    return new Promise((resolve, reject) => {
        const req = https.get(url, { headers: { "User-Agent": "Serocord", Accept: "application/vnd.github+json" } }, res => {
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                return getJson(res.headers.location).then(resolve, reject);
            }
            let data = "";
            res.setEncoding("utf8");
            res.on("data", c => (data += c));
            res.on("end", () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
        });
        req.on("error", reject);
        req.setTimeout(15000, () => req.destroy(new Error("timeout")));
    });
}

export interface AppInfo { version: string; profile: string; dataDir: string; mod: string; }

export async function getInfo(_: IpcMainInvokeEvent): Promise<AppInfo> {
    return {
        version: process.env.SEROCORD_VERSION ?? "?",
        profile: process.env.SEROCORD_PROFILE ?? "main",
        dataDir: process.env.SEROCORD_DATA ?? "",
        mod: process.env.SEROCORD_VERSION ?? "",
    };
}

export interface ReleaseInfo { tag: string; name: string; date: string; body: string; url: string; asset: string; }

export async function getReleases(_: IpcMainInvokeEvent): Promise<ReleaseInfo[]> {
    const list = await getJson(`https://api.github.com/repos/${REPO}/releases?per_page=6`);
    if (!Array.isArray(list)) return [];
    return list.filter((r: any) => !r.draft).map((r: any) => ({
        tag: String(r.tag_name ?? ""),
        name: String(r.name ?? r.tag_name ?? ""),
        date: String(r.published_at ?? "").slice(0, 10),
        body: String(r.body ?? "").slice(0, 600),
        url: String(r.html_url ?? ""),
        asset: String((r.assets ?? []).find((a: any) => a.name === "Serocord-Setup.exe")?.browser_download_url ?? ""),
    }));
}

export async function openPath(_: IpcMainInvokeEvent, which: "data" | "logs" | "releases"): Promise<void> {
    const { shell } = require("electron") as typeof import("electron");
    const { join } = require("path") as typeof import("path");
    const dir = process.env.SEROCORD_DATA ?? "";
    if (which === "releases") return void shell.openExternal(`https://github.com/${REPO}/releases`);
    if (!dir) return;
    if (which === "logs") return void shell.showItemInFolder(join(process.env.APPDATA ?? dir, "Serocord", "launcher.log"));
    await shell.openPath(dir);
}

export async function installUpdate(_: IpcMainInvokeEvent, url: string): Promise<boolean> {
    if (!url.startsWith(`https://github.com/${REPO}/releases/download/`)) return false;
    const https = require("https") as typeof import("https");
    const fs = require("fs") as typeof import("fs");
    const os = require("os") as typeof import("os");
    const { join } = require("path") as typeof import("path");
    const { spawn } = require("child_process") as typeof import("child_process");
    const file = join(os.tmpdir(), "Serocord-Setup.exe");
    const download = (u: string, left = 5): Promise<boolean> => new Promise(resolve => {
        https.get(u, { headers: { "User-Agent": "Serocord" } }, res => {
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && left > 0) {
                res.resume();
                return download(res.headers.location, left - 1).then(resolve);
            }
            if (res.statusCode !== 200) { res.resume(); return resolve(false); }
            const out = fs.createWriteStream(file);
            res.pipe(out);
            out.on("finish", () => out.close(() => resolve(true)));
            out.on("error", () => resolve(false));
        }).on("error", () => resolve(false));
    });
    if (!(await download(url))) return false;
    spawn(file, ["--update"], { detached: true, stdio: "ignore" }).unref();
    return true;
}

/** Make the taskbar icon of Discord's windows relaunch Serocord (not Discord.exe), so pinning works. */
export async function pinToSerocord(_: IpcMainInvokeEvent): Promise<boolean> {
    try {
        const { BrowserWindow, app } = require("electron") as typeof import("electron");
        const { dirname, join } = require("path") as typeof import("path");
        const exe = process.env.SEROCORD_EXE;
        if (!exe) return false;
        const prof = process.env.SEROCORD_PROFILE ?? "main";
        const cmd = prof === "main" ? `"${exe}"` : `"${exe}" --profile ${prof}`;
        const icon = join(dirname(exe), "icon.ico");
        app.setAppUserModelId("Serocord." + prof);
        const apply = (w: Electron.BrowserWindow) => (w as any).setAppDetails?.({
            appId: "Serocord." + prof, appIconPath: icon, appIconIndex: 0,
            relaunchCommand: cmd, relaunchDisplayName: "Serocord",
        });
        BrowserWindow.getAllWindows().forEach(apply);
        app.on("browser-window-created", (_e, w) => apply(w));
        return true;
    } catch { return false; }
}

export async function getMemory(_: IpcMainInvokeEvent): Promise<number> {
    const { app } = require("electron") as typeof import("electron");
    // workingSetSize is in KB
    return Math.round(app.getAppMetrics().reduce((n, m) => n + (m.memory?.workingSetSize ?? 0), 0) / 1024);
}

export async function clearCache(_: IpcMainInvokeEvent): Promise<boolean> {
    try {
        const { session } = require("electron") as typeof import("electron");
        await session.defaultSession.clearCache();
        await session.defaultSession.clearCodeCaches({});
        return true;
    } catch { return false; }
}

function settingsFile(): string | null {
    const { join } = require("path") as typeof import("path");
    const d = process.env.EQUICORD_USER_DATA_DIR;
    return d ? join(d, "settings", "settings.json") : null;
}

export async function exportSettings(_: IpcMainInvokeEvent): Promise<string> {
    const { dialog } = require("electron") as typeof import("electron");
    const fs = require("fs") as typeof import("fs");
    const src = settingsFile();
    if (!src || !fs.existsSync(src)) return "none";
    const r = await dialog.showSaveDialog({ title: "Serocord backup", defaultPath: "serocord-settings.json", filters: [{ name: "JSON", extensions: ["json"] }] });
    if (r.canceled || !r.filePath) return "cancel";
    fs.copyFileSync(src, r.filePath);
    return "ok";
}

export async function importSettings(_: IpcMainInvokeEvent): Promise<string> {
    const { dialog } = require("electron") as typeof import("electron");
    const fs = require("fs") as typeof import("fs");
    const dst = settingsFile();
    if (!dst) return "none";
    const r = await dialog.showOpenDialog({ title: "Serocord backup", properties: ["openFile"], filters: [{ name: "JSON", extensions: ["json"] }] });
    if (r.canceled || !r.filePaths[0]) return "cancel";
    try {
        const text = fs.readFileSync(r.filePaths[0], "utf8");
        if (text.length > 5_000_000) return "bad";
        const parsed = JSON.parse(text);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "bad";
        if (fs.existsSync(dst)) fs.copyFileSync(dst, dst + ".bak");
        fs.writeFileSync(dst, text);
        return "ok";
    } catch { return "bad"; }
}

export async function isStartup(_: IpcMainInvokeEvent): Promise<boolean> {
    return process.env.SEROCORD_STARTUP === "1";
}

export async function minimizeMain(_: IpcMainInvokeEvent): Promise<void> {
    const { BrowserWindow } = require("electron") as typeof import("electron");
    BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.isVisible()).forEach(w => w.minimize());
}

export async function setEco(_: IpcMainInvokeEvent, on: boolean): Promise<void> {
    const fs = require("fs") as typeof import("fs");
    const { join } = require("path") as typeof import("path");
    const dir = join(process.env.APPDATA ?? "", "Serocord");
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(join(dir, "eco.txt"), on ? "1" : "0"); } catch { }
}
