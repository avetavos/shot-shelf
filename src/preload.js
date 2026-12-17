const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shelf', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (config) => ipcRenderer.invoke('config:save', config),
  list: (folder) => ipcRenderer.invoke('shots:list', folder),
  remove: (shot) => ipcRenderer.invoke('shots:delete', shot),
  edit: (id) => ipcRenderer.invoke('shot:edit', id),
  saveEdit: (mode) => ipcRenderer.invoke('shot:save-edit', mode),
  cancelEdit: () => ipcRenderer.invoke('shot:cancel-edit'),
  copyLink: (url) => ipcRenderer.invoke('link:copy', url),
  openLink: (url) => ipcRenderer.invoke('link:open', url),
});
