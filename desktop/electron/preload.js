// Мост между программой (web/index.html) и системой.
// window.getScreenDetails — как Window Management API в Chrome, но без запроса разрешения и с живым списком дисплеев.
// window.PS_NATIVE — окно видеовыхода на дисплей и обновление программы.
"use strict";
const { ipcRenderer } = require("electron");

const details = { screens: [], currentScreen: null, _h: [] };
details.addEventListener = (type, fn) => { if (type === "screenschange" && typeof fn === "function") details._h.push(fn); };
details.removeEventListener = (type, fn) => { details._h = details._h.filter((f) => f !== fn); };
function setList(list) {
  details.screens.length = 0;
  for (const s of list || []) details.screens.push(s);
  details.currentScreen = details.screens.find((s) => s.isPrimary) || details.screens[0] || null;
}
const ready = ipcRenderer.invoke("ps-displays").then(setList);
ipcRenderer.on("ps-displays", (e, list) => {
  setList(list);
  const ev = { type: "screenschange", target: details };
  for (const fn of details._h.slice()) try { fn(ev); } catch (x) { console.error(x); }
});
window.getScreenDetails = async () => { await ready; return details; };

window.PS_NATIVE = {
  platform: process.platform === "darwin" ? "mac" : "windows",
  // видеовыход — как в VLP
  displays: () => ipcRenderer.invoke("ps-displays-info"),
  openOutput: (id) => ipcRenderer.invoke("ps-output-open", String(id)),
  closeOutput: () => ipcRenderer.send("ps-output-close"),
  onOutputState: (fn) => { ipcRenderer.removeAllListeners("ps-output-state"); ipcRenderer.on("ps-output-state", (e, st) => fn(st || { open: false })); },
  onDisplayEvent: (fn) => { ipcRenderer.removeAllListeners("ps-display-event"); ipcRenderer.on("ps-display-event", (e, ev) => fn(ev || {})); },
  // NDI
  ndi: (cfg) => ipcRenderer.invoke("ps-ndi", cfg ? { name: String(cfg.name || ""), width: cfg.width | 0, height: cfg.height | 0, fps: Number(cfg.fps) || 30, alpha: !!cfg.alpha } : null),
  ndiStats: () => ipcRenderer.invoke("ps-ndi-stats"),
  // обновление
  updateKind: () => ipcRenderer.invoke("ps-update-kind"),
  update: (u) => ipcRenderer.invoke("ps-update", { url: String(u.url), name: String(u.name), sha256: String(u.sha256 || "") }),
  onUpdateProgress: (fn) => { ipcRenderer.removeAllListeners("ps-update-progress"); ipcRenderer.on("ps-update-progress", (e, p) => fn(p)); }
};
if (navigator.permissions && navigator.permissions.query) {
  const q = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = (d) => d && (d.name === "window-management" || d.name === "window-placement") ? Promise.resolve({ state: "granted", onchange: null }) : q(d);
}
