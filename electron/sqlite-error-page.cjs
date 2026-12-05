'use strict';
// The page shown instead of the app when local data cannot be opened safely (a data: URL without scripts).
// It names the cause and the files involved, so nothing is guessed and nothing is overwritten.
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

const PATH_LABELS = { database: 'Datenbank', keyFile: 'Schlüsseldatei', legacy: 'Bisherige Datendatei', directory: 'Datenordner' };

function storageErrorHtml(error) {
  const message = String(error?.message || error || 'Unbekannter Fehler.');
  const paths = error?.paths && typeof error.paths === 'object' ? Object.entries(error.paths).filter(([, value]) => typeof value === 'string') : [];
  const rows = paths.map(([key, value]) => `<tr><th scope="row">${escapeHtml(PATH_LABELS[key] ?? key)}</th><td><code>${escapeHtml(value)}</code></td></tr>`).join('');
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Helferlein – Daten konnten nicht geöffnet werden</title>
<style>
  :root { color-scheme: light dark; --text: #1a1a1a; --muted: #5c5c5c; --surface: #ffffff; --page: #f4f4f2; --line: #e2e2de; --alert: #a3261b; }
  @media (prefers-color-scheme: dark) { :root { --text: #ededeb; --muted: #a8a8a4; --surface: #1f1f1e; --page: #141413; --line: #33332f; --alert: #f08a7e; } }
  body { margin: 0; background: var(--page); color: var(--text); font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
  main { max-width: 680px; margin: 48px auto; padding: 32px; background: var(--surface); border-radius: 12px; box-shadow: 0 1px 2px rgba(0,0,0,.06), 0 8px 24px rgba(0,0,0,.06); }
  h1 { font-size: 20px; margin: 0 0 12px; }
  p { margin: 0 0 12px; }
  .cause { color: var(--alert); font-weight: 600; }
  .muted { color: var(--muted); }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; }
  th, td { text-align: left; vertical-align: top; padding: 8px 0; border-top: 1px solid var(--line); }
  th { width: 34%; font-weight: 500; color: var(--muted); padding-right: 12px; }
  code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 13px; word-break: break-all; }
</style>
</head>
<body>
<main role="alert">
  <h1>Die Daten konnten nicht sicher geöffnet werden</h1>
  <p class="cause">${escapeHtml(message)}</p>
  ${error?.hint ? `<p>${escapeHtml(error.hint)}</p>` : ''}
  <p>Es wurde nichts überschrieben und nichts gelöscht.</p>
  ${rows ? `<table>${rows}</table>` : ''}
  ${error?.code ? `<p class="muted">Fehlercode: <code>${escapeHtml(error.code)}</code></p>` : ''}
  <p class="muted">Dieses Fenster schließen beendet Helferlein.</p>
</main>
</body>
</html>`;
}

function storageErrorPage(error) {
  return `data:text/html;charset=utf-8,${encodeURIComponent(storageErrorHtml(error))}`;
}

module.exports = { storageErrorHtml, storageErrorPage };
