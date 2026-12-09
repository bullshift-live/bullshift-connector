const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('connectorSetup', {
  connectGmail: () => ipcRenderer.invoke('setup:gmail-connect'),
  cancelGmail: () => ipcRenderer.invoke('setup:gmail-cancel'),
  disconnectGmail: () => ipcRenderer.invoke('setup:gmail-disconnect'),
  state: () => ipcRenderer.invoke('setup:state'),
  pair: () => ipcRenderer.invoke('setup:pair'),
  cancelPair: () => ipcRenderer.invoke('setup:cancel-pair'),
  pin: (certificate, fingerprint) => ipcRenderer.invoke('setup:pin', certificate, fingerprint),
  publishLocal: () => ipcRenderer.invoke('setup:local-publish'),
  readLocal: () => ipcRenderer.invoke('setup:local-read'),
  confirmLocal: () => ipcRenderer.invoke('setup:local-pin'),
  cancelLocal: () => ipcRenderer.invoke('setup:local-cancel'),
  retry: () => ipcRenderer.invoke('setup:retry'),
  copy: (item) => ipcRenderer.invoke('setup:copy', item),
  onState(listener) {
    ipcRenderer.on('setup:state-changed', (_event, state) => listener(state));
  },
});
