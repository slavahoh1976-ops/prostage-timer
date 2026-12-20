// ProStage Timer — настольная версия (Windows / Mac), оболочка Electron.
// Внутри — та же программа, что в браузере (web/index.html). Оболочка добавляет:
//   • живой список дисплеев (подключили / отключили — список обновился);
//   • окно видеовыхода без рамки ровно по выбранному дисплею, поверх всего, без щелчка пользователя;
//   • автообновление с GitHub (Windows с установкой и без, Mac из ZIP), файл сверяется по SHA-256.
"use strict";
const { app, BrowserWindow, Menu, screen, session, shell, ipcMain, net, globalShortcut } = require("electron");
const path = require("path");

const APP_TITLE = "ProStage Timer";
const INDEX = path.join(__dirname, "web", "index.html");
const PRELOAD = path.join(__dirname, "preload.js");
const ICON = path.join(__dirname, "build", "icon.png");
const MAC = process.platform === "darwin";
const REPO = "slavahoh1976-ops/prostage-timer";

const FIRST = app.requestSingleInstanceLock();
if (!FIRST) app.quit();

let main = null;
let out = null;       // окно видеовыхода
let outDisp = null;   // id дисплея, на котором стоит выход

// дисплеи для страницы: window.getScreenDetails (логические пиксели, как у Chrome)
function displaysForPage() {
  const prim = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: String(d.id),
    label: d.label || "Дисплей " + (i + 1),
    left: d.bounds.x, top: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
    availLeft: d.workArea.x, availTop: d.workArea.y, availWidth: d.workArea.width, availHeight: d.workArea.height,
    devicePixelRatio: d.scaleFactor || 1,
    isPrimary: d.id === prim,
    isInternal: !!d.internal
  }));
}
// дисплеи для меню «Видеовыход» — как в VLP: номер, имя, реальные пиксели, масштаб, частота, где окно программы
function displaysInfo() {
  const prim = screen.getPrimaryDisplay().id;
  const mine = main && !main.isDestroyed() ? screen.getDisplayMatching(main.getBounds()).id : prim;
  return screen.getAllDisplays().map((d, i) => ({
    id: String(d.id), index: i + 1, label: d.label || "Дисплей " + (i + 1),
    w: Math.round(d.bounds.width * (d.scaleFactor || 1)), h: Math.round(d.bounds.height * (d.scaleFactor || 1)),
    scale: d.scaleFactor || 1, hz: d.displayFrequency || 0, primary: d.id === prim, current: d.id === mine,
    busy: d.id === outDisp, internal: !!d.internal
  }));
}
function sendDisplays() {
  if (main && !main.isDestroyed()) main.webContents.send("ps-displays", displaysForPage());
}
function sendOutState() {
  if (main && !main.isDestroyed()) main.webContents.send("ps-output-state", { open: !!(out && !out.isDestroyed()), displayId: outDisp == null ? null : String(outDisp) });
}

