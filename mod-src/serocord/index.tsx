/*
 * Serocord settings plugin (GPL-3.0-or-later)
 * Language, performance mode, side-panel hiding and quick multi-account launching.
 */

import { addServerListElement, removeServerListElement, ServerListItem, ServerListRenderPosition } from "@api/ServerList";
import { definePluginSettings, Settings } from "@api/Settings";
import { Button } from "@components/Button";
import SettingsPlugin from "@plugins/_core/settings";
import { removeFromArray } from "@utils/misc";
import definePlugin, { OptionType, PluginNative, StartAt } from "@utils/types";
import { React, ReactDOM, useState, UserStore } from "@webpack/common";

const Native = VencordNative.pluginHelpers.Serocord as PluginNative<typeof import("./native")>;
const STYLE_ID = "serocord-style";

const CSS_BALANCED = `
*, *::before, *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
*, *::before, *::after { transition-duration: .08s !important; }
`;
const CSS_LIGHT = `
*, *::before, *::after {
  animation-duration: 0s !important; animation-delay: 0s !important;
  transition-duration: 0s !important; transition-delay: 0s !important;
  scroll-behavior: auto !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
  box-shadow: none !important; text-shadow: none !important; filter: none !important; will-change: auto !important;
}
`;
const CSS_SIDEBARS = `
[class*="membersWrap_"], [class*="profilePanel_"], [class*="nowPlayingColumn_"] { display: none !important; }
`;
const CSS_LIGHT_DMS = `
[class*="privateChannels_"] *, [class*="privateChannels_"] *::before { animation: none !important; transition: none !important; }
[class*="privateChannels_"] [class*="avatar_"] img { image-rendering: auto; }
`;

function apply() {
    const s = settings.store;
    let css = "";
    if (s.mode === "balanced") css += CSS_BALANCED;
    if (s.mode === "light") css += CSS_LIGHT;
    if (s.hideSidebars) css += CSS_SIDEBARS;
    if (s.lightDms) css += CSS_LIGHT_DMS;
    let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
    if (!css) return el?.remove();
    if (!el) {
        el = document.createElement("style");
        el.id = STYLE_ID;
        document.head.appendChild(el);
    }
    el.textContent = css;
}

function setLanguage(v: string) {
    const plugins = Settings.plugins as any;
    plugins.ArabicUI ??= {};
    plugins.ArabicUI.enabled = v === "ar";
}

type Profile = { name: string; active: boolean; username?: string; globalName?: string; avatar?: string; };

function Accounts() {
    const [list, setList] = useState<Profile[] | null>(null);
    const [name, setName] = useState("");
    const [confirm, setConfirm] = useState<string | null>(null);
    const reload = () => Native?.listProfiles().then(setList).catch(() => setList([]));
    React.useEffect(() => { reload(); }, []);
    const valid = /^[A-Za-z0-9_-]{1,32}$/.test(name) && !(list ?? []).some(p => p.name === name);
    const row: React.CSSProperties = { display: "flex", gap: 10, alignItems: "center", padding: "8px 10px", borderRadius: 8, background: "var(--background-secondary, #2b2d31)" };
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontWeight: 600 }}>Accounts / الحسابات ({(list ?? []).length})</div>
            <div style={{ opacity: 0.7, fontSize: 13 }}>Each account runs in its own window with its own login, side by side.</div>
            {(list ?? []).map(p => (
                <div key={p.name} style={{ ...row, outline: p.active ? "1px solid #7c3aed" : "none" }}>
                    {p.avatar
                        ? <img src={p.avatar} width={36} height={36} style={{ borderRadius: "50%" }} />
                        : <div style={{ width: 36, height: 36, borderRadius: "50%", background: "#7c3aed", display: "grid", placeItems: "center", color: "#fff", fontWeight: 700 }}>{(p.globalName || p.username || p.name)[0]?.toUpperCase()}</div>}
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{p.globalName || p.username || "(not logged in yet)"}</div>
                        <div style={{ opacity: 0.65, fontSize: 12 }}>{p.username ? "@" + p.username + " · " : ""}{p.name}</div>
                    </div>
                    {p.active
                        ? <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 6, background: "#7c3aed55" }}>Active</span>
                        : <>
                            <Button size="small" onClick={() => Native.openProfile(p.name)}>Open</Button>
                            {confirm === p.name
                                ? <Button size="small" variant="dangerPrimary" onClick={async () => { await Native.removeProfile(p.name); setConfirm(null); reload(); }}>Confirm delete</Button>
                                : <Button size="small" variant="dangerSecondary" onClick={() => setConfirm(p.name)}>Remove</Button>}
                        </>}
                </div>
            ))}
            <div style={{ display: "flex", gap: 8 }}>
                <input
                    value={name}
                    placeholder="new account name (letters, numbers)"
                    onChange={e => setName(e.target.value)}
                    style={{ flex: 1, padding: "6px 8px", borderRadius: 6, border: "1px solid var(--background-modifier-accent, #444)", background: "var(--input-background, #1e1f22)", color: "inherit" }}
                />
                <Button
                    size="small"
                    disabled={!valid}
                    onClick={async () => {
                        if (await Native.openProfile(name)) {
                            setName("");
                            setTimeout(reload, 1500);
                        }
                    }}
                >
                    Add &amp; open
                </Button>
            </div>
        </div>
    );
}

