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
import { React, ReactDOM, useState, } from "@webpack/common";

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

const CSS_COMPACT = `
[class*="messageListItem_"] [class*="message_"] { padding-top: 0 !important; padding-bottom: 0 !important; min-height: 0 !important; }
[class*="groupStart_"] { margin-top: 6px !important; }
`;
const CSS_NITRO = `
li:has(> a[href="/store"]), li:has(> a[href="/shop"]), a[href="/store"], a[href="/shop"] { display: none !important; }
`;
const CSS_FOCUS = `
nav[aria-label*="erver"], nav[class*="guilds_"] { display: none !important; }
`;

function animCss(): string {
    const s = settings.store;
    const base = (ms: number) => `
*, *::before, *::after { transition-duration: ${ms}ms !important; transition-delay: 0s !important; animation-duration: ${ms}ms !important; animation-delay: 0s !important; scroll-behavior: auto !important; }
`;
    if (s.animation === "none") return base(0);
    if (s.animation === "serocord") return base(110) + `[class*="scroller_"] { scroll-behavior: auto !important; }\n`;
    if (s.animation === "custom") {
        const ms = Math.max(0, Math.min(500, Number(s.animMs) || 0));
        return base(ms) + (s.animLoop ? "" : `*, *::before, *::after { animation-iteration-count: 1 !important; }\n`);
    }
    return "";
}

function apply() {
    const s = settings.store;
    let css = "";
    if (s.mode === "balanced") css += CSS_BALANCED;
    if (s.mode === "light") css += CSS_LIGHT;
    if (s.hideSidebars) css += CSS_SIDEBARS;
    if (s.lightDms) css += CSS_LIGHT_DMS;
    if (s.compactChat) css += CSS_COMPACT;
    if (s.hideNitro) css += CSS_NITRO;
    if (s.focusMode) css += CSS_FOCUS;
    css += animCss();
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

const TXT = {
    ar: { anim: "الأنميشن", aAuto: "حسب الأداء", aNone: "بدون", aSero: "Serocord", aCustom: "مخصص", ms: "مدة الحركة (م.ث)", loop: "إبقاء الحركات المتكررة (التحميل)", close: "إغلاق", perf: "الأداء", light: "خفيف", balanced: "متوازن", smooth: "سلس", sb: "إخفاء اللوحات الجانبية", compact: "محادثة مضغوطة", nitro: "إخفاء إعلانات Nitro والمتجر", focus: "وضع التركيز (إخفاء قائمة السيرفرات)", reload: "إعادة تحميل الواجهة" },
    en: { anim: "Animations", aAuto: "Follow mode", aNone: "None", aSero: "Serocord", aCustom: "Custom", ms: "Animation length (ms)", loop: "Keep looping animations (spinners)", close: "Close", perf: "Performance", light: "Light", balanced: "Balanced", smooth: "Smooth", sb: "Hide side panels", compact: "Compact chat", nitro: "Hide Nitro & Shop upsells", focus: "Focus mode (hide server list)", reload: "Reload the interface" },
};
const tx = () => TXT[(settings.store.language as "ar" | "en") === "en" ? "en" : "ar"];

type BoolKey = "hideSidebars" | "compactChat" | "hideNitro" | "focusMode";
function Quick() {
    const t = tx();
    const s = settings.use(["mode", "hideSidebars", "compactChat", "hideNitro", "focusMode", "animation", "animMs", "animLoop"]);
    const Row = (p: { k: BoolKey; label: string; }) => (
        <label style={{ display: "flex", gap: 10, alignItems: "center", cursor: "pointer", padding: "6px 0" }}>
            <input type="checkbox" checked={!!s[p.k]} onChange={e => { settings.store[p.k] = e.target.checked; apply(); }} style={{ accentColor: "#9aa4b2", width: 18, height: 18 }} />
            <span>{p.label}</span>
        </label>
    );
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontWeight: 600 }}>{t.perf}</div>
            <div style={{ display: "flex", gap: 8 }}>
                {([["light", t.light], ["balanced", t.balanced], ["smooth", t.smooth]] as const).map(([v, label]) => (
                    <Button key={v} size="small" variant={s.mode === v ? "primary" : "secondary"} onClick={() => { settings.store.mode = v as any; apply(); }}>{label}</Button>
                ))}
            </div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>{t.anim}</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {([["auto", t.aAuto], ["none", t.aNone], ["serocord", t.aSero], ["custom", t.aCustom]] as const).map(([v, label]) => (
                    <Button key={v} size="small" variant={s.animation === v ? "primary" : "secondary"} onClick={() => { settings.store.animation = v as any; apply(); }}>{label}</Button>
                ))}
            </div>
            {s.animation === "custom" && <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <label style={{ fontSize: 13 }}>{t.ms}: <b>{Number(s.animMs) || 0}</b>
                    <input type="range" min={0} max={500} step={10} value={Number(s.animMs) || 0} onChange={e => { settings.store.animMs = Number(e.target.value); apply(); }} style={{ width: "100%", accentColor: "#9aa4b2" }} />
                </label>
                <label style={{ display: "flex", gap: 10, alignItems: "center", cursor: "pointer", fontSize: 13 }}>
                    <input type="checkbox" checked={!!s.animLoop} onChange={e => { settings.store.animLoop = e.target.checked; apply(); }} style={{ accentColor: "#9aa4b2", width: 16, height: 16 }} />
                    <span>{t.loop}</span>
                </label>
            </div>}
            <Row k="hideSidebars" label={t.sb} />
            <Row k="compactChat" label={t.compact} />
            <Row k="hideNitro" label={t.nitro} />
            <Row k="focusMode" label={t.focus} />
            <div><Button size="small" onClick={() => location.reload()}>{t.reload}</Button></div>
        </div>
    );
}

