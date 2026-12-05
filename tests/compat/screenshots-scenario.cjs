'use strict';
// Screenshot scenario (Electron main process, tests/harness/app-harness.cjs). Input: SCREENSHOT_INPUT (JSON written by
// tests/compat/screenshots.mjs): { outDir, views: [{ name, path, width, height, waitFor?, scrollY?, settleMs? }] }.
// Each view: resize the invisible window, load the route, wait for the page (selector, fonts, running animations),
// capture the page as PNG. Returns metadata per view.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function screenshots(ctx) {
  const input = JSON.parse(fs.readFileSync(process.env.SCREENSHOT_INPUT, 'utf8'));
  fs.mkdirSync(input.outDir, { recursive: true });
  const win = ctx.window;
  const results = [];
  await ctx.waitFor(`!!(window.electronAPI && document.body && document.body.innerText.length > 100)`, { timeout: 90000 });
  for (const view of input.views) {
    const started = Date.now();
    try {
      win.setMinimumSize(Math.min(1024, view.width), Math.min(700, view.height));
      win.setContentSize(view.width, view.height);
      await ctx.sleep(200);
      await ctx.navigate(view.path);
      await ctx.waitFor(`document.readyState === 'complete' && document.body.innerText.length > 50`, { timeout: 60000 });
      if (view.waitFor) await ctx.waitFor(`!!document.querySelector(${JSON.stringify(view.waitFor)})`, { timeout: 30000 });
      await ctx.evaluate(`document.fonts ? document.fonts.ready.then(() => true) : true`);
      if (view.scrollY) await ctx.evaluate(`(document.scrollingElement || document.documentElement).scrollTo(0, ${Number(view.scrollY)}); true`);
      // Let enter animations end (no persistent animation may run, see AGENTS.md); give up after 6 s.
      const end = Date.now() + 6000;
      while (Date.now() < end) {
        const running = await ctx.evaluate(`document.getAnimations ? document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity).length : 0`);
        if (!running) break;
        await ctx.sleep(150);
      }
      await ctx.sleep(Number(view.settleMs ?? input.settleMs ?? 1200));
      const info = await ctx.evaluate(`({ url: location.pathname, title: document.title, viewport: [innerWidth, innerHeight], scrollHeight: document.documentElement.scrollHeight, infiniteAnimations: document.getAnimations ? document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName || a.constructor.name).slice(0, 5) : [] })`);
      const file = path.join(input.outDir, `${view.name}.png`);
      const size = await ctx.capture(file);
      results.push({ name: view.name, path: view.path, file: path.basename(file), size, sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), page: info, ms: Date.now() - started });
    } catch (error) {
      results.push({ name: view.name, path: view.path, error: String(error?.message || error), ms: Date.now() - started });
    }
  }
  return { views: results };
};