function ServerButton() {
    const { serverButton } = settings.use(["serverButton"]);
    const [open, setOpen] = useState(false);
    React.useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open]);
    if (!serverButton) return null;
    const overlay = open && ReactDOM.createPortal(
        <div
            onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}
            style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,.6)", display: "grid", placeItems: "center" }}
        >
            <div style={{ width: 460, maxWidth: "92vw", maxHeight: "86vh", overflow: "auto", padding: 20, borderRadius: 14, background: "var(--background-primary, #313338)", color: "var(--text-normal, #fff)", boxShadow: "0 12px 40px rgba(0,0,0,.5)", border: "1px solid #7c3aed66" }}>
                <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
                    <div style={{ flex: 1, fontSize: 18, fontWeight: 700 }}>Serocord · Accounts</div>
                    <Button size="small" variant="secondary" onClick={() => setOpen(false)}>Close</Button>
                </div>
                <Accounts />
                <div style={{ textAlign: "center", opacity: 0.6, fontSize: 12, paddingTop: 12 }}>made by hoj2el</div>
            </div>
        </div>,
        document.body
    );
    return (
        <>
            <ServerListItem id="serocord-server-button" icon={Icon as any} tooltip="Serocord" onClick={() => setOpen(true)} />
            {overlay}
        </>
    );
}

const settings = definePluginSettings({
    serverButton: {
        type: OptionType.BOOLEAN,
        description: "Show the Serocord button above the server list (opens the accounts window)",
        default: true,
    },
    language: {
        type: OptionType.SELECT,
        description: "Interface language (restart Discord to apply)",
        options: [
            { label: "العربية", value: "ar", default: true },
            { label: "English", value: "en" },
        ],
        restartNeeded: true,
        onChange: v => setLanguage(v as string),
    },
    mode: {
        type: OptionType.SELECT,
        description: "Performance mode: lighter = fewer effects, less GPU/CPU",
        options: [
            { label: "Smooth (all effects)", value: "smooth" },
            { label: "Balanced (no blur)", value: "balanced" },
            { label: "Light (no animations, no blur, no shadows)", value: "light", default: true },
        ],
        onChange: () => apply(),
    },
    hideSidebars: {
        type: OptionType.BOOLEAN,
        description: "Hide the member list, profile panel and activity column",
        default: false,
        onChange: () => apply(),
    },
    lightDms: {
        type: OptionType.BOOLEAN,
        description: "Lighter direct-message list (no animations)",
        default: true,
        onChange: () => apply(),
    },
    refresh: {
        type: OptionType.COMPONENT,
        component: () => (
            <Button size="small" onClick={() => location.reload()}>
                Reload the interface (Ctrl+R)
            </Button>
        ),
    },
    accounts: {
        type: OptionType.COMPONENT,
        component: () => <Accounts />,
    },
});


const MODES: [string, string, string][] = [
    ["light", "Light / خفيف", "No animations, blur or shadows. Least CPU/GPU."],
    ["balanced", "Balanced / متوازن", "No blur, short transitions."],
    ["smooth", "Smooth / سلس", "All Discord effects."],
];

function Icon(props: { width?: number; height?: number; className?: string; }) {
    return (
        <svg width={props.width ?? 24} height={props.height ?? 24} viewBox="0 0 24 24" className={props.className} fill="currentColor">
            <path d="M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Z" />
        </svg>
    );
}

const box: React.CSSProperties = { padding: "12px 14px", borderRadius: 10, background: "var(--background-secondary, #2b2d31)", marginBottom: 12 };

