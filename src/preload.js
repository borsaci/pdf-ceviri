const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pdfCeviri", {
  selectPdf: () => ipcRenderer.invoke("select-pdf"),
  savePdf: (sourcePath) => ipcRenderer.invoke("save-pdf", sourcePath),
  processPdf: (options) => ipcRenderer.invoke("process-pdf", options),
  onProgress: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("progress", listener);
    return () => ipcRenderer.removeListener("progress", listener);
  }
});
