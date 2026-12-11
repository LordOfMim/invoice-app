'use strict';
// Navigation model, quick search and the start page's worklist (pure logic, no UI). Data: the synthetic data set
// (tests/fixtures/synthetic, reference date 2026-12-05), read only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { navGroups, locate, isAreaPage, navPages } = load('src/components/shell/nav.ts');
const { buildSearchIndex, searchPalette, firstEntry, normalizeSearch, scoreEntry, queryWords, amountSearchText } = load('src/components/shell/search.ts');
const { buildWorklist, draftReadiness, isQuoteDraft } = load('src/app/dashboard/worklist.ts');

const dataset = JSON.parse(fs.readFileSync(path.resolve('tests/fixtures/synthetic/dataset.json'), 'utf8'));
const TODAY = '2026-12-05';
const groups = navGroups('de');

// The 14 entries of the sidebar up to this change; each must still be reachable.
const OLD_ENTRIES = ['/dashboard', '/invoices', '/quotes', '/customers', '/mail', '/products', '/credit-notes', '/recurring', '/templates', '/fachunternehmer', '/export', '/settings', '/tags', '/backup'];

test('few task areas lead; administration stands at the foot', () => {
  const main = groups.filter((group) => group.placement === 'main').flatMap((group) => group.items.map((item) => item.label));
  const foot = groups.filter((group) => group.placement === 'foot').flatMap((group) => group.items.map((item) => item.label));
  assert.deepEqual(main, ['Start', 'Belege', 'Kunden', 'E-Mail']);
  assert.deepEqual(foot, ['Produkte und Leistungen', 'Export für die Steuer', 'Datensicherung', 'Einstellungen']);
  const sidebarEntries = groups.reduce((sum, group) => sum + group.items.length, 0);
  assert.ok(sidebarEntries <= 8, `sidebar has ${sidebarEntries} entries`);
});

test('every former sidebar target is a page of the navigation (entry or tab)', () => {
  const hrefs = new Set(navPages(groups).map((page) => page.href));
  for (const href of OLD_ENTRIES) assert.ok(hrefs.has(href), `${href} missing`);
  // Each page once.
  assert.equal(navPages(groups).length, new Set(navPages(groups).map((page) => page.href)).size);
});

test('a path marks its area and tab; detail pages keep their list', () => {
  const at = (pathname) => {
    const place = locate(groups, pathname);
    return [place.item?.key, place.tab?.key, isAreaPage(place, pathname)];
  };
  assert.deepEqual(at('/dashboard'), ['start', undefined, true]);
  assert.deepEqual(at('/invoices'), ['documents', 'invoices', true]);
  assert.deepEqual(at('/invoices/abc'), ['documents', 'invoices', false]);
  assert.deepEqual(at('/invoices/abc/reminder'), ['documents', 'invoices', false]);
  assert.deepEqual(at('/quotes'), ['documents', 'quotes', true]);
  assert.deepEqual(at('/quotes/q1'), ['documents', 'quotes', false]);
  assert.deepEqual(at('/credit-notes/c1'), ['documents', 'credit-notes', false]);
  assert.deepEqual(at('/recurring'), ['documents', 'recurring', true]);
  assert.deepEqual(at('/fachunternehmer/d1'), ['documents', 'fachunternehmer', false]);
  assert.deepEqual(at('/customers/c1'), ['customers', undefined, false]);
  assert.deepEqual(at('/mail/account'), ['mail', undefined, false]);
  assert.deepEqual(at('/products/p1'), ['products', undefined, false]);
  assert.deepEqual(at('/settings'), ['settings', 'settings', true]);
  assert.deepEqual(at('/templates/v1'), ['settings', 'templates', false]);
  assert.deepEqual(at('/tags'), ['settings', 'tags', true]);
  assert.deepEqual(at('/export'), ['export', undefined, true]);
  assert.deepEqual(at('/backup'), ['backup', undefined, true]);
  // Only whole path segments count.
  assert.deepEqual(at('/invoicesx'), [undefined, undefined, false]);
  assert.deepEqual(at('/styleguide'), [undefined, undefined, false]);
  assert.deepEqual(at('/'), [undefined, undefined, false]);
});

