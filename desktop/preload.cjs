// Exposes the few native features the page needs, nothing else.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("agentDeck", {
  pickFolder: (defaultPath) => ipcRenderer.invoke("pick-folder", defaultPath),
  openLocal: () => ipcRenderer.invoke("open-local"),
  focusApp: () => ipcRenderer.invoke("focus-app"),
});