function UpdateBanner() {
    const [rel, setRel] = useState<any>(null);
    const [hidden, setHidden] = useState(false);
    const [busy, setBusy] = useState("");
    const ar = (settings.store.language as string) !== "en";
    React.useEffect(() => {
        let dead = false;
        const run = async () => {
            try {
                const info = await Native.getInfo();
                const list = await Native.getReleases();
                if (!dead && list.length && isNewer(list[0].tag, info.version)) setRel(list[0]);
            } catch { }
        };
        const first = setTimeout(run, 8000);
        const every = setInterval(run, 6 * 60 * 60 * 1000);
        return () => { dead = true; clearTimeout(first); clearInterval(every); };
    }, []);
    if (!rel || hidden) return null;
    const nd: any = { WebkitAppRegion: "no-drag" };
    const btn = (primary: boolean): React.CSSProperties => ({
        ...nd, cursor: "pointer", border: primary ? "none" : "1px solid rgba(255,255,255,.7)", borderRadius: 4, padding: "2px 12px", fontSize: 13, fontWeight: 600,
        background: primary ? "#fff" : "transparent", color: primary ? "#5865f2" : "#fff",
    });
    return ReactDOM.createPortal(
        <div style={{ ...nd, position: "fixed", top: 3, left: "50%", transform: "translateX(-50%)", zIndex: 2147483000, display: "flex", gap: 10, alignItems: "center", padding: "3px 6px 3px 14px", borderRadius: 8, background: "var(--brand-500, #5865f2)", color: "#fff", fontSize: 13, boxShadow: "0 2px 10px rgba(0,0,0,.4)", whiteSpace: "nowrap" }}>
            <span style={{ fontWeight: 600 }}>
                {busy || (ar ? `يوجد تحديث جديد لـ Serocord (${rel.tag})` : `A new Serocord update is available (${rel.tag})`)}
            </span>
            {!busy && <>
                <button style={btn(true)} onClick={async () => { setBusy(ar ? "جاري التنزيل… سيُغلق Serocord ويُثبّت" : "Downloading… Serocord will close and install"); if (!(await Native.installUpdate(rel.asset))) setBusy(ar ? "تعذّر التنزيل" : "Download failed"); }}>{ar ? "تحديث الآن" : "Update now"}</button>
                <button style={btn(false)} onClick={() => setHidden(true)}>{ar ? "لاحقاً" : "Later"}</button>
            </>}
        </div>,
        document.body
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
    if (!serverButton) return <UpdateBanner />;
    const overlay = open && ReactDOM.createPortal(
        <div
            onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}
            style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,.6)", display: "grid", placeItems: "center" }}
        >
            <div style={{ width: 460, maxWidth: "92vw", maxHeight: "86vh", overflow: "auto", padding: 20, borderRadius: 14, background: "var(--background-primary, #313338)", color: "var(--text-normal, #fff)", boxShadow: "0 12px 40px rgba(0,0,0,.5)", border: "1px solid #9aa4b266" }}>
                <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
                    <div style={{ flex: 1, fontSize: 18, fontWeight: 700 }}>Serocord</div>
                    <Button size="small" variant="secondary" onClick={() => setOpen(false)}>{tx().close}</Button>
                </div>
                <Quick />
                <div style={{ textAlign: "center", opacity: 0.6, fontSize: 12, paddingTop: 12 }}>made by hoj2el</div>
            </div>
        </div>,
        document.body
    );
    return (
        <>
            <ServerListItem id="serocord-server-button" icon={Icon as any} tooltip="Serocord" onClick={() => setOpen(true)} />
            {overlay}
            <UpdateBanner />
        </>
    );
}

