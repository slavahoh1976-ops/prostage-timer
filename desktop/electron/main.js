// ProStage Timer — настольная версия (Windows / Mac), оболочка Electron.
// Внутри — та же программа, что в браузере (web/index.html). Оболочка добавляет:
//   • живой список дисплеев (подключили / отключили — список обновился);
//   • окно видеовыхода без рамки ровно по выбранному дисплею, поверх всего, без щелчка пользователя;
//   • автообновление с GitHub (Windows с установкой и без, Mac из ZIP), файл сверяется по SHA-256.
"use strict";
const { app, BrowserWindow, Menu, screen, session, shell, ipcMain, net } = require("electron");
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
let outDisp = null;   // id дисплея, на котором стоит выход (null — обычное окно)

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
function sendDisplays() {
  if (main && !main.isDestroyed()) main.webContents.send("ps-displays", displaysForPage());
}
function sendOutState() {
  if (main && !main.isDestroyed()) main.webContents.send("ps-output-state", !!(out && !out.isDestroyed()));
}
function displayAt(b) {
  return screen.getAllDisplays().find((d) => d.bounds.x === b.x && d.bounds.y === b.y && d.bounds.width === b.width && d.bounds.height === b.height) || null;
}

// Выход на дисплей: окно без рамки ровно по границам дисплея, поверх панели задач и меню Mac,
// не в панели задач и не в Alt+Tab, фокус у пульта не забирает.
function placeOnDisplay(win, b) {
  const d = displayAt(b) || screen.getDisplayMatching(b);
  win.setAlwaysOnTop(true, "screen-saver");
  if (MAC) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setBounds(d.bounds, false);
  outDisp = d.id;
  win.showInactive();
  setTimeout(() => { if (!win.isDestroyed()) win.setBounds(d.bounds, false); }, 150);
}

function createOutput(b) {
  const onDisplay = !!b;
  const opts = onDisplay
    ? { x: b.x, y: b.y, width: b.width, height: b.height, show: false, frame: false, resizable: false, movable: false,
        minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, hasShadow: false,
        enableLargerThanScreen: true, alwaysOnTop: true }
    : { width: 1280, height: 720, show: false, frame: true, autoHideMenuBar: true, icon: ICON };
  const win = new BrowserWindow(Object.assign(opts, {
    backgroundColor: "#000000", title: "Видеовыход — " + APP_TITLE,
    webPreferences: { preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false, backgroundThrottling: false }
  }));
  win.setMenuBarVisibility(false);
  win.on("page-title-updated", (e) => e.preventDefault());
  win.on("closed", () => { if (out === win) { out = null; outDisp = null; } sendOutState(); });
  win.loadFile(INDEX, { query: { output: "1" } });
  win.once("ready-to-show", () => {
    if (onDisplay) placeOnDisplay(win, b);
    else { win.show(); win.focus(); }
  });
  return win;
}

// открыть выход: b — границы дисплея или null (обычное окно). Если открыт — переставить.
function openOutput(b) {
  if (out && !out.isDestroyed()) {
    const wasOnDisplay = outDisp !== null;
    if (!!b !== wasOnDisplay) { out.destroy(); out = null; }
    else if (b) { placeOnDisplay(out, b); return; }
    else { out.show(); out.focus(); return; }
  }
  out = createOutput(b);
  sendOutState();
}
function closeOutput() {
  if (out && !out.isDestroyed()) out.close();
}
// дисплей отключили — убрать выход, чтобы система не «уронила» его на экран с пультом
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

