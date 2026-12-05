'use strict';
// Test harness only (HARNESS_RAW_IPC=1): an additional session preload that lets contract scenarios call the app's
// IPC channels directly from the app's own main frame (same sender checks as the app's preload), e.g. to replay a
// storage batch with the same session/sequence or to send invalid payloads the app's preload would never build.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__harnessIpc', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  sendSync: (channel, ...args) => ipcRenderer.sendSync(channel, ...args),
});
