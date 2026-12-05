'use strict';
// Test harness only (never shipped): makes every BrowserWindow an invisible offscreen window so screenshots and
// contract runs never open a window on the developer's desktop. Load this module first from a wrapper entry
// script, then require the app's electron/main.js. Rendering works without --ozone-platform=headless.
const Module = require('node:module');
const electron = require('electron');

class OffscreenWindow extends electron.BrowserWindow {
  constructor(options = {}) {
    const size = process.env.HARNESS_WINDOW_SIZE?.match(/^(\d+)x(\d+)$/);
    super({
      ...options,
      ...(size ? { width: Number(size[1]), height: Number(size[2]) } : {}),
      show: false,
      webPreferences: { ...(options.webPreferences || {}), offscreen: true },
    });
  }
  show() {}
  showInactive() {}
  focus() {}
}

const proxy = new Proxy(electron, {
  get(target, key) { return key === 'BrowserWindow' ? OffscreenWindow : Reflect.get(target, key); },
});
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'electron' ? proxy : load.call(this, request, ...rest);
};
module.exports = { OffscreenWindow };