// Самопроверка для автосборки: PS_SELFTEST=<папка> — программа грузится, запускает отсчёт,
// открывает выход на дисплей 1 и проверяет, что он встал ровно по дисплею и показывает то же время.
function selftest(dir) {
  const fs = require("fs");
  const rep = { ok: false };
  const done = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "selftest.json"), JSON.stringify(rep, null, 1)); } catch (e) { /* нет папки */ } app.exit(rep.ok ? 0 : 1); };
  setTimeout(() => { rep.timeout = true; done(); }, 90000);
  main.webContents.once("did-finish-load", async () => {
    const js = (w, code) => w.webContents.executeJavaScript(code, true);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      await wait(1500);
      rep.version = await js(main, "PS_VERSION");
      rep.native = await js(main, "NATIVE");
      rep.background = await js(main, "getComputedStyle(document.body).backgroundColor");
      rep.fonts = await js(main, "[...document.fonts].filter(f => f.status === 'loaded').map(f => f.family).join(', ')");
      rep.displays = displaysForPage().map((d) => d.label + " " + d.width + "x" + d.height);
      rep.monitorOptions = await js(main, "document.getElementById('cfg-monitor-select').options.length");
      await js(main, "setQuickMinutes(5); toggleTimer(); true");
      await wait(2500);
      rep.preview = await js(main, "miniStage.digits.textContent");
      // выход на первый дисплей
      await js(main, "(() => { const s = document.getElementById('cfg-monitor-select'); s.selectedIndex = s.options.length > 1 ? 1 : 0; s.dispatchEvent(new Event('change')); openExternalOutput(); return true; })()");
      await wait(4000);
      const d0 = screen.getAllDisplays()[0];
      rep.output = out && !out.isDestroyed() ? { visible: out.isVisible(), bounds: out.getBounds(), display: d0.bounds, onTop: out.isAlwaysOnTop() } : null;
      const near = (a, b) => ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= 2);
      rep.outputOnDisplay = !!(rep.output && rep.output.visible && near(rep.output.bounds, d0.bounds));
      rep.outputDigits = out ? await js(out, "fullStage.digits.textContent") : "";
      rep.outputShowsPanel = out ? await js(out, "getComputedStyle(document.getElementById('app-shell')).display !== 'none'") : null;
      rep.closeBtnShown = await js(main, "!document.getElementById('btn-close-output').hidden");
      rep.updateKind = updateKind();
      if (process.platform === "win32") {
        await js(main, "state.ndi.enabled = true; state.ndi.width = 1280; state.ndi.height = 720; broadcastState(); ndiPush(); true");
        await wait(5000);
        rep.ndi = ndiStatus();
        await js(main, "state.ndi.enabled = false; broadcastState(); ndiPush(); true");
      }
      // отсчёт идёт, выход стоит ровно по дисплею, показывает время (а не пульт)
      rep.ok = rep.native === true && /^\d\d:\d\d$/.test(rep.preview) && rep.outputOnDisplay && rep.outputShowsPanel === false && /^\d\d:\d\d$/.test(rep.outputDigits)
        && (process.platform !== "win32" || !!(rep.ndi && rep.ndi.frames > 0));
      closeOutput();
    } catch (e) { rep.error = String(e && e.stack || e); }
    done();
  });
}