test('search ignores case, umlauts and ß', () => {
  assert.equal(normalizeSearch('  Müller   STRAẞE '), 'muller strasse');
  assert.equal(normalizeSearch('Größmann-Überall'), 'grossmann-uberall');
  assert.deepEqual(queryWords('Café  Mühlenhof'), ['cafe', 'muhlenhof']);
});

const index = buildSearchIndex(dataset, { language: 'de', locale: 'de-DE', today: TODAY });
const search = (query) => searchPalette(index, query, 'de');
const top = (query) => firstEntry(search(query));

test('a document number typed in full opens that document first', () => {
  assert.equal(top('2026-031').href, '/invoices/d3f22aa7-1bf3-4d10-aabb-7237c7314c09');
  assert.equal(top('AN-2026-015').href, '/quotes/614ebc65-9156-4da7-8101-969f7d075ac4');
  // A part of a number still finds it.
  assert.ok(search('031').find((group) => group.key === 'documents').entries.some((entry) => entry.href.endsWith('d3f22aa7-1bf3-4d10-aabb-7237c7314c09')));
});

test('customer names, projects and several words match; every word has to match', () => {
  // A name: the customer first (their page lists every document), then their documents.
  assert.equal(top('muhlenhof').href, '/customers/' + dataset.customers.find((customer) => customer.name.startsWith('Café Mühlenhof')).id);
  assert.ok(search('muhlenhof').find((group) => group.key === 'documents').entries.length > 1);
  const both = search('wisniewski 2026-031').find((group) => group.key === 'documents');
  assert.equal(both.entries[0].href, '/invoices/d3f22aa7-1bf3-4d10-aabb-7237c7314c09');
  assert.equal(search('wisniewski zzzz').length, 0);
  // A name start ranks above the same letters inside a word.
  const entry = (title) => ({ id: title, group: 'customers', title, fields: [{ text: title, weight: 1 }] });
  const words = queryWords('haus');
  assert.ok(scoreEntry(entry('Hausverwaltung Kießling'), words) > scoreEntry(entry('Ärztehaus am Schloßpark'), words));
});

test('pages and rare functions are found by name and by everyday words', () => {
  assert.equal(top('steuer').href, '/export');
  assert.equal(top('steuerberater').href, '/export');
  assert.equal(top('backup').href, '/backup');
  assert.equal(top('vorlagen').href, '/templates');
  assert.equal(top('schlagw').href, '/tags');
  assert.equal(top('serien').href, '/recurring');
  assert.equal(top('gutschrift').href, '/credit-notes');
  assert.equal(top('iban').href, '/settings#bank');
  assert.equal(top('imap').href, '/mail/account');
  const mailbox = search('postfach').find((group) => group.key === 'pages').entries.map((entry) => entry.href);
  assert.ok(mailbox.includes('/mail') && mailbox.includes('/mail/account'));
  for (const href of OLD_ENTRIES) {
    const page = index.pages.find((candidate) => candidate.href === href);
    assert.ok(page, `${href} not in search`);
    assert.ok(search(page.title).some((group) => group.entries.includes(page)), `${page.title} not found by its name`);
  }
  // The area stands beside a page only when it says something new.
  assert.equal(index.pages.find((page) => page.href === '/quotes').meta, 'Belege');
  assert.equal(index.pages.find((page) => page.href === '/settings').meta, undefined);
});

test('ue, oe and ae find ü, ö and ä, and the other way round', () => {
  assert.equal(normalizeSearch('Kruemelmann'), normalizeSearch('Krümelmann'));
  assert.equal(normalizeSearch('Oelmann'), normalizeSearch('Ölmann'));
  assert.equal(normalizeSearch('Aerztehaus'), normalizeSearch('Ärztehaus'));
  const krumelmann = '/customers/6c0c7b60-05da-40df-9f81-4570ff691f64';
  for (const query of ['Kruemelmann', 'krümelmann', 'krumelmann']) {
    assert.equal(top(query).href, krumelmann, query);
    assert.equal(search(query).find((group) => group.key === 'documents').entries.length >= 2, true, `${query}: its documents`);
  }
});

