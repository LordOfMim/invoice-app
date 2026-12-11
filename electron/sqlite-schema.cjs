'use strict';
// Schema of the local SQLite database (userData/helferlein-data.sqlite). Plain text only for metadata that says
// nothing about the business: schema version, timestamps, positions, collection names, opaque row ids, GCM tags.
const SCHEMA_VERSION = 1;
const FORMAT = 'helferlein-sqlite';

// Top-level arrays of the persisted snapshot (src/lib/domain.ts PersistedDataV1) that become one row per element.
// Every other top-level field (schemaVersion, settings, unknown additive fields) is one singleton row.
const RECORD_COLLECTIONS = Object.freeze([
  'invoices', 'quotes', 'customers', 'products', 'tags', 'creditNotes', 'recurringInvoices', 'templateVariants', 'contractorDeclarations',
]);
// Field names that may appear in a singleton's plain-text key. Others (unknown additive fields) get a keyed token.
const KNOWN_DATA_FIELDS = Object.freeze(['schemaVersion', 'settings']);
const KNOWN_CONFIG_KEYS = Object.freeze(['fachunternehmer-defaults', 'windowBounds', 'autoBackupFolder']);

const DDL = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
) STRICT;
CREATE TABLE records (
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  payload BLOB NOT NULL,
  PRIMARY KEY (collection, id)
) STRICT;
CREATE INDEX records_by_position ON records (collection, position);
CREATE TABLE singletons (
  key TEXT PRIMARY KEY NOT NULL,
  payload BLOB NOT NULL
) STRICT;
CREATE TABLE recoveries (
  key TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  payload BLOB NOT NULL
) STRICT;
CREATE TABLE commits (
  batch_id TEXT PRIMARY KEY NOT NULL,
  session TEXT NOT NULL UNIQUE,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  applied_at TEXT NOT NULL
) STRICT;
`;
const TABLES = Object.freeze(['meta', 'records', 'singletons', 'recoveries', 'commits']);

/**
 * Connection settings for the writer. Called after the content was verified, so a database that is refused is never
 * changed (switching to WAL writes the header once).
 */
function configureWriter(db, { platform = process.platform } = {}) {
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA trusted_schema = OFF');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL');
  // F_FULLFSYNC: macOS only flushes the drive cache with it.
  if (platform === 'darwin') { db.exec('PRAGMA fullfsync = ON'); db.exec('PRAGMA checkpoint_fullfsync = ON'); }
  db.exec('PRAGMA journal_size_limit = 67108864');
}

// The complete schema as SQLite records it (tables, indexes incl. the automatic ones, and nothing else). A database
// whose sqlite_schema differs in any way (an extra trigger, view, index or table, a changed or missing definition) was
// not written by Helferlein and is refused before anything is read or written through it.
const normalizeSql = sql => (sql === null || sql === undefined ? null : String(sql).replace(/\s+/g, ' ').trim());
function schemaObjects(db) {
  return db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name')
    .all().map(row => ({ type: row.type, name: row.name, table: row.tbl_name, sql: normalizeSql(row.sql) }));
}
let expected;
function expectedSchema() {
  if (!expected) {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    try { db.exec(DDL); expected = Object.freeze(schemaObjects(db).map(Object.freeze)); } finally { db.close(); }
  }
  return expected;
}
/** null when `db` has exactly the expected schema, otherwise a short German description of the first difference. */
function schemaDifference(db) {
  const actual = schemaObjects(db);
  const wanted = expectedSchema();
  const key = object => `${object.type}\u0000${object.name}`;
  const byKey = new Map(actual.map(object => [key(object), object]));
  const missing = wanted.find(object => object.type === 'table' && !byKey.has(key(object)));
  if (missing) return { missingTable: true, text: `Tabelle ${missing.name} fehlt` };
  for (const object of wanted) {
    const found = byKey.get(key(object));
    if (!found) return { text: `Index ${object.name} fehlt` };
    if (found.table !== object.table || found.sql !== object.sql) return { text: `${object.type === 'table' ? 'Tabelle' : 'Index'} ${object.name} wurde verändert` };
    byKey.delete(key(object));
  }
  const extra = [...byKey.values()][0];
  if (!extra) return null;
  const kind = { trigger: 'Trigger', view: 'Ansicht', index: 'Index', table: 'Tabelle' }[extra.type] ?? 'Objekt';
  return { text: `zusätzliche(r) ${kind}` };
}

function pragmaValue(db, name) {
  const row = db.prepare(`PRAGMA ${name}`).get();
  return row ? Object.values(row)[0] : undefined;
}

module.exports = {
  DDL,
  FORMAT,
  KNOWN_CONFIG_KEYS,
  KNOWN_DATA_FIELDS,
  RECORD_COLLECTIONS,
  SCHEMA_VERSION,
  TABLES,
  configureWriter,
  expectedSchema,
  pragmaValue,
  schemaDifference,
};
