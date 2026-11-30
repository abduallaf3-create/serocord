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