test('an amount from a bank statement finds its invoice, short numbers do not hit every document', () => {
  assert.equal(amountSearchText(1234.5), '1.234,50 1234,50 1234.50 1,234.50');
  assert.equal(amountSearchText(517.65), '517,65 517.65');
  assert.equal(amountSearchText(0), '');
  const overdue = '/invoices/7d40bc9a-f95c-462b-8daf-2b05751cfc48';
  for (const query of ['517,65', '517,65 €', '517.65', '€517,65']) assert.equal(top(query).href, overdue, query);
  // With and without the thousands separator, and the start of an amount.
  const arzt = '/invoices/38f0ead9-62c5-4083-9819-e47f23be4369';
  for (const query of ['2.132,00', '2132,00', '2132', '2.132']) assert.ok(search(query).find((group) => group.key === 'documents')?.entries.some((entry) => entry.href === arzt), query);
  // The amount is shown beside the number.
  assert.match(top('517,65').sub, /517,65\s€/);
  // Two digits without a comma are no amount; the middle of an amount is no match.
  const amountOnly = (query) => (search(query).find((group) => group.key === 'documents')?.entries ?? []).filter((entry) => !entry.sub.includes(query) && !entry.title.includes(query));
  assert.deepEqual(amountOnly('65'), []);
  assert.equal(search('17,65').length, 0);
});

test('state words open the filtered invoice list, e-invoice words the documents and customers that have it', () => {
  assert.equal(top('überfällig').href, '/invoices?status=overdue');
  assert.equal(top('ueberfaellig').href, '/invoices?status=overdue');
  assert.equal(top('mahnung').href, '/invoices?status=overdue');
  assert.equal(top('offen').href, '/invoices?status=unpaid');
  assert.equal(top('bezahlt').href, '/invoices?status=paid');
  assert.equal(top('entwürfe').href, '/invoices?status=draft');
  const bezirksamt = '/customers/1d53278c-23d3-48b2-ae69-6f3082713d73';
  for (const query of ['leitweg', 'xrechnung', '04011000']) {
    const groups = search(query);
    assert.ok(groups.find((group) => group.key === 'customers')?.entries.some((entry) => entry.href === bezirksamt), `${query}: customer`);
    assert.ok(groups.find((group) => group.key === 'documents')?.entries.some((entry) => entry.href === '/invoices/d4b92117-f866-4eaa-8076-f73f4c83c5b3'), `${query}: 2026-028`);
  }
  assert.ok(search('zugferd').find((group) => group.key === 'documents').entries.length > 0);
  // A keyword matches at the start of a word only: „rechnung“ does not list every XRechnung.
  const tagged = { id: 'x', group: 'documents', title: 'x', fields: [{ text: 'XRechnung Leitweg-ID Käuferreferenz 04011000-1', weight: 0.5, kind: 'keyword' }] };
  assert.equal(scoreEntry(tagged, queryWords('rechnung')), 0);
  assert.ok(scoreEntry(tagged, queryWords('xrech')) > 0);
  assert.ok(scoreEntry(tagged, queryWords('kauferreferenz')) > 0);
});

test('actions come first for their words; the empty query offers actions, recent documents and pages', () => {
  assert.equal(top('neue rech').action, 'new-invoice');
  assert.equal(top('neues angebot').action, 'new-quote');
  // One word names the list first; the action follows in its own group.
  assert.equal(top('angebot').href, '/quotes');
  assert.ok(search('angebot').some((group) => group.entries.some((entry) => entry.action === 'new-quote')));
  assert.equal(top('neuer kunde').action, 'new-customer');
  const empty = search('');
  assert.deepEqual(empty.map((group) => group.key), ['actions', 'recent', 'pages']);
  assert.equal(empty.find((group) => group.key === 'recent').entries.length, 5);
});