// ВИДЕОВЫХОД — как в VLP: окно без рамки ровно по выбранному дисплею, поверх всего (кроме случая, когда это экран
// самой программы — тогда до неё можно добраться Alt+Tab). Ctrl+Shift+D (⌘+Shift+D) гасит выход, даже если он закрыл программу.
function openOutput(displayId) {
  const d = screen.getAllDisplays().find((x) => String(x.id) === String(displayId));
  if (!d) return { ok: false, error: "Дисплей не найден — его отключили?" };
  const toSelf = !!(main && !main.isDestroyed() && screen.getDisplayMatching(main.getBounds()).id === d.id);
  if (out && !out.isDestroyed()) out.destroy();
  const b = d.bounds;
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height, show: false, frame: false, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false, enableLargerThanScreen: true,
    skipTaskbar: !toSelf, focusable: toSelf, alwaysOnTop: !toSelf,
    backgroundColor: "#000000", title: "Видеовыход — " + APP_TITLE,
    webPreferences: { preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false, backgroundThrottling: false }
  });
  out = win; outDisp = d.id;
  win.setMenuBarVisibility(false);
  win.on("page-title-updated", (e) => e.preventDefault());
  win.loadFile(INDEX, { query: { output: "1" } });
  win.once("ready-to-show", () => {
    if (win.isDestroyed()) return;
    if (!toSelf) win.setAlwaysOnTop(true, "screen-saver");
    if (MAC && !toSelf) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setBounds(b, false);
    if (toSelf) { win.show(); win.focus(); } else win.showInactive();
    // Windows иногда подправляет окно при показе — ставим ещё раз
    setTimeout(() => { if (!win.isDestroyed()) win.setBounds(b, false); }, 150);
    if (!toSelf && main && !main.isDestroyed()) main.focus();
  });
  try { globalShortcut.unregister("CommandOrControl+Shift+D"); globalShortcut.register("CommandOrControl+Shift+D", () => closeOutput()); } catch (e) { /* занято другой программой */ }
  win.on("closed", () => {
    if (out === win) {
      out = null; outDisp = null;
      try { globalShortcut.unregister("CommandOrControl+Shift+D"); } catch (e) { /* нет */ }
      sendOutState();
    }
  });
  sendOutState();
  return { ok: true, display: { id: String(d.id), w: Math.round(b.width * d.scaleFactor), h: Math.round(b.height * d.scaleFactor) } };
}
function closeOutput() {
  if (out && !out.isDestroyed()) out.close();
}
// дисплей отключили — выход убираем сразу, чтобы система не «уронила» его на экран с программой
function hideLost() {
  if (!out || out.isDestroyed() || outDisp === null) return;
  if (!screen.getAllDisplays().some((d) => d.id === outDisp)) closeOutput();
}

function createMain() {
  const wa = screen.getPrimaryDisplay().workArea;
  main = new BrowserWindow({
    x: wa.x, y: wa.y, width: Math.min(wa.width, 1500), height: Math.min(wa.height, 960),
    minWidth: Math.min(900, wa.width), minHeight: Math.min(560, wa.height),
    backgroundColor: "#090d16", title: APP_TITLE, icon: ICON, show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false, backgroundThrottling: false }
  });
  main.once("ready-to-show", () => { main.maximize(); main.show(); });
  main.on("page-title-updated", (e) => { e.preventDefault(); main.setTitle(APP_TITLE); });
  // ссылки на сайты — во внешнем браузере; другие окна страница сама не открывает
  main.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  main.on("closed", () => { closeOutput(); ndiStop(); main = null; app.quit(); });
  main.loadFile(INDEX);
  if (process.env.PS_SELFTEST) selftest(process.env.PS_SELFTEST);
}

