const { app, BrowserWindow, shell, nativeTheme, ipcMain, session, dialog, net: enet, MessageChannelMain } = require("electron");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

app.setPath("userData", path.join(app.getPath("appData"), "Glass DAW"));
app.setName("Glass DAW");
if (!app.requestSingleInstanceLock()) { app.quit(); return; }
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion,IntensiveWakeUpThrottling");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.setAppUserModelId("com.glassdaw.app");
nativeTheme.themeSource = "dark";

// sounds/ sits next to the app (resources/sounds) and mirrors the CDN paths the page asks for
const SOUNDS = app.isPackaged ? path.join(process.resourcesPath, "sounds") : path.join(__dirname, "..", "sounds");
ipcMain.handle("lib", async (_e, rel) => {
  rel = decodeURIComponent(String(rel));
  const f = path.resolve(SOUNDS, rel);
  if (!f.startsWith(path.resolve(SOUNDS) + path.sep)) return null;
  try { return await fs.promises.readFile(f); } catch { return null; }
});

// project files: save straight back to the file it came from (Ctrl+S), or ask where (first save / 名前を付けて保存)
ipcMain.handle("saveProject", async (_e, { name, bytes, path: p, ask }) => {
  let target = p;
  if (!target || ask) {
    const r = await dialog.showSaveDialog(win, { title: "保存", defaultPath: path.join(p ? path.dirname(p) : app.getPath("documents"), (name || "無題の曲") + ".gdaw"), filters: [{ name: "Glass DAW プロジェクト", extensions: ["gdaw"] }] });
    if (r.canceled || !r.filePath) return null; target = r.filePath;
  }
  const tmp = target + ".saving";
  await fs.promises.writeFile(tmp, Buffer.from(bytes)); await fs.promises.rename(tmp, target); // never leave a half-written file
  return target;
});
ipcMain.handle("openProject", async () => {
  const r = await dialog.showOpenDialog(win, { title: "開く", properties: ["openFile"], filters: [{ name: "Glass DAW プロジェクト", extensions: ["gdaw"] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return { path: r.filePaths[0], bytes: await fs.promises.readFile(r.filePaths[0]) };
});
ipcMain.handle("readFile", async (_e, p) => { try { return { path: p, bytes: await fs.promises.readFile(p) } } catch { return null; } });
ipcMain.handle("saveAs", async (_e, { name, bytes, ext, label }) => {
  const r = await dialog.showSaveDialog(win, { title: "書き出し", defaultPath: path.join(app.getPath("music"), name), filters: [{ name: label || ext.toUpperCase(), extensions: [ext] }] });
  if (r.canceled || !r.filePath) return null; await fs.promises.writeFile(r.filePath, Buffer.from(bytes)); return r.filePath;
});
// stems: ask for a folder once, then write every stem into it (only into folders the user picked here)
const pickedDirs = new Set();
ipcMain.handle("pickDir", async (_e, { title } = {}) => {
  const r = await dialog.showOpenDialog(win, { title: title || "書き出し先のフォルダ", defaultPath: app.getPath("music"), properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return null; pickedDirs.add(path.resolve(r.filePaths[0])); return r.filePaths[0];
});
ipcMain.handle("writeIn", async (_e, { dir, name, bytes }) => {
  dir = path.resolve(String(dir)); if (!pickedDirs.has(dir)) return null;
  const f = path.resolve(dir, path.basename(String(name))); if (path.dirname(f) !== dir) return null;
  await fs.promises.writeFile(f, Buffer.from(bytes)); return f;
});
ipcMain.handle("showItem", (_e, p) => { try { shell.showItemInFolder(String(p)); } catch {} });
// ---- VST3 plug-ins: a separate helper process (resources/vsthost/vsthost.exe) loads them, opens their windows and
// renders notes to audio. If a plug-in crashes, only the helper dies; it is restarted and the open plug-ins reopened.
const { spawn } = require("child_process");
const os = require("os");
const VSTHOST = app.isPackaged ? path.join(process.resourcesPath, "vsthost", "vsthost.exe") : path.join(__dirname, "..", "vsthost", "vsthost.exe");
const VTMP = path.join(os.tmpdir(), "glassdaw-vst-" + process.pid);
// free plug-ins that come with Glass DAW (resources/vst3), found without installing anything
const VBUNDLED = app.isPackaged ? path.join(process.resourcesPath, "vst3") : path.join(__dirname, "..", "vst3");
// a song saved with a bundled plug-in keeps working after the Glass DAW folder is moved
function vstFixPath(p) {
  if (fs.existsSync(p)) return p;
  const m = /([^\\/]+\.vst3)(?:[\\/]|$)/i.exec(p); if (!m) return p;
  const q = path.join(VBUNDLED, m[1]); return fs.existsSync(q) ? q : p;
}
// Surge XT reads its presets and wavetables from SurgeXTData next to the plug-in; as a fallback copy them to
// the usual place (C:\ProgramData\Surge XT) once, if that is allowed on this PC
// Glass DAW's Future Bass presets for Vital go into Vital's own user preset folder (Documents\Vital\User\Presets)
const VPRESETS = app.isPackaged ? path.join(process.resourcesPath, "vital-presets") : path.join(__dirname, "..", "vital-presets");
function vitalPresets(list) {
  try {
    if (!list.some(x => /^vital$/i.test(x.name)) || !fs.existsSync(VPRESETS)) return;
    copyVitalPresets(VPRESETS); copyVitalPresets(path.join(updDir(), "files", "vital-presets"));
  } catch {}
}
function copyVitalPresets(src, onlyIfVital) {
  try {
    if (!fs.existsSync(src)) return;
    const root = path.join(app.getPath("documents"), "Vital"); if (onlyIfVital && !fs.existsSync(root)) return;
    const dst = path.join(root, "User", "Presets", "Glass DAW"); fs.mkdirSync(dst, { recursive: true });
    for (const f of fs.readdirSync(src)) if (f.endsWith(".vital") && !fs.existsSync(path.join(dst, f))) fs.copyFileSync(path.join(src, f), path.join(dst, f));
  } catch {}
}
let surgeDataDone = false;
function surgeData() {
  if (surgeDataDone || process.platform !== "win32") return; surgeDataDone = true;
  try {
    const src = path.join(VBUNDLED, "Surge XT.vst3", "Contents", "x86_64-win", "SurgeXTData"), pd = process.env.ProgramData || "C:\\ProgramData";
    const dst = path.join(pd, "Surge XT");
    if (fs.existsSync(src) && !fs.existsSync(path.join(dst, "patches_factory"))) fs.cpSync(src, dst, { recursive: true });
  } catch {}
}
const vst = { proc: null, buf: "", queue: [], busy: null, opened: new Map(), streams: new Map() };
function vstStart() {
  if (vst.proc) return true;
  if (process.platform !== "win32" && !process.env.GLASSDAW_VSTHOST) return false;
  const exe = process.env.GLASSDAW_VSTHOST || VSTHOST; if (!fs.existsSync(exe) && !process.env.GLASSDAW_VSTHOST) return false;
  fs.mkdirSync(VTMP, { recursive: true });
  const cmd = process.env.GLASSDAW_VSTHOST ? process.env.GLASSDAW_VSTHOST.split(" ") : [exe];
  const p = spawn(cmd[0], [...cmd.slice(1)], { stdio: ["pipe", "pipe", "ignore"], windowsHide: false });
  vst.proc = p; vst.buf = "";
  p.stdout.setEncoding("utf8");
  p.stdout.on("data", d => {
    vst.buf += d; let i;
    while ((i = vst.buf.indexOf("\n")) >= 0) { const line = vst.buf.slice(0, i).replace(/\r$/, ""); vst.buf = vst.buf.slice(i + 1); const b = vst.busy; vst.busy = null; if (b) b.res(line); vstPump(); }
  });
  p.on("exit", () => { vst.proc = null; va.port = 0; const b = vst.busy; vst.busy = null; if (b) b.res("err\tthe plug-in host stopped (a plug-in may have crashed)"); vst.reopen = true; vstPump(); });
  p.stdin.on("error", () => {});
  return true;
}
function vstPump() {
  if (vst.busy || !vst.queue.length) return;
  if (!vstStart()) { for (const q of vst.queue.splice(0)) q.res("err\tVST is only available in the Windows app"); return; }
  if (vst.reopen) {
    vst.reopen = false;
    for (const [id, o] of vst.streams) vst.queue.unshift({ line: ["stream", id, o.sr, o.block].join("\t"), res: () => {} });
    for (const [id, o] of vst.opened) vst.queue.unshift({ line: ["open", id, o.path, o.cid, o.state || "-"].join("\t"), res: () => {} });
  }
  vst.busy = vst.queue.shift(); vst.proc.stdin.write(vst.busy.line + "\n");
}
const vstCmd = (...a) => new Promise(res => { vst.queue.push({ line: a.join("\t"), res }); vstPump(); });
const vstReply = l => { const i = l.indexOf("\t"), ok = l.startsWith("ok"); const body = i >= 0 ? l.slice(i + 1) : ""; return ok ? { ok: true, body } : { ok: false, error: body || l }; };
const vid = id => String(id).replace(/[^\w-]/g, "").slice(0, 40);
// realtime audio: blocks from the page go to the helper over local sockets and come straight back processed.
// Every plug-in instance gets its own connection, so the helper runs each one on its own thread (several cores at once)
// and a slow plug-in cannot hold up the others.
const net = require("net");
const va = { port: 0, conns: new Map(), tag: 1 };
async function vaPort() {
  if (va.port && vst.proc) return va.port;
  va.port = 0; const r = vstReply(await vstCmd("audioport")); if (!r.ok) return 0;
  va.port = Number(r.body) || 0; return va.port;
}
function vaConn(id) {
  let c = va.conns.get(id); if (c) return c;
  c = { id, sock: null, buf: Buffer.alloc(0), wait: new Map(), connecting: null, dead: false }; va.conns.set(id, c); return c;
}
function vaConnect(id) {
  const c = vaConn(id);
  if (c.sock) return Promise.resolve(true); if (c.connecting) return c.connecting;
  c.connecting = (async () => {
    const port = await vaPort(); if (!port) return false;
    return new Promise(res => {
      const s = net.connect(port, "127.0.0.1", () => { s.setNoDelay(true); c.sock = s; res(true); });
      s.on("data", d => vaData(c, d)); s.on("error", () => { va.port = 0; res(false); });
      s.on("close", () => { if (c.sock === s) { c.sock = null; c.buf = Buffer.alloc(0); } for (const [, w] of c.wait) vaPass(w); c.wait.clear(); });
    });
  })().finally(() => { c.connecting = null; });
  return c.connecting;
}
function vaClose(id) { const c = va.conns.get(id); if (!c) return; va.conns.delete(id); try { if (c.sock) c.sock.destroy(); } catch {} }
// no answer from the helper: the page gets its own input back (an effect) or silence (an instrument)
function vaPass(w) { try { const n = w.n; w.reply({ f: w.f, ok: false, L: w.L || new Float32Array(n), R: w.R || new Float32Array(n) }); } catch {} }
function vaData(c, d) {
  c.buf = c.buf.length ? Buffer.concat([c.buf, d]) : d;
  while (c.buf.length >= 4) {
    const len = c.buf.readUInt32LE(0); if (c.buf.length < 4 + len) break;
    const m = c.buf.subarray(4, 4 + len); c.buf = c.buf.subarray(4 + len);
    const tag = m.readUInt32LE(0), ok = (m[4] & 1) === 1, bad = (m[4] & 2) === 2, n = m.readUInt32LE(5), w = c.wait.get(tag); c.wait.delete(tag); if (!w) continue;
    const L = new Float32Array(n), R = new Float32Array(n);
    Buffer.from(L.buffer).set(m.subarray(9, 9 + n * 4)); Buffer.from(R.buffer).set(m.subarray(9 + n * 4, 9 + n * 8));
    try { w.reply({ f: w.f, ok, bad, L, R }); } catch {}
  }
}
// one block to the helper; reply(obj) gets the processed block back
function vaSend(i, o, reply) {
  const n = Math.min(8192, o.n | 0), w = { reply, f: o.f, n, L: o.L, R: o.R }, c = vaConn(i);
  if (!c.sock) { vaConnect(i); vaPass(w); return; }
  // the helper is far behind on this instance (a stall): answer at once instead of queueing more
  if (c.wait.size > 32) { vaPass(w); return; }
  const id = Buffer.from(i), ev = Array.isArray(o.ev) ? o.ev.slice(0, 4096) : [], prm = Array.isArray(o.prm) ? o.prm.slice(0, 4096) : [], hasIn = !!(o.L && o.R);
  const b = Buffer.alloc(4 + 4 + 1 + id.length + 4 + 4 + 1 + 8 + 4 + 1 + ev.length * 12 + 4 + prm.length * 12 + (hasIn ? n * 8 : 0)); let p = 4;
  const tag = va.tag++ >>> 0; if (va.tag > 0xfffffff0) va.tag = 1;
  p = b.writeUInt32LE(tag, p); p = b.writeUInt8(id.length, p); p += id.copy(b, p); p = b.writeUInt32LE(n, p); p = b.writeUInt32LE(ev.length, p); p = b.writeUInt8(hasIn ? 1 : 0, p);
  p = b.writeDoubleLE(Number(o.song) || 0, p); p = b.writeFloatLE(Number(o.bpm) || 120, p); p = b.writeUInt8(o.playing ? 1 : 0, p);
  for (const x of ev) { p = b.writeInt32LE(x[0] | 0, p); p = b.writeUInt8(x[1] & 3, p); p = b.writeUInt8(x[2] & 127, p); p = b.writeUInt16LE(0, p); p = b.writeFloatLE(Number(x[3]) || 0, p); }
  p = b.writeUInt32LE(prm.length, p); for (const x of prm) { p = b.writeUInt32LE(x[0] >>> 0, p); p = b.writeDoubleLE(Math.min(1, Math.max(0, Number(x[1]) || 0)), p); }
  if (hasIn) { Buffer.from(o.L.buffer, o.L.byteOffset, n * 4).copy(b, p); p += n * 4; Buffer.from(o.R.buffer, o.R.byteOffset, n * 4).copy(b, p); p += n * 4; }
  b.writeUInt32LE(b.length - 4, 0);
  c.wait.set(tag, w); c.sock.write(b);
}
// old pages: every block goes through the page's main thread
ipcMain.on("vsta", (e, o) => { const k = o.k, snd = e.sender; vaSend(vid(o.id), o, r => { r.k = k; snd.send("vsta", r); }); });
// newer pages: a MessagePort per plug-in that the page hands to its audio thread, so blocks go audio thread <-> here
// directly and the page's main thread (busy drawing the screen) is no longer on the audio path
ipcMain.on("vstport", (e, o) => {
  const { port1, port2 } = new MessageChannelMain(), i = vid(o && o.id);
  port1.on("message", ev => { const d = ev.data; if (d && d.n) vaSend(i, d, r => { try { port1.postMessage(r); } catch {} }); });
  port1.on("close", () => {});
  port1.start();
  e.sender.postMessage("vstport", String(o && o.k), [port2]);
});
ipcMain.handle("vst", async (_e, { op, id, path: pth, cid, state, sr, bpm, notes, secs, dir, block, cmd, args, files, plan, offline, plugs, from, to }) => {
  try {
    if (op === "eng") return await engOp({ cmd, args, files, plan, sr, offline, plugs, from, to });
    if (op === "available") return { ok: process.platform === "win32" && fs.existsSync(VSTHOST) || !!process.env.GLASSDAW_VSTHOST };
    if (op === "scan") {
      surgeData();
      const r = vstReply(await vstCmd("scan", dir ? String(dir) : "")); if (!r.ok) return r; r.list = JSON.parse(r.body);
      // also look in the Glass DAW folder of Documents (Documents\GlassDAW\VST3) without being asked
      let docs = ""; try { docs = path.join(app.getPath("documents"), "GlassDAW"); } catch {}
      for (const d of [VBUNDLED, docs]) {
        if (!d || !fs.existsSync(d) || (dir && path.resolve(String(dir)).toLowerCase() === path.resolve(d).toLowerCase())) continue;
        const b = vstReply(await vstCmd("scan", d));
        if (b.ok) for (const it of JSON.parse(b.body)) {
          it.bundled = d === VBUNDLED;
          if (!r.list.some(x => x.cid === it.cid)) r.list.push(it);
        }
      }
      vitalPresets(r.list);
      return r;
    }
    if (op === "open") {
      const i = vid(id); let sf = "-"; pth = vstFixPath(String(pth)); surgeData(); if (/vital/i.test(path.basename(pth))) vitalPresets([{ name: "Vital" }]);
      if (state) { sf = path.join(VTMP, i + ".state"); await fs.promises.mkdir(VTMP, { recursive: true }); await fs.promises.writeFile(sf, Buffer.from(state, "base64")); }
      const r = vstReply(await vstCmd("open", i, String(pth), String(cid), sf));
      if (r.ok) { vst.opened.set(i, { path: String(pth), cid: String(cid), state: sf }); r.info = JSON.parse(r.body); }
      return r;
    }
    if (op === "edit") return vstReply(await vstCmd("edit", vid(id)));
    if (op === "state") {
      const i = vid(id), f = path.join(VTMP, i + ".state"); await fs.promises.mkdir(VTMP, { recursive: true });
      const r = vstReply(await vstCmd("state", i, f)); if (!r.ok) return r;
      const b = await fs.promises.readFile(f); const o = vst.opened.get(i); if (o) o.state = f; return { ok: true, state: b.toString("base64") };
    }
    if (op === "render") {
      const i = vid(id), nf = path.join(VTMP, i + ".notes"), of = path.join(VTMP, i + "-" + Date.now() + ".wav"); await fs.promises.mkdir(VTMP, { recursive: true });
      await fs.promises.writeFile(nf, (notes || []).map(n => n.map(Number).join(" ")).join("\n"));
      const r = vstReply(await vstCmd("render", i, Number(sr) || 44100, Number(bpm) || 120, nf, of, Math.max(0.05, Number(secs) || 1))); if (!r.ok) return r;
      const b = await fs.promises.readFile(of); fs.promises.unlink(of).catch(() => {}); return { ok: true, wav: b };
    }
    if (op === "close") { vst.opened.delete(vid(id)); vst.streams.delete(vid(id)); vaClose(vid(id)); return vstReply(await vstCmd("close", vid(id))); }
    if (op === "stream") {
      const i = vid(id);
      if (!(await vaConnect(i))) return { ok: false, error: "the audio connection to the plug-in host failed" };
      const o = { sr: Number(sr) || 44100, block: Number(block) || 512 };
      const r = vstReply(await vstCmd("stream", i, o.sr, o.block)); if (r.ok) vst.streams.set(i, o); return r;
    }
    if (op === "params") { const r = vstReply(await vstCmd("params", vid(id))); if (r.ok) r.list = JSON.parse(r.body); return r; }
    if (op === "touched") { const r = vstReply(await vstCmd("touched", vid(id))); if (r.ok) r.p = JSON.parse(r.body); return r; }
    if (op === "unstream") { vst.streams.delete(vid(id)); return vstReply(await vstCmd("unstream", vid(id))); }
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  return { ok: false, error: "unknown" };
});
// the native engine inside the helper: the page hands over a plan and its audio, then plays or exports it
const ENG = { out: null };
async function engOp({ cmd, args, files, plan, sr, offline, plugs, from, to }) {
  const E = path.join(VTMP, "eng");
  if (cmd === "load") {
    await fs.promises.rm(E, { recursive: true, force: true }); await fs.promises.mkdir(E, { recursive: true });
    for (const [n, b] of files || []) await fs.promises.writeFile(path.join(E, path.basename(String(n))), Buffer.from(b));
    const pf = path.join(E, "plan.json"); await fs.promises.writeFile(pf, String(plan));
    const map = Object.entries(plugs || {}).map(([n, i]) => Number(n) + "=" + vid(i)).join(";") || "-";
    return vstReply(await vstCmd("eng_load", pf, E, Number(sr) || 48000, offline ? 1 : 0, map));
  }
  if (cmd === "render") {
    if (ENG.out) fs.promises.unlink(ENG.out).catch(() => {});
    ENG.out = path.join(VTMP, "eng-" + Date.now() + ".wav");
    return vstReply(await vstCmd("eng_render", ENG.out, Number(from) || 0, Number(to) || 0));
  }
  if (cmd === "result") {
    if (!ENG.out) return { ok: false, error: "no export" };
    const b = await fs.promises.readFile(ENG.out); fs.promises.unlink(ENG.out).catch(() => {}); ENG.out = null; return { ok: true, wav: b };
  }
  if (["status", "out", "outstop", "play", "stop", "loop", "mix", "pos", "unload"].includes(cmd)) {
    const r = vstReply(await vstCmd("eng_" + cmd, ...(args || []).map(String)));
    if (r.ok && (cmd === "status" || cmd === "out")) r.o = JSON.parse(r.body);
    return r;
  }
  return { ok: false, error: "unknown engine command" };
}
app.on("will-quit", () => { try { if (vst.proc) vst.proc.stdin.write("quit\n"); } catch {} try { fs.rmSync(VTMP, { recursive: true, force: true }); } catch {} });
const argFile = argv => argv.slice(1).find(a => /\.gdaw$/i.test(a) && fs.existsSync(a));
ipcMain.handle("startFile", () => argFile(process.argv) || null);

const stateFile = () => path.join(app.getPath("userData"), "window.json");
function loadBounds() { try { return JSON.parse(fs.readFileSync(stateFile(), "utf8")); } catch { return { width: 1400, height: 900 }; } }

// ---- updates: only the page (index.html) is fetched; it is saved in userData/update and used when its build is newer than the bundled one.
// The address is in UPD_URL below or in %APPDATA%/Glass DAW/update.json ({ "url": "..." }). Sounds and kits still come with the zip.
const SHELL = 2; // bump when main.js / preload.js change in a way a new page needs (then the update tells you to get the zip)
const UPD_URL = "https://raw.githubusercontent.com/inuisuko35-cyber/glass-daw-update/main";
const updDir = () => path.join(app.getPath("userData"), "update");
function updBase() { try { const c = JSON.parse(fs.readFileSync(path.join(app.getPath("userData"), "update.json"), "utf8")); if (c.url) return String(c.url).replace(/\/$/, ""); } catch {} return UPD_URL; }
const stampOf = b => { const m = b.toString("utf8", 0, Math.min(b.length, 4096)).match(/name="gd-build" content="(\d+)"/); return m ? Number(m[1]) : 0; };
const buildOf = f => { try { const fd = fs.openSync(f, "r"), b = Buffer.alloc(4096), n = fs.readSync(fd, b, 0, 4096, 0); fs.closeSync(fd); return stampOf(b.subarray(0, n)); } catch { return 0; } };
function pagePath() { const own = path.join(__dirname, "index.html"), up = path.join(updDir(), "index.html"); return buildOf(up) > buildOf(own) ? up : own; }
async function getBuf(url) { const r = await enet.fetch(url, { cache: "no-store" }); if (!r.ok) throw new Error("HTTP " + r.status); return Buffer.from(await r.arrayBuffer()); }
async function checkUpdate() {
  const base = updBase(); if (!base) return { ok: false, error: "no url" };
  const v = JSON.parse((await getBuf(base + "/version.json?t=" + Date.now())).toString("utf8")), cur = buildOf(pagePath());
  const nf = await updFiles(base, v.files || []);
  if (!(Number(v.build) > cur)) return { ok: true, latest: true, build: cur, files: nf };
  if (Number(v.shell || 1) > SHELL) return { ok: true, needZip: true, build: v.build, note: v.note || "" };
  const html = await getBuf(base + "/index.html?t=" + Date.now());
  if (crypto.createHash("sha256").update(html).digest("hex") !== v.sha256 || stampOf(html) !== Number(v.build)) throw new Error("download check failed");
  fs.mkdirSync(updDir(), { recursive: true }); const tmp = path.join(updDir(), "index.html.part"); fs.writeFileSync(tmp, html); fs.renameSync(tmp, path.join(updDir(), "index.html"));
  return { ok: true, updated: true, build: v.build, note: v.note || "", files: nf };
}
// extra small files (Vital presets) listed in version.json: kept in userData/update/files, new presets copied into Vital's folder
async function updFiles(base, list) {
  let n = 0;
  for (const it of list) {
    const rel = String(it.p || "").replace(/\\/g, "/");
    if (!/^vital-presets\/[^/]+\.vital$/.test(rel)) continue;
    const f = path.join(updDir(), "files", rel);
    try { if (crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex") === it.sha256) continue; } catch {}
    try {
      const b = await getBuf(base + "/files/" + rel.split("/").map(encodeURIComponent).join("/") + "?t=" + Date.now());
      if (crypto.createHash("sha256").update(b).digest("hex") !== it.sha256) continue;
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); n++;
    } catch {}
  }
  copyVitalPresets(path.join(updDir(), "files", "vital-presets"), true);
  return n;
}
ipcMain.handle("update", async () => { try { return await checkUpdate(); } catch (e) { return { ok: false, error: String(e && e.message || e) }; } });
ipcMain.handle("reloadPage", () => { if (win) win.loadFile(pagePath()); return true; });

// sound packs shipped as separate zips (GlassDAW-<date>-2-rhyx3.zip …): if they sit in Downloads, unpack them into
// resources/sounds on start, once each, so only the app zip has to be unpacked by hand
const zlib = require("zlib");
const inflateRaw = buf => new Promise((res, rej) => zlib.inflateRaw(buf, (e, r) => e ? rej(e) : res(r)));
async function extractSounds(file) {
  const b = await fs.promises.readFile(file);
  let eocd = -1; for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip");
  const count = b.readUInt16LE(eocd + 10); let p = b.readUInt32LE(eocd + 16), n = 0;
  const root = path.resolve(SOUNDS) + path.sep;
  for (let k = 0; k < count; k++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error("bad zip");
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28), xl = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), lho = b.readUInt32LE(p + 42);
    const name = b.toString("utf8", p + 46, p + 46 + nl); p += 46 + nl + xl + cl;
    const m = name.match(/(?:^|\/)resources\/sounds\/(.+)$/); if (!m || name.endsWith("/")) continue;
    const dest = path.resolve(SOUNDS, m[1]); if (!dest.startsWith(root)) continue;
    const ds = lho + 30 + b.readUInt16LE(lho + 26) + b.readUInt16LE(lho + 28), raw = b.subarray(ds, ds + csize);
    const data = method === 0 ? raw : method === 8 ? await inflateRaw(raw) : null; if (!data) continue;
    await fs.promises.mkdir(path.dirname(dest), { recursive: true }); await fs.promises.writeFile(dest, data); n++;
  }
  return n;
}
async function importSoundZips(say) {
  let dl, names; try { dl = app.getPath("downloads"); names = await fs.promises.readdir(dl); } catch { return; }
  const zips = names.filter(n => /^GlassDAW-\d+-[2-9]-.+\.zip$/i.test(n)).sort(); if (!zips.length) return;
  const markF = path.join(app.getPath("userData"), "imported-sound-zips.json"); let mark = {}; try { mark = JSON.parse(fs.readFileSync(markF, "utf8")); } catch {}
  for (const z of zips) {
    const f = path.join(dl, z); let st; try { st = fs.statSync(f); } catch { continue; }
    const key = z + ":" + st.size; if (mark[key]) continue;
    say(`音のパックを取り込んでいます…（${z}）`);
    try { const n = await extractSounds(f); mark[key] = Date.now(); fs.writeFileSync(markF, JSON.stringify(mark)); say(`「${z}」の音を取り込みました（${n}ファイル）。このzipは消してもだいじょうぶです`); }
    catch (e) { say(`「${z}」を取り込めませんでした（${e.message}）。もう一度ダウンロードしてみてください`); }
  }
}
let win;
function create() {
  const OK = ["media", "midi", "midiSysex", "clipboard-read", "clipboard-sanitized-write", "speaker-selection"];
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(OK.includes(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => OK.includes(perm)); // device names in オーディオ設定, output switching
  win = new BrowserWindow({
    ...loadBounds(), minWidth: 900, minHeight: 600,
    title: "Glass DAW",
    icon: path.join(__dirname, "icon.png"),
    backgroundColor: "#070a14",
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false, spellcheck: false }
  });
  win.setMenu(null);
  win.loadFile(pagePath());
  win.once("ready-to-show", () => { win.show(); win.webContents.focus(); });
  win.webContents.once("did-finish-load", () => importSoundZips(msg => { if (win && !win.isDestroyed()) win.webContents.executeJavaScript(`typeof toast === "function" && toast(${JSON.stringify(msg)}, 8000)`).catch(() => {}); }));
  const ext = u => { if (/^https?:\/\//i.test(u)) shell.openExternal(u); };
  win.webContents.setWindowOpenHandler(({ url }) => { ext(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { e.preventDefault(); ext(url); });
  win.webContents.on("before-input-event", (_e, i) => { if (i.type === "keyDown" && i.key === "F12") win.webContents.toggleDevTools(); });
  // the page asks before leaving when there are unsaved changes; Electron needs us to show that question
  win.webContents.on("will-prevent-unload", e => {
    const c = dialog.showMessageBoxSync(win, { type: "warning", buttons: ["保存せずに閉じる", "キャンセル"], defaultId: 1, cancelId: 1, title: "Glass DAW", message: "保存していない変更があります。", detail: "閉じると、最後に保存してからの変更は消えます（自動の控えからは戻せることがあります）。" });
    if (c === 0) e.preventDefault();
  });
  win.on("page-title-updated", e => { e.preventDefault(); win.setTitle(win.webContents.getTitle()); });
  win.on("close", () => { try { fs.writeFileSync(stateFile(), JSON.stringify(win.getNormalBounds())); } catch {} });
}
app.on("second-instance", (_e, argv) => { const f = argFile(argv); if (f && win) win.webContents.send("openPath", f); if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.whenReady().then(create);
app.on("window-all-closed", () => app.quit());