function SerocordPanel() {
    const s = settings.use(["language", "mode", "hideSidebars", "lightDms"]);
    const [auto, setAuto] = useState(false);
    React.useEffect(() => { Native?.getAutostart().then(setAuto).catch(() => { }); }, []);
    const Toggle = (p: { k: "hideSidebars" | "lightDms"; title: string; desc: string; }) => (
        <label style={{ display: "flex", gap: 12, alignItems: "center", cursor: "pointer", padding: "6px 0" }}>
            <input type="checkbox" checked={!!s[p.k]} onChange={e => { settings.store[p.k] = e.target.checked; apply(); }} style={{ accentColor: "#7c3aed", width: 18, height: 18 }} />
            <span><div style={{ fontWeight: 600 }}>{p.title}</div><div style={{ opacity: 0.65, fontSize: 13 }}>{p.desc}</div></span>
        </label>
    );
    return (
        <div style={{ padding: "8px 4px", maxWidth: 680 }}>
            <div style={{ fontSize: 22, fontWeight: 700 }}>Serocord</div>
            <div style={{ opacity: 0.65, marginBottom: 16 }}>Language, performance, and accounts. Made by hoj2el.</div>

            <div style={box}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>Language / اللغة</div>
                <div style={{ display: "flex", gap: 8 }}>
                    {[["ar", "العربية"], ["en", "English"]].map(([v, label]) => (
                        <Button key={v} size="small" variant={s.language === v ? "primary" : "secondary"}
                            onClick={() => { settings.store.language = v as any; setLanguage(v); }}>{label}</Button>
                    ))}
                </div>
                <div style={{ opacity: 0.65, fontSize: 12, marginTop: 6 }}>Restart Discord to apply the language.</div>
            </div>

            <div style={box}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>Performance / الأداء</div>
                {MODES.map(([v, title, desc]) => (
                    <label key={v} style={{ display: "flex", gap: 12, alignItems: "center", cursor: "pointer", padding: "6px 0" }}>
                        <input type="radio" name="serocord-mode" checked={s.mode === v} onChange={() => { settings.store.mode = v as any; apply(); }} style={{ accentColor: "#7c3aed", width: 18, height: 18 }} />
                        <span><div style={{ fontWeight: 600 }}>{title}</div><div style={{ opacity: 0.65, fontSize: 13 }}>{desc}</div></span>
                    </label>
                ))}
            </div>

            <div style={box}>
                <Toggle k="hideSidebars" title="Hide side panels / إخفاء اللوحات الجانبية" desc="Member list, profile panel and activity column." />
                <Toggle k="lightDms" title="Light direct messages / رسائل خاصة خفيفة" desc="No animations in the DM list." />
            </div>

            <div style={box}>
                <label style={{ display: "flex", gap: 12, alignItems: "center", cursor: "pointer" }}>
                    <input type="checkbox" checked={auto} onChange={async e => { const on = e.target.checked; if (await Native.setAutostart(on)) setAuto(on); }} style={{ accentColor: "#7c3aed", width: 18, height: 18 }} />
                    <span><div style={{ fontWeight: 600 }}>Start with Windows / التشغيل مع ويندوز</div><div style={{ opacity: 0.65, fontSize: 13 }}>Serocord starts instead of Discord's own startup entry.</div></span>
                </label>
            </div>

            <div style={box}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>Session / الجلسة</div>
                <Button size="small" onClick={() => location.reload()}>Reload the interface (Ctrl+R)</Button>
            </div>

            <div style={box}><Accounts /></div>
            <div style={{ textAlign: "center", opacity: 0.6, fontSize: 12, padding: "8px 0" }}>Serocord · made by hoj2el</div>
        </div>
    );
}

export default definePlugin({
    name: "Serocord",
    description: "Serocord settings: language, performance mode, hide side panels, multi-account launcher.",
    authors: [{ name: "Serocord", id: 0n }],
    tags: ["Appearance", "Utility"],
    enabledByDefault: true,
    dependencies: ["Settings", "ServerListAPI"],
    startAt: StartAt.WebpackReady,
    settings,
    start() {
        SettingsPlugin.customEntries.push({
            key: "serocord",
            title: "Serocord",
            Component: SerocordPanel,
            Icon: Icon as any,
        });
        addServerListElement(ServerListRenderPosition.Above, ServerButton);
        apply();
        // Remember who is logged in to this profile so the account list can show it.
        const save = () => {
            const u: any = UserStore?.getCurrentUser?.();
            if (!u) return false;
            const avatar = u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : "";
            Native?.saveInfo({ username: u.username, globalName: u.globalName ?? "", avatar }).catch(() => { });
            return true;
        };
        if (!save()) {
            let tries = 0;
            const t = setInterval(() => { if (save() || ++tries > 30) clearInterval(t); }, 2000);
        }
    },
    stop() {
        removeServerListElement(ServerListRenderPosition.Above, ServerButton);
        removeFromArray(SettingsPlugin.customEntries, e => e.key === "serocord");
        document.getElementById(STYLE_ID)?.remove();
    },
});