// Самопроверка для автосборки: PS_SELFTEST=<папка> — программа грузится, запускает отсчёт, выводит на дисплей 1
// (проверка: окно ровно по дисплею и показывает таймер, а не пульт), затемнение доходит до выхода, Ctrl+Shift+D гасит выход;
// NDI — включается, кадры уходят, и программа сама находит свой источник в сети и принимает из него кадр.
function selftest(dir) {
  const fs = require("fs");
  const rep = { ok: false };
  const done = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "selftest.json"), JSON.stringify(rep, null, 1)); } catch (e) { /* нет папки */ } app.exit(rep.ok ? 0 : 1); };
  setTimeout(() => { rep.timeout = true; done(); }, 110000);
  main.webContents.once("did-finish-load", async () => {
    const js = (w, code) => w.webContents.executeJavaScript(code, true);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      await wait(1500);
      rep.version = await js(main, "PS_VERSION");
      rep.native = await js(main, "NATIVE");
      rep.background = await js(main, "getComputedStyle(document.body).backgroundColor");
      rep.displays = displaysInfo().map((d) => d.index + ": " + d.label + " " + d.w + "x" + d.h + (d.current ? " (программа)" : ""));
      await js(main, "setQuickMinutes(5); toggleTimer(); true");
      await wait(2000);
      rep.preview = await js(main, "miniStage.digits.textContent");
      // меню «Видеовыход»: открывается и показывает дисплеи
      rep.menuDisplays = await js(main, "(async () => { document.getElementById('outBtn').click(); await new Promise(r => setTimeout(r, 600)); return document.querySelectorAll('#outMenu .disp').length; })()");
      // вывод на дисплей 1 (как щелчок по нему в меню)
      const d0 = screen.getAllDisplays()[0];
      rep.openResult = await js(main, `window.PS_NATIVE.openOutput(${JSON.stringify(String(d0.id))})`);
      await wait(4000);
      const near = (a, b) => ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= 2);
      rep.output = out && !out.isDestroyed() ? { visible: out.isVisible(), bounds: out.getBounds(), display: d0.bounds } : null;
      rep.outputOnDisplay = !!(rep.output && rep.output.visible && near(rep.output.bounds, d0.bounds));
      rep.outputDigits = out ? await js(out, "fullStage.digits.textContent") : "";
      rep.outputShowsPanel = out ? await js(out, "getComputedStyle(document.getElementById('app-shell')).display !== 'none'") : null;
      rep.outBtn = await js(main, "document.getElementById('outLabel').textContent");
      await js(main, "state.out.black = true; broadcastState(); true");
      await wait(800);
      rep.blackOnOutput = out ? await js(out, "getComputedStyle(fullStage.veil).display === 'flex'") : false;
      await js(main, "state.out.black = false; broadcastState(); true");
      closeOutput();
      await wait(800);
      rep.closed = !(out && !out.isDestroyed());
      rep.updateKind = updateKind();
      // NDI
      rep.ndiAvailable = !!loadNdiMod();
      if (rep.ndiAvailable) {
        await js(main, "state.ndi.enabled = true; state.ndi.width = 1280; state.ndi.height = 720; state.ndi.fps = 30; broadcastState(); ndiPush(); true");
        await wait(5000);
        rep.ndi = ndiStatus();
        rep.ndiLoop = await ndiLoopback(12000);
        await js(main, "state.ndi.enabled = false; broadcastState(); ndiPush(); true");
      } else rep.ndiErr = ndi.loadErr;
      const ndiOk = !rep.ndiAvailable ? process.platform !== "win32" : !!(rep.ndi && rep.ndi.frames > 0);
      rep.ok = rep.native === true && /^\d\d:\d\d$/.test(rep.preview) && rep.menuDisplays >= 1 && rep.outputOnDisplay && rep.outputShowsPanel === false
        && /^\d\d:\d\d$/.test(rep.outputDigits) && rep.blackOnOutput === true && rep.closed && ndiOk;
    } catch (e) { rep.error = String(e && e.stack || e); }
    done();
  });
}

