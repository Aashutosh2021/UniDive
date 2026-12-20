const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pilot", {
  transcript: (fn) => ipcRenderer.on("unidive:transcript", (_, text) => fn(text)),
  send: (op, data) => ipcRenderer.invoke("unidive:action", op, data),
  watch: (fn) => ipcRenderer.on("unidive:event", (_, data) => fn(data)),
});