test('worklist of the synthetic data set', () => {
  const list = buildWorklist(dataset, { today: TODAY, locale: 'de-DE', language: 'de' });
  // Two invoice drafts and the quote being written (no number yet). The third draft, 599b8e05, was made with
  // „Neue Rechnung“ and never typed into: it is no work and only stays in the invoice list.
  assert.equal(list.drafts.filter((entry) => entry.kind === 'invoice').length, 2);
  assert.ok(!list.drafts.some((entry) => entry.document.id === '599b8e05-69ce-400a-8487-5a213ea6fbaa'), 'an untouched blank draft is not counted');
  assert.ok(dataset.invoices.some((invoice) => invoice.id === '599b8e05-69ce-400a-8487-5a213ea6fbaa'), 'and it is not removed');
  assert.deepEqual(list.drafts.filter((entry) => entry.kind === 'quote').map((entry) => entry.document.id), ['8acae870-828e-44b1-9163-566e03fba26a']);
  // Same rule as the invoice list's „Überfällig“: issued, not cancelled, past due and not fully paid (also part-paid).
  const rows = list.overdue.map((row) => row.status.key);
  assert.equal(rows.filter((key) => key === 'overdue').length, 4);
  assert.equal(rows.filter((key) => key === 'partial').length, list.overdue.length - 4);
  assert.ok(list.overdue.every((row) => row.balance.isOverdue && row.invoice.invoiceNumber));
  for (let i = 1; i < list.overdue.length; i += 1) assert.ok(list.overdue[i - 1].invoice.dueDate <= list.overdue[i].invoice.dueDate);
  // Accepted without an invoice yet: AN-2025-018. AN-2026-014 already has its invoice.
  assert.deepEqual(list.acceptedQuotes.map((quote) => quote.invoiceNumber), ['AN-2025-018']);
  // Customers can still accept AN-2026-015; AN-2026-013 expired, the draft has no number.
  assert.deepEqual(list.openQuotes.map((quote) => quote.invoiceNumber), ['AN-2026-015']);
  // The quarterly maintenance is announced 45 days ahead; the paused one never.
  assert.deepEqual(list.recurringUpcoming.map((ri) => ri.id), ['b6382c0e-9b87-436c-b995-70e6a70740e2']);
  assert.equal(list.recurringDue.length, 0);
  for (const row of list.dueSoon) assert.ok(row.invoice.dueDate >= TODAY && row.invoice.dueDate <= '2026-12-12');
  // Waiting for the user: drafts, overdue, changed deductions, accepted quotes, due recurring — not what waits on others.
  assert.equal(list.waiting, list.drafts.length + list.overdue.length + list.deductions.length + list.acceptedQuotes.length + list.recurringDue.length);
  // Each draft says in a word whether it is ready, from the same check as the input mask.
  for (const entry of list.drafts) {
    const word = draftReadiness(entry, dataset.customers);
    assert.ok(word.label === 'Bereit' ? word.tone === 'success' : /^\d+ Angaben? offen$/.test(word.label) && word.tone === 'attention', `${entry.document.id}: ${word.label}`);
  }
  const empty = list.drafts.find((entry) => !entry.document.recipient.name.trim());
  if (empty) assert.equal(draftReadiness(empty, dataset.customers).tone, 'attention', 'a draft without recipient is not ready');
  assert.equal(draftReadiness(list.drafts[0], dataset.customers, 'en').label.startsWith('Ready') || /details? missing$/.test(draftReadiness(list.drafts[0], dataset.customers, 'en').label), true);
});

test('the default invoice for new invoices is a template, not a draft to finish', () => {
  const draft = dataset.invoices.find((invoice) => !invoice.invoiceNumber);
  const data = { ...dataset, settings: { ...dataset.settings, defaultInvoiceId: draft.id } };
  const list = buildWorklist(data, { today: TODAY, locale: 'de-DE', language: 'de' });
  assert.ok(!list.drafts.some((entry) => entry.document.id === draft.id));
  assert.equal(isQuoteDraft({ invoiceNumber: '', quoteStatus: 'declined' }), false);
  assert.equal(isQuoteDraft({ invoiceNumber: '', quoteStatus: 'open', convertedInvoiceId: 'x' }), false);
});
