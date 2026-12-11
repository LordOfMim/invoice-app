'use strict';
// Scenario for tests/compat/open-profile.mjs: the app opened an existing profile; report what the window shows and
// what the store API returns, without writing anything. Input: OPEN_PROFILE_INPUT { settleMs, shot, route? }.
const crypto = require('node:crypto');
const fs = require('node:fs');

module.exports = async function openProfile(ctx) {
  const input = JSON.parse(fs.readFileSync(process.env.OPEN_PROFILE_INPUT, 'utf8'));
  await ctx.waitFor(`document.readyState === 'complete' && !!document.body`, { timeout: 60000 }).catch(() => null);
  if (input.route) await ctx.navigate(input.route);
  await ctx.sleep(Number(input.settleMs ?? 4000));
  const page = await ctx.evaluate(`({ url: location.pathname, title: document.title, text: document.body ? document.body.innerText.replace(/\\s+\\n/g, '\\n').slice(0, 2000) : '' })`);
  const store = await ctx.evaluate(`(async () => {
    const api = window.electronAPI;
    if (!api) return { api: false };
    const describe = (value) => {
      if (typeof value !== 'string') return { type: value === null ? 'null' : typeof value };
      let parsed = null; try { parsed = JSON.parse(value); } catch {}
      return { type: 'string', length: value.length, value, keys: parsed && typeof parsed === 'object' ? Object.keys(parsed).slice(0, 12) : null,
        invoices: parsed && Array.isArray(parsed.invoices) ? parsed.invoices.length : null, schemaVersion: parsed ? parsed.schemaVersion ?? null : null };
    };
    let cached; try { cached = describe(api.store.getCached('invoice-app:v1')); } catch (error) { cached = { error: String(error.message || error) }; }
    let info = null; try { info = await api.getAppInfo(); } catch {}
    let logs = null; try { logs = (await api.getStartupLogs()).slice(-15); } catch {}
    return { api: true, cached, info, logs };
  })()`);
  if (store.cached && typeof store.cached.value === 'string') {
    store.cached.sha256 = crypto.createHash('sha256').update(store.cached.value).digest('hex');
    store.cached.head = store.cached.value.slice(0, 200);
    delete store.cached.value;
  }
  let shot = null;
  if (input.shot) shot = await ctx.capture(input.shot);
  return { page, store, shot };
};