// ---- NDI (Windows): окно выхода рисуется в память (offscreen) в разрешении потока, кадры BGRA уходят в NDI.
// Модуль — grandiose (NDI SDK 6), лежит в native/ndi; нет модуля — NDI недоступен, программа работает дальше.
const ndi = { M: null, loadErr: "", sender: null, win: null, cfg: null, last: null, busy: false, frames: 0, timer: null, sendErr: "" };
function loadNdiMod() {
  if (ndi.M || ndi.loadErr) return ndi.M;
  if (process.platform !== "win32") { ndi.loadErr = "NDI пока есть только в версии для Windows"; return null; }
  try { ndi.M = require(path.join(__dirname, "native", "ndi", "index.js")); }
  catch (e) { ndi.loadErr = "модуль NDI не загрузился: " + (e && e.message || e); }
  return ndi.M;
}
async function ndiStop() {
  clearInterval(ndi.timer); ndi.timer = null;
  if (ndi.win && !ndi.win.isDestroyed()) ndi.win.destroy();
  ndi.win = null; ndi.last = null; ndi.cfg = null; ndi.busy = false;
  const s = ndi.sender; ndi.sender = null;
  if (s && s.destroy) { try { await s.destroy(); } catch (e) { /* уже закрыт */ } }
}
async function ndiStart(cfg) {
  const M = loadNdiMod();
  if (!M) throw new Error(ndi.loadErr);
  ndi.frames = 0; ndi.sendErr = "";
  ndi.sender = await M.send({ name: cfg.name, clockVideo: false, clockAudio: false });
  ndi.cfg = cfg;
  const win = new BrowserWindow({
    show: false, width: cfg.width, height: cfg.height, useContentSize: true, frame: false,
    transparent: cfg.alpha, backgroundColor: cfg.alpha ? "#00000000" : "#000000",
    enableLargerThanScreen: true, skipTaskbar: true,
    webPreferences: { offscreen: true, preload: PRELOAD, contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false, backgroundThrottling: false }
  });
  ndi.win = win;
  win.webContents.on("paint", (e, dirty, img) => { ndi.last = img; });
  win.webContents.once("did-finish-load", () => { try { win.webContents.setFrameRate(cfg.fps); } catch (e) { /* нет */ } });
  win.loadFile(INDEX, { query: { output: "1", ndi: "1", alpha: cfg.alpha ? "1" : "0" } });
  const fourCC = cfg.alpha ? M.FOURCC_BGRA : M.FOURCC_BGRX;
  ndi.timer = setInterval(() => {
    const s = ndi.sender; let img = ndi.last;
    if (!img || !s || ndi.busy) return;
    let sz = img.getSize();
    if (sz.width !== cfg.width || sz.height !== cfg.height) { img = img.resize({ width: cfg.width, height: cfg.height, quality: "good" }); sz = img.getSize(); }
    const buf = img.toBitmap(); // BGRA
    ndi.busy = true;
    s.video({ xres: sz.width, yres: sz.height, frameRateN: cfg.fps * 1000, frameRateD: 1000, fourCC, pictureAspectRatio: sz.width / sz.height,
      frameFormatType: M.FORMAT_TYPE_PROGRESSIVE, lineStrideBytes: sz.width * 4, data: buf })
      .then(() => { ndi.frames++; ndi.busy = false; }, (e) => { ndi.sendErr = String(e && e.message || e); ndi.busy = false; });
  }, Math.round(1000 / cfg.fps));
}
function ndiStatus() {
  let conn = -1;
  try { if (ndi.sender && ndi.sender.connections) conn = ndi.sender.connections(); } catch (e) { /* нет */ }
  const available = !!loadNdiMod();
  return { available, on: !!ndi.sender, frames: ndi.frames, conn, err: ndi.sendErr || (available ? "" : ndi.loadErr) };
}
ipcMain.handle("ps-ndi", async (e, c) => {
  if (!c) { await ndiStop(); return ndiStatus(); }
  const cfg = {
    name: String(c.name || "ProStage Timer").trim().slice(0, 60) || "ProStage Timer",
    width: Math.max(320, Math.min(3840, c.width | 0 || 1920)) & ~1,
    height: Math.max(240, Math.min(2160, c.height | 0 || 1080)) & ~1,
    fps: Math.max(5, Math.min(60, c.fps | 0 || 30)),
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
ipcMain.on("ps-output-open", (e, b) => openOutput(b && b.width ? { x: b.x | 0, y: b.y | 0, width: b.width | 0, height: b.height | 0 } : null));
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
  screen.on("display-removed", () => { hideLost(); setTimeout(sendDisplays, 300); });
  for (const ev of ["display-added", "display-metrics-changed"]) screen.on(ev, () => setTimeout(sendDisplays, 300));
  createMain();
});
app.on("window-all-closed", () => app.quit());