// ---- NDI — как в VLP: невидимое окно выхода (offscreen) рисует таймер в разрешении потока, кадры BGRA
// с постоянной частотой уходят в сеть. Модуль — grandiose (NDI SDK 6) в native/ndi. Windows и Mac.
const ndi = { M: null, loadErr: "", sender: null, win: null, cfg: null, frame: null, busy: false, frames: 0, timer: null, sendErr: "" };
function loadNdiMod() {
  if (ndi.M || ndi.loadErr) return ndi.M;
  try {
    const M = require(path.join(__dirname, "native", "ndi", "index.js"));
    // NDIlib_initialize — по правилам NDI SDK обязателен до любой работы с NDI
    if (M.isSupportedCPU && !M.isSupportedCPU()) throw new Error("процессор не поддерживает NDI");
    if (M.initialize && M.initialize() === false) throw new Error("NDI не запустился (NDIlib_initialize)");
    ndi.M = M;
  } catch (e) {
    const msg = String(e && e.message || e);
    // старая macOS: библиотека NDI 6 собрана для macOS новее (dyld не знает её команды загрузки)
    if (MAC && /0x80000034|LC_DYLD_CHAINED_FIXUPS|no suitable image|Symbol not found|built for (mac|macOS)/i.test(msg)) {
      ndi.loadErr = "библиотека NDI 6 не работает на этой версии macOS (" + require("os").release() + ") — нужна macOS новее";
    } else if (/Cannot find module/i.test(msg)) {
      ndi.loadErr = "модуля NDI нет в этой сборке";
    } else ndi.loadErr = "модуль NDI не загрузился: " + msg.split("\n")[0];
  }
  return ndi.M;
}
function fpsRatio(f) {
  const map = { 23.976: [24000, 1001], 29.97: [30000, 1001], 59.94: [60000, 1001] };
  return map[f] || [Math.round(f * 1000), 1000];
}
async function ndiStop() {
  clearInterval(ndi.timer); ndi.timer = null;
  if (ndi.win && !ndi.win.isDestroyed()) ndi.win.destroy();
  ndi.win = null; ndi.frame = null; ndi.cfg = null; ndi.busy = false;
  const s = ndi.sender; ndi.sender = null;
  if (s && s.destroy) { try { await s.destroy(); } catch (e) { /* уже закрыт */ } }
}
async function ndiStart(cfg) {
  const M = loadNdiMod();
  if (!M) throw new Error(ndi.loadErr);
  ndi.frames = 0; ndi.sendErr = "";
  ndi.sender = await M.send({ name: cfg.name, clockVideo: false, clockAudio: false });
  ndi.cfg = cfg;
  // окно в логических пикселях: масштаб экрана (125 %, 150 %, Retina) увеличит кадр — подгоняем по первым кадрам
  const sf = screen.getPrimaryDisplay().scaleFactor || 1;
  const win = new BrowserWindow({
    show: false, frame: false, useContentSize: true, enableLargerThanScreen: true, skipTaskbar: true,
    width: Math.max(1, Math.round(cfg.width / sf)), height: Math.max(1, Math.round(cfg.height / sf)),
    transparent: cfg.alpha, backgroundColor: cfg.alpha ? "#00000000" : "#000000",
    webPreferences: { offscreen: true, preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false, backgroundThrottling: false }
  });
  ndi.win = win;
  win.webContents.setFrameRate(Math.ceil(cfg.fps));
  let fixed = 0;
  win.webContents.on("paint", (e, dirty, image) => {
    const sz = image.getSize();
    if (!sz.width || !sz.height) return;
    if ((sz.width !== cfg.width || sz.height !== cfg.height) && fixed < 3 && !win.isDestroyed()) {
      fixed++;
      const [cw, ch] = win.getContentSize();
      win.setContentSize(Math.max(1, Math.round(cw * cfg.width / sz.width)), Math.max(1, Math.round(ch * cfg.height / sz.height)));
      return;
    }
    let img = image;
    if (sz.width !== cfg.width || sz.height !== cfg.height) img = image.resize({ width: cfg.width, height: cfg.height, quality: "good" });
    const buf = img.toBitmap(); // BGRA
    // альфа-канал: из окна цвет приходит домноженным на прозрачность, NDI ждёт обычный — иначе края темнеют
    if (cfg.alpha) for (let k = 0; k < buf.length; k += 4) { const a = buf[k + 3]; if (a && a < 255) { const q = 255 / a; buf[k] = Math.min(255, buf[k] * q); buf[k + 1] = Math.min(255, buf[k + 1] * q); buf[k + 2] = Math.min(255, buf[k + 2] * q); } }
    ndi.frame = { w: cfg.width, h: cfg.height, buf };
  });
  win.loadFile(INDEX, { query: { output: "1", ndi: "1", alpha: cfg.alpha ? "1" : "0" } });
  const [N, D] = fpsRatio(cfg.fps);
  const fourCC = cfg.alpha ? M.FOURCC_BGRA : M.FOURCC_BGRX;
  // кадры — с постоянной частотой: приёмники любят ровный поток, даже если картинка стоит
  ndi.timer = setInterval(() => {
    const f = ndi.frame, s = ndi.sender;
    if (!f || !s || ndi.busy) return;
    ndi.busy = true;
    s.video({ xres: f.w, yres: f.h, frameRateN: N, frameRateD: D, fourCC, pictureAspectRatio: f.w / f.h,
      frameFormatType: M.FORMAT_TYPE_PROGRESSIVE, lineStrideBytes: f.w * 4, data: f.buf })
      .then(() => { ndi.frames++; ndi.busy = false; }, (e) => { ndi.sendErr = String(e && e.message || e); ndi.busy = false; });
  }, 1000 / cfg.fps);
}
function ndiStatus() {
  let conn = 0, name = ndi.cfg ? ndi.cfg.name : "";
  try { if (ndi.sender && ndi.sender.connections) conn = ndi.sender.connections(); } catch (e) { /* нет */ }
  try { if (ndi.sender && ndi.sender.sourcename) name = ndi.sender.sourcename(); } catch (e) { /* нет */ }
  const available = !!loadNdiMod();
  return { available, on: !!ndi.sender, frames: ndi.frames, conn, name, err: ndi.sendErr || (available ? "" : ndi.loadErr),
    version: available && ndi.M.version ? (() => { try { return ndi.M.version(); } catch (e) { return ""; } })() : "" };
}
// проверка «как vMix»: найти свой источник в сети и принять из него кадр (самотест сборки)
async function ndiLoopback(timeoutMs) {
  const M = loadNdiMod(), want = ndiStatus().name;
  if (!M || !ndi.sender) return { ok: false, why: "NDI не запущен" };
  let finder = null, recv = null;
  try {
    finder = await M.find({ showLocalSources: true });
    const t0 = Date.now();
    let src = null;
    while (!src && Date.now() - t0 < timeoutMs) {
      try { await finder.wait(1000); } catch (e) { /* нет */ }
      src = (finder.sources() || []).find((x) => x.name === want);
    }
    const seen = (finder.sources() || []).map((x) => x.name);
    if (!src) return { ok: false, why: "источник не найден", want, seen };
    recv = await M.receive({ source: src, colorFormat: M.COLOR_FORMAT_BGRX_BGRA, bandwidth: 100, name: "ProStage selftest" });
    let frame = null;
    for (let k = 0; k < 8 && !frame; k++) { try { frame = await recv.video(1500); } catch (e) { /* ждём */ } }
    if (!frame) return { ok: false, why: "кадр не пришёл", want };
    let lit = 0; const d = frame.data;
    for (let k = 0; k < d.length; k += 4 * 97) if (d[k] + d[k + 1] + d[k + 2] > 60) lit++;
    return { ok: lit > 0, want, size: frame.xres + "x" + frame.yres, litSamples: lit };
  } catch (e) { return { ok: false, why: String(e && e.message || e) }; }
  finally { try { if (finder && finder.destroy) await finder.destroy(); } catch (e) { /* нет */ } }
}
ipcMain.handle("ps-ndi", async (e, c) => {
  if (!c) { await ndiStop(); return ndiStatus(); }
  const ev = (v, d) => Math.max(16, Math.min(7680, Math.round((Number(v) || d) / 2) * 2));
  const cfg = {
    name: String(c.name || "ProStage Timer").trim().slice(0, 60) || "ProStage Timer",
    width: ev(c.width, 1920), height: ev(c.height, 1080),
    fps: [24, 25, 29.97, 30, 50, 59.94, 60].includes(Number(c.fps)) ? Number(c.fps) : 30,
    alpha: !!c.alpha
  };
  if (ndi.sender && JSON.stringify(ndi.cfg) === JSON.stringify(cfg)) return ndiStatus();
  await ndiStop();
  try { await ndiStart(cfg); }
  catch (err) { await ndiStop(); throw err; }
  return ndiStatus();
});
ipcMain.handle("ps-ndi-stats", () => ndiStatus());

