const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("readPulse", (fn) =>
  ipcRenderer.on("unidive:pulse", (_, event) => fn(event)),
);
contextBridge.exposeInMainWorld("readChime", (fn) =>
  ipcRenderer.on("unidive:chime", (_, kind) => fn(kind)),
);