const settings = definePluginSettings({
    serverButton: {
        type: OptionType.BOOLEAN,
        description: "Show the Serocord quick-settings button above the server list",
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
    animation: {
        type: OptionType.SELECT,
        description: "Animations: follow performance mode, none, Serocord's calm preset, or custom",
        options: [
            { label: "Follow performance mode", value: "auto", default: true },
            { label: "No animations", value: "none" },
            { label: "Serocord (short and calm)", value: "serocord" },
            { label: "Custom", value: "custom" },
        ],
        onChange: () => apply(),
    },
    animMs: { type: OptionType.NUMBER, description: "Custom animation length in milliseconds (0-500)", default: 120, onChange: () => apply() },
    animLoop: { type: OptionType.BOOLEAN, description: "Custom: keep looping animations (spinners, pulses)", default: true, onChange: () => apply() },
    compactChat: { type: OptionType.BOOLEAN, description: "Compact chat spacing", default: false, onChange: () => apply() },
    hideNitro: { type: OptionType.BOOLEAN, description: "Hide Nitro and Shop upsells", default: true, onChange: () => apply() },
    focusMode: { type: OptionType.BOOLEAN, description: "Focus mode: hide the server list", default: false, onChange: () => apply() },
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

const AB = {
    ar: { title: "حول Serocord والتحديثات", ver: "إصدارك", latest: "آخر إصدار", check: "فحص التحديثات", checking: "جاري الفحص…", upToDate: "أنت على آخر إصدار ✓", newer: "يوجد تحديث جديد", update: "تحديث الآن", updating: "جاري التنزيل… سيُغلق Serocord ويُثبّت", failed: "تعذّر الاتصال بـ GitHub", notes: "سجل الإصدارات", profile: "الحساب الحالي", folder: "مجلد البيانات", logs: "ملف السجل", gh: "صفحة الإصدارات", none: "لا توجد ملاحظات" },
    en: { title: "About Serocord & updates", ver: "Your version", latest: "Latest", check: "Check for updates", checking: "Checking…", upToDate: "You're up to date ✓", newer: "A new update is available", update: "Update now", updating: "Downloading… Serocord will close and install", failed: "Couldn't reach GitHub", notes: "Release history", profile: "Current profile", folder: "Data folder", logs: "Log file", gh: "Releases page", none: "No notes" },
};
const vnum = (v: string) => v.replace(/^v/, "").split(".").map(x => parseInt(x, 10) || 0);
const isNewer = (a: string, b: string) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) { if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); } return false; };

function About() {
    const t = AB[(settings.store.language as "ar" | "en") === "en" ? "en" : "ar"];
    const [info, setInfo] = useState<any>(null);
    const [rel, setRel] = useState<any[] | null>(null);
    const [state, setState] = useState("");
    const check = async () => {
        setState(t.checking);
        try {
            const r = await Native.getReleases();
            setRel(r);
            setState(r.length && isNewer(r[0].tag, info?.version ?? "0") ? t.newer : t.upToDate);
        } catch { setState(t.failed); }
    };
    React.useEffect(() => { Native?.getInfo().then(setInfo).catch(() => { }); }, []);
    React.useEffect(() => { if (info) check(); }, [info]);
    const newest = rel?.[0];
    const hasNew = !!newest && isNewer(newest.tag, info?.version ?? "0");
    const line = (k: string, v: string) => <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "3px 0", fontSize: 13 }}><span style={{ opacity: 0.65 }}>{k}</span><span style={{ fontWeight: 600, wordBreak: "break-all", textAlign: "end" }}>{v}</span></div>;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontWeight: 600 }}>{t.title}</div>
            {line(t.ver, info?.version ?? "…")}
            {line(t.latest, newest?.tag ?? "…")}
            {line(t.profile, info?.profile ?? "…")}
            {line(t.folder, info?.dataDir ?? "…")}
            <div style={{ fontSize: 13, color: hasNew ? "#f0b232" : undefined }}>{state}</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button size="small" variant="secondary" onClick={check}>{t.check}</Button>
                {hasNew && <Button size="small" onClick={async () => { setState(t.updating); if (!(await Native.installUpdate(newest.asset))) setState(t.failed); }}>{t.update}</Button>}
                <Button size="small" variant="secondary" onClick={() => Native.openPath("data")}>{t.folder}</Button>
                <Button size="small" variant="secondary" onClick={() => Native.openPath("logs")}>{t.logs}</Button>
                <Button size="small" variant="secondary" onClick={() => Native.openPath("releases")}>{t.gh}</Button>
            </div>
            {!!rel?.length && <div style={{ fontWeight: 600, marginTop: 6 }}>{t.notes}</div>}
            {(rel ?? []).map(r => (
                <div key={r.tag} style={{ padding: "8px 10px", borderRadius: 8, background: "var(--background-tertiary, #1e1f22)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}><span>{r.name}</span><span style={{ opacity: 0.6, fontSize: 12 }}>{r.date}</span></div>
                    <div style={{ opacity: 0.75, fontSize: 12, whiteSpace: "pre-wrap", marginTop: 4 }}>{r.body || t.none}</div>
                </div>
            ))}
        </div>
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
            <div style={{ opacity: 0.65, marginBottom: 16 }}>Language, performance, and quick tools. Made by hoj2el.</div>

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

            <div style={box}><Quick /></div>
            <div style={box}><About /></div>
            <div style={{ textAlign: "center", opacity: 0.6, fontSize: 12, padding: "8px 0" }}>Serocord · made by hoj2el</div>
        </div>
    );
}

export default definePlugin({
    name: "Serocord",
    description: "Serocord settings: language, performance mode, hide side panels, quick tools.",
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
        Native?.pinToSerocord().catch(() => { });
    },
    stop() {
        removeServerListElement(ServerListRenderPosition.Above, ServerButton);
        removeFromArray(SettingsPlugin.customEntries, e => e.key === "serocord");
        document.getElementById(STYLE_ID)?.remove();
    },
});