ipcMain.handle("ps-displays", () => displaysForPage());
ipcMain.handle("ps-displays-info", () => displaysInfo());
ipcMain.handle("ps-output-open", (e, id) => openOutput(id));
ipcMain.on("ps-output-close", () => closeOutput());

// ---- ОБНОВЛЕНИЕ (как в «Генераторе масок»). Windows с установкой — тихо ставит новый установщик поверх и
// перезапускается; без установки — новая версия рядом со старой и запускается; Mac — ZIP: замена программы на месте.
const updateKind = () => MAC ? "mac" : process.env.PORTABLE_EXECUTABLE_DIR ? "portable" : "setup";
ipcMain.handle("ps-update-kind", () => updateKind());
function dlNode(url, tmp, onProg, hops) {
  const https = require("https"), fs = require("fs");
  return new Promise((res, rej) => {
    const rq = https.get(url, { headers: { "User-Agent": "ProStage-Timer/" + app.getVersion(), Accept: "application/octet-stream" }, timeout: 30000 }, (r) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
        r.resume();
        if ((hops || 0) > 6) return rej(new Error("слишком много переадресаций"));
        return dlNode(new URL(r.headers.location, url).toString(), tmp, onProg, (hops || 0) + 1).then(res, rej);
      }
      if (r.statusCode !== 200) { r.resume(); return rej(new Error("ответ сервера " + r.statusCode)); }
      const total = +r.headers["content-length"] || 0, w = fs.createWriteStream(tmp);
      let got = 0, last = 0;
      r.on("data", (d) => { got += d.length; const now = Date.now(); if (onProg && now - last > 200) { last = now; onProg(total ? got / total : -1); } });
      r.on("error", rej); w.on("error", rej);
      w.on("finish", () => (total && got !== total ? rej(new Error("файл скачался не целиком")) : res(got)));
      r.pipe(w);
    });
    rq.on("timeout", () => rq.destroy(new Error("нет ответа от сервера")));
    rq.on("error", rej);
  });
}
async function dlElectron(url, tmp, onProg) {
  const fs = require("fs");
  const r = await net.fetch(url, { redirect: "follow", credentials: "omit", headers: { "User-Agent": "ProStage-Timer/" + app.getVersion() } });
  if (!r.ok) throw new Error("ответ сервера " + r.status);
  const total = +r.headers.get("content-length") || 0, w = fs.createWriteStream(tmp), rd = r.body.getReader();
  let got = 0, last = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    if (!w.write(Buffer.from(value))) await new Promise((res) => w.once("drain", res));
    got += value.length;
    const now = Date.now();
    if (onProg && now - last > 200) { last = now; onProg(total ? got / total : -1); }
  }
  await new Promise((res, rej) => w.end((e) => (e ? rej(e) : res())));
  if (total && got !== total) throw new Error("файл скачался не целиком");
}
async function download(url, dest, onProg) {
  const fs = require("fs"), tmp = dest + ".part";
  try { await dlNode(url, tmp, onProg); }
  catch (e1) {
    try { await dlElectron(url, tmp, onProg); }
    catch (e2) { try { fs.unlinkSync(tmp); } catch (x) { /* нет файла */ } throw new Error("не скачалось: " + (e1.message || e1) + "; вторая попытка: " + (e2.message || e2)); }
  }
  fs.renameSync(tmp, dest);
  if (onProg) onProg(1);
  return dest;
}
function sha256File(f) {
  return new Promise((res, rej) => { const h = require("crypto").createHash("sha256"), s = require("fs").createReadStream(f); s.on("data", (d) => h.update(d)); s.on("end", () => res(h.digest("hex"))); s.on("error", rej); });
}
async function checkSha(f, want) {
  if (!/^[0-9a-f]{64}$/i.test(want || "")) return;
  const got = await sha256File(f);
  if (got.toLowerCase() !== want.toLowerCase()) { try { require("fs").unlinkSync(f); } catch (x) { /* уже нет */ } throw new Error("файл повреждён при скачивании (не сошлась контрольная сумма) — попробуйте ещё раз"); }
}
async function macInstallZip(zip) {
  const fs = require("fs"), os = require("os"), { execFile, spawn } = require("child_process");
  const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, (err, so, se) => (err ? rej(new Error(String(se || err.message).trim())) : res(so))));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps-upd-"));
  await run("/usr/bin/ditto", ["-x", "-k", zip, dir]);
  const neu = fs.readdirSync(dir).filter((n) => n.endsWith(".app")).map((n) => path.join(dir, n))[0];
  if (!neu) throw new Error("в архиве нет программы");
  const cur = path.resolve(app.getPath("exe"), "..", "..", "..");
  let canWrite = /\.app$/.test(cur) && !cur.startsWith("/Volumes/");
  try { fs.accessSync(path.dirname(cur), fs.constants.W_OK); fs.accessSync(cur, fs.constants.W_OK); } catch (x) { canWrite = false; }
  if (!canWrite) { shell.showItemInFolder(neu); return "mac-manual"; }
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  const sh = path.join(dir, "install.sh");
  fs.writeFileSync(sh, [
    "#!/bin/sh",
    "while kill -0 " + process.pid + " 2>/dev/null; do sleep 0.3; done",
    "rm -rf " + q(cur + ".old"),
    "mv " + q(cur) + " " + q(cur + ".old") + " && /usr/bin/ditto " + q(neu) + " " + q(cur) + " && rm -rf " + q(cur + ".old") + " || { rm -rf " + q(cur) + "; mv " + q(cur + ".old") + " " + q(cur) + "; }",
    "/usr/bin/xattr -dr com.apple.quarantine " + q(cur) + " 2>/dev/null",
    "/usr/bin/open " + q(cur),
    "rm -rf " + q(dir)
  ].join("\n") + "\n", { mode: 0o755 });
  spawn("/bin/sh", [sh], { detached: true, stdio: "ignore" }).unref();
  setTimeout(() => app.quit(), 400);
  return "mac";
}
ipcMain.handle("ps-update", async (e, u) => {
  const { spawn } = require("child_process"), os = require("os");
  const name = String(u && u.name || "").replace(/[\\/:*?"<>|]/g, "_"), url = String(u && u.url || "");
  if (!url.startsWith("https://github.com/" + REPO + "/releases/download/") || !name) throw new Error("неверная ссылка обновления");
  const prog = (p) => { try { e.sender.send("ps-update-progress", p); } catch (x) { /* окно закрыто */ } };
  const kind = updateKind();
  if (kind === "mac") {
    if (/\.zip$/i.test(name)) {
      const f = await download(url, path.join(os.tmpdir(), name), prog);
      await checkSha(f, u.sha256);
      return macInstallZip(f);
    }
    const f = await download(url, path.join(app.getPath("downloads"), name), prog);
    await checkSha(f, u.sha256);
    await shell.openPath(f);
    return "mac-dmg";
  }
  if (kind === "portable") {
    const f = await download(url, path.join(process.env.PORTABLE_EXECUTABLE_DIR, name), prog);
    await checkSha(f, u.sha256);
    spawn(f, [], { detached: true, stdio: "ignore" }).unref();
    setTimeout(() => app.quit(), 500);
    return "portable";
  }
  const f = await download(url, path.join(os.tmpdir(), name), prog);
  await checkSha(f, u.sha256);
  spawn(f, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore" }).unref();
  setTimeout(() => app.quit(), 500);
  return "setup";
});

app.on("second-instance", () => { if (main) { if (main.isMinimized()) main.restore(); main.focus(); } });

app.whenReady().then(() => {
  if (!FIRST) return;
  Menu.setApplicationMenu(MAC ? Menu.buildFromTemplate([
    { label: APP_TITLE, submenu: [{ role: "about", label: "О программе" }, { type: "separator" }, { role: "hide", label: "Скрыть" }, { role: "hideOthers", label: "Скрыть остальные" }, { role: "unhide", label: "Показать все" }, { type: "separator" }, { role: "quit", label: "Завершить " + APP_TITLE }] },
    { label: "Правка", submenu: [{ role: "undo", label: "Отменить" }, { role: "redo", label: "Повторить" }, { type: "separator" }, { role: "cut", label: "Вырезать" }, { role: "copy", label: "Копировать" }, { role: "paste", label: "Вставить" }, { role: "selectAll", label: "Выбрать всё" }] },
    { label: "Окно", submenu: [{ role: "minimize", label: "Свернуть" }, { role: "zoom", label: "Изменить масштаб" }, { role: "togglefullscreen", label: "Во весь экран" }] }
  ]) : null);
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(true));
  session.defaultSession.setPermissionCheckHandler(() => true);
  session.defaultSession.on("will-download", (e, item) => { item.setSaveDialogOptions({ title: "Сохранить" }); });
  // подключили / отключили дисплей — сообщение в пульте, как в VLP
  const notify = (kind, d) => { if (main && !main.isDestroyed()) main.webContents.send("ps-display-event", { kind, label: d ? (d.label || d.bounds.width + "×" + d.bounds.height) : "" }); };
  screen.on("display-removed", (e, d) => { hideLost(); notify("removed", d); setTimeout(sendDisplays, 300); });
  screen.on("display-added", (e, d) => { notify("added", d); setTimeout(sendDisplays, 300); });
  screen.on("display-metrics-changed", () => setTimeout(sendDisplays, 300));
  createMain();
});
app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => { try { globalShortcut.unregisterAll(); } catch (e) { /* нет */ } });
