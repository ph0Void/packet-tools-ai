"use strict";
const { contextBridge, ipcRenderer } = require("electron");

const UPDATE_CHANNEL = "packet-tools:update-state";

contextBridge.exposeInMainWorld("packetToolsUpdater", {
  getState: () => ipcRenderer.invoke("packet-tools:update:get-state"),
  check: () => ipcRenderer.invoke("packet-tools:update:check"),
  download: () => ipcRenderer.invoke("packet-tools:update:download"),
  openExternal: (url) => ipcRenderer.invoke("packet-tools:update:open-external", url),
  onState: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on(UPDATE_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(UPDATE_CHANNEL, wrapped);
  },
});
