const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("desktop", {
  app: true,
  update: () => ipcRenderer.invoke("update"),
  reloadPage: () => ipcRenderer.invoke("reloadPage"),
  readLib: p => ipcRenderer.invoke("lib", String(p)),
  saveProject: o => ipcRenderer.invoke("saveProject", o),
  openProject: () => ipcRenderer.invoke("openProject"),
  readFile: p => ipcRenderer.invoke("readFile", String(p)),
  saveAs: o => ipcRenderer.invoke("saveAs", o),
  pickDir: o => ipcRenderer.invoke("pickDir", o || {}),
  writeIn: o => ipcRenderer.invoke("writeIn", o),
  showItem: p => ipcRenderer.invoke("showItem", String(p)),
  startFile: () => ipcRenderer.invoke("startFile"),
  vst: o => ipcRenderer.invoke("vst", o),
  vstAudio: o => ipcRenderer.send("vsta", o),
  onVstAudio: fn => ipcRenderer.on("vsta", (_e, o) => fn(o)),
  vstPort: o => ipcRenderer.send("vstport", o),
  onOpenPath: fn => ipcRenderer.on("openPath", (_e, p) => fn(p))
});
// a plug-in's audio port (see vstport in main.js): passed on to the page, which hands it to its audio thread
ipcRenderer.on("vstport", (e, k) => { window.postMessage({ gdVstPort: String(k) }, "*", e.ports); });
