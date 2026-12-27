// Pentarch MediCore - storage layer
// registry.db  : organisations, branches, users, sessions (one per installation)
// branches/*.db: one database per branch (facility), so each branch can be a different type
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const CAT = require('./catalogue');

const DATA_DIR = process.env.MEDICORE_DATA || path.join(__dirname, '..', 'data');
const BR_DIR = path.join(DATA_DIR, 'branches');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
for (const d of [DATA_DIR, BR_DIR, UPLOAD_DIR]) fs.mkdirSync(d, { recursive: true });

const clean = p => p.map(x => x === undefined || x === '' ? null : typeof x === 'boolean' ? (x ? 1 : 0) : x);
// All times are stored in the facility's local time with its offset (e.g. 2026-12-26T08:15:00.000+03:00), so
// "today", shift days and monthly MOH reports follow the Kenyan calendar day rather than UTC.
// The time zone comes from MEDICORE_TZ (default Africa/Nairobi), set in index.js before anything loads.
const p2 = n => String(Math.abs(Math.trunc(n))).padStart(2, '0');
function iso(d = new Date()) {
  d = new Date(d);
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}${off >= 0 ? '+' : '-'}${p2(off / 60)}:${p2(off % 60)}`;
}
const dateOnly = d => iso(d).slice(0, 10);
const now = () => iso();
const today = () => dateOnly(new Date());
// n days after the calendar day of `when` (an ISO string, a YYYY-MM-DD day or a Date)
const addDays = (when, n) => {
  const s = String(when instanceof Date ? iso(when) : when);
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return x.toISOString().slice(0, 10);
};
const { hashPin, verifyPin } = require('./guard');

// ================= registry =================
const reg = new DatabaseSync(path.join(DATA_DIR, 'registry.db'));
reg.exec(`PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS orgs (id INTEGER PRIMARY KEY, name TEXT, owner_name TEXT, phone TEXT, email TEXT, location TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS branches (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, type TEXT, db_file TEXT, sample INTEGER DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, org_id INTEGER, branch_id INTEGER, name TEXT, username TEXT UNIQUE, pin_hash TEXT, role TEXT, active INTEGER DEFAULT 1, created_at TEXT);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER, created_at TEXT);
CREATE TABLE IF NOT EXISTS transfers (
  id INTEGER PRIMARY KEY, org_id INTEGER, from_branch INTEGER, to_branch INTEGER, status TEXT, lines TEXT, notes TEXT,
  created_by TEXT, created_at TEXT, received_by TEXT, received_at TEXT);
CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY, name TEXT, phone TEXT UNIQUE, email TEXT, county TEXT, mpesa TEXT, id_no TEXT, code TEXT UNIQUE,
  pin_hash TEXT, role TEXT DEFAULT 'agent', status TEXT DEFAULT 'pending', referred_by INTEGER, created_at TEXT, approved_at TEXT);
CREATE TABLE IF NOT EXISTS portal_sessions (token TEXT PRIMARY KEY, agent_id INTEGER, created_at TEXT);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY, uid TEXT UNIQUE, agent_id INTEGER, source TEXT, facility TEXT, type TEXT, contact TEXT, role TEXT, phone TEXT, email TEXT,
  county TEXT, town TEXT, lat REAL, lng REAL, stage TEXT, package TEXT, plan TEXT, billing TEXT, value REAL, next_action TEXT, next_date TEXT,
  notes TEXT, demo_org_id INTEGER, demo_user TEXT, demo_pin TEXT, demo_ends TEXT, lost_reason TEXT, won_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS activities (id INTEGER PRIMARY KEY, uid TEXT UNIQUE, lead_id INTEGER, lead_uid TEXT, agent_id INTEGER, kind TEXT, note TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS commissions (
  id INTEGER PRIMARY KEY, lead_id INTEGER, agent_id INTEGER, description TEXT, base REAL, rate REAL, amount REAL, status TEXT, ref TEXT, created_at TEXT, paid_at TEXT);
CREATE TABLE IF NOT EXISTS issued_keys (id INTEGER PRIMARY KEY, lead_id INTEGER, org_name TEXT, phone TEXT, plan TEXT, until TEXT, key TEXT, issued_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS licences (
  id INTEGER PRIMARY KEY, org_id INTEGER, plan TEXT, status TEXT, trial_ends TEXT, paid_until TEXT, key TEXT, notes TEXT, updated_at TEXT);
`);
for (const [t, c, type] of [['orgs', 'demo', 'INTEGER DEFAULT 0'], ['orgs', 'lead_id', 'INTEGER'], ['orgs', 'agent_id', 'INTEGER'], ['users', 'totp_secret', 'TEXT'], ['users', 'totp_on', 'INTEGER DEFAULT 0'], ['users', 'totp_last', 'INTEGER']]) {
  if (!reg.prepare(`PRAGMA table_info(${t})`).all().some(r => r.name === c)) reg.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`);
}
const R = {
  all: (sql, ...p) => reg.prepare(sql).all(...clean(p)),
  get: (sql, ...p) => reg.prepare(sql).get(...clean(p)),
  run: (sql, ...p) => reg.prepare(sql).run(...clean(p)),
  exec: sql => reg.exec(sql),
};
// Session tokens are kept only as SHA-256 hashes, so a copied registry.db cannot be used to sign in.
// The browser holds the token itself; the server stores 'h1$' + sha256(token). Older plain tokens are hashed once here.
const tokenHash = t => 'h1$' + crypto.createHash('sha256').update(String(t || '')).digest('hex');
for (const t of ['sessions', 'portal_sessions']) {
  const old = reg.prepare(`SELECT rowid id, token FROM ${t} WHERE token NOT LIKE 'h1$%'`).all();
  if (old.length) { const up = reg.prepare(`UPDATE ${t} SET token=? WHERE rowid=?`); reg.exec('BEGIN'); for (const r of old) up.run(tokenHash(r.token), r.id); reg.exec('COMMIT'); }
}
// Pentarch support account. Every installation gets its own random 8-digit PIN, kept in a file on the main
// computer only (data/pentarch-support-pin.txt), so no PIN printed in a manual opens every client's records.
// MEDICORE_SUPER_PIN sets it instead (the Pentarch cloud server). Older installs still on the shared PIN are moved off it.
const SUPPORT_FILE = path.join(DATA_DIR, 'pentarch-support-pin.txt');
let supportPin = null;
{
  const envPin = process.env.MEDICORE_SUPER_PIN;
  const su = R.get("SELECT * FROM users WHERE role='superadmin' ORDER BY id LIMIT 1");
  const fresh = () => String(crypto.randomInt(10000000, 99999999));
  if (!su) supportPin = envPin || fresh();
  else if (envPin && !verifyPin(su.pin_hash, envPin)) supportPin = envPin;
  else if (!envPin && verifyPin(su.pin_hash, '2026')) supportPin = fresh();
  if (supportPin) {
    if (su) { R.run('UPDATE users SET pin_hash=? WHERE id=?', hashPin(supportPin), su.id); R.run('DELETE FROM sessions WHERE user_id=?', su.id); }
    else R.run('INSERT INTO users(org_id,branch_id,name,username,pin_hash,role,created_at) VALUES(NULL,NULL,?,?,?,?,?)', 'Pentarch Support', 'pentarch', hashPin(supportPin), 'superadmin', now());
    if (!envPin) fs.writeFileSync(SUPPORT_FILE, `Pentarch MediCore support sign-in for this installation\nUsername: pentarch\nPIN: ${supportPin}\nKeep this file private. Delete it once Pentarch has a copy.\n`, { mode: 0o600 });
  }
}

// ================= branch databases =================
const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS patients (
  id INTEGER PRIMARY KEY, mrn TEXT UNIQUE, first_name TEXT, last_name TEXT, sex TEXT, dob TEXT,
  phone TEXT, national_id TEXT, sha_number TEXT, county TEXT, allergies TEXT, chronic TEXT,
  next_of_kin TEXT, sample INTEGER DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY, patient_id INTEGER, type TEXT, status TEXT, queue_no INTEGER,
  complaint TEXT, triage_level TEXT, pain INTEGER, created_at TEXT, closed_at TEXT);
CREATE TABLE IF NOT EXISTS vitals (
  id INTEGER PRIMARY KEY, visit_id INTEGER, patient_id INTEGER, temp REAL, sys INTEGER, dia INTEGER,
  pulse INTEGER, resp INTEGER, spo2 INTEGER, weight REAL, height REAL, glucose REAL, muac REAL,
  recorded_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY, visit_id INTEGER, patient_id INTEGER, history TEXT, exam TEXT,
  diagnosis TEXT, dx_code TEXT, plan TEXT, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS lab_tests (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, dept TEXT, unit TEXT, kind TEXT, ref_low REAL, ref_high REAL,
  crit_low REAL, crit_high REAL, abnormal_text TEXT, price REAL, sample TEXT, outsourced_only INTEGER DEFAULT 0,
  tat TEXT, ref_low_f REAL, ref_high_f REAL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS lab_panels (id INTEGER PRIMARY KEY, name TEXT, codes TEXT);
CREATE TABLE IF NOT EXISTS lab_orders (
  id INTEGER PRIMARY KEY, visit_id INTEGER, patient_id INTEGER, test_id INTEGER, mode TEXT, partner TEXT,
  status TEXT, result_value REAL, result_text TEXT, flag TEXT, comment TEXT, resulted_by TEXT,
  validated_by TEXT, billed INTEGER DEFAULT 0, created_at TEXT, resulted_at TEXT);
CREATE TABLE IF NOT EXISTS imaging_studies (id INTEGER PRIMARY KEY, name TEXT, modality TEXT, price REAL);
CREATE TABLE IF NOT EXISTS imaging_orders (
  id INTEGER PRIMARY KEY, visit_id INTEGER, patient_id INTEGER, study_id INTEGER, mode TEXT, partner TEXT,
  status TEXT, report TEXT, billed INTEGER DEFAULT 0, created_at TEXT, reported_at TEXT);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, code TEXT, name TEXT, generic TEXT, form TEXT, strength TEXT, category TEXT, grp TEXT, shop_cat TEXT,
  unit TEXT, pack_size INTEGER DEFAULT 1, pack_name TEXT, price REAL, pack_price REAL, cost REAL,
  reorder_level INTEGER, rx_only INTEGER DEFAULT 0, controlled INTEGER DEFAULT 0, web INTEGER DEFAULT 1,
  sell_loose INTEGER DEFAULT 0, barcode TEXT, image TEXT, description TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY, item_id INTEGER, batch_no TEXT, expiry TEXT, qty REAL, cost REAL,
  supplier TEXT, received_at TEXT);
CREATE TABLE IF NOT EXISTS stock_moves (
  id INTEGER PRIMARY KEY, item_id INTEGER, batch_id INTEGER, qty REAL, type TEXT, ref TEXT,
  by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS suppliers (id INTEGER PRIMARY KEY, name TEXT, phone TEXT, email TEXT);
CREATE TABLE IF NOT EXISTS prescriptions (
  id INTEGER PRIMARY KEY, visit_id INTEGER, patient_id INTEGER, item_id INTEGER, dose TEXT,
  frequency TEXT, days INTEGER, qty REAL, status TEXT, billed INTEGER DEFAULT 0, prescriber TEXT,
  created_at TEXT, dispensed_at TEXT);
CREATE TABLE IF NOT EXISTS services (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, category TEXT, price REAL, needs TEXT);
CREATE TABLE IF NOT EXISTS procedures (
  id INTEGER PRIMARY KEY, visit_id INTEGER, patient_id INTEGER, service_id INTEGER, consent INTEGER,
  notes TEXT, status TEXT, billed INTEGER DEFAULT 0, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY, visit_id INTEGER, patient_id INTEGER, customer_name TEXT, payer TEXT,
  status TEXT, receipt_no TEXT, created_at TEXT, closed_at TEXT);
CREATE TABLE IF NOT EXISTS bill_lines (
  id INTEGER PRIMARY KEY, bill_id INTEGER, description TEXT, kind TEXT, ref_table TEXT, ref_id INTEGER,
  qty REAL, unit_price REAL, amount REAL, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, bill_id INTEGER, method TEXT, amount REAL, reference TEXT, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS wards (id INTEGER PRIMARY KEY, name TEXT, daily_rate REAL);
CREATE TABLE IF NOT EXISTS beds (id INTEGER PRIMARY KEY, ward_id INTEGER, label TEXT);
CREATE TABLE IF NOT EXISTS admissions (
  id INTEGER PRIMARY KEY, patient_id INTEGER, visit_id INTEGER, bed_id INTEGER, reason TEXT,
  status TEXT, admitted_at TEXT, discharged_at TEXT, discharge_summary TEXT, last_charged TEXT);
CREATE TABLE IF NOT EXISTS nursing_notes (id INTEGER PRIMARY KEY, admission_id INTEGER, note TEXT, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS partograph (
  id INTEGER PRIMARY KEY, admission_id INTEGER, at TEXT, dilation REAL, fhr INTEGER, contractions INTEGER,
  descent INTEGER, sys INTEGER, dia INTEGER, by_user TEXT);
CREATE TABLE IF NOT EXISTS pregnancies (
  id INTEGER PRIMARY KEY, patient_id INTEGER, lmp TEXT, edd TEXT, gravida INTEGER, parity INTEGER,
  status TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS anc_visits (
  id INTEGER PRIMARY KEY, pregnancy_id INTEGER, visit_id INTEGER, gest_weeks INTEGER, fundal_height REAL,
  fhr INTEGER, presentation TEXT, notes TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY, pregnancy_id INTEGER, patient_id INTEGER, admission_id INTEGER, delivered_at TEXT,
  mode TEXT, outcome TEXT, baby_sex TEXT, baby_weight REAL, apgar1 INTEGER, apgar5 INTEGER, notes TEXT);
CREATE TABLE IF NOT EXISTS referrals (
  id INTEGER PRIMARY KEY, patient_id INTEGER, visit_id INTEGER, direction TEXT, facility TEXT,
  reason TEXT, summary TEXT, urgency TEXT, status TEXT, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY, patient_id INTEGER, name TEXT, phone TEXT, service TEXT, date TEXT, time TEXT,
  source TEXT, status TEXT, notes TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS web_orders (
  id INTEGER PRIMARY KEY, name TEXT, phone TEXT, items TEXT, total REAL, delivery TEXT,
  prescription_note TEXT, status TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, user TEXT, action TEXT, entity TEXT, entity_id INTEGER, created_at TEXT);
CREATE TABLE IF NOT EXISTS supplier_invoices (
  id INTEGER PRIMARY KEY, supplier TEXT, invoice_no TEXT, po_id INTEGER, date TEXT, due_date TEXT, amount REAL, notes TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS supplier_payments (
  id INTEGER PRIMARY KEY, supplier TEXT, invoice_id INTEGER, amount REAL, method TEXT, reference TEXT, date TEXT, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS price_changes (
  id INTEGER PRIMARY KEY, item_id INTEGER, old_price REAL, new_price REAL, old_pack_price REAL, new_pack_price REAL, cost REAL, reason TEXT, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS med_admin (id INTEGER PRIMARY KEY, admission_id INTEGER, prescription_id INTEGER, status TEXT, reason TEXT, by_user TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY, payment_id INTEGER UNIQUE, status TEXT, scheme TEXT, member_no TEXT, claim_no TEXT, submitted_at TEXT,
  paid_amount REAL, paid_at TEXT, remittance TEXT, reason TEXT, by_user TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS disposals (
  id INTEGER PRIMARY KEY, disp_no TEXT, item_id INTEGER, batch_id INTEGER, batch_no TEXT, expiry TEXT, qty REAL, cost REAL,
  reason TEXT, method TEXT, witness TEXT, note TEXT, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS stock_counts (
  id INTEGER PRIMARY KEY, count_no TEXT, scope TEXT, status TEXT, note TEXT, created_by TEXT, created_at TEXT, posted_by TEXT, posted_at TEXT);
CREATE TABLE IF NOT EXISTS stock_count_lines (
  id INTEGER PRIMARY KEY, count_id INTEGER, item_id INTEGER, batch_id INTEGER, expected REAL, counted REAL, cost REAL);
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY, user TEXT, user_id INTEGER, opened_at TEXT, opening_float REAL, closed_at TEXT,
  counted_cash REAL, expected_cash REAL, variance REAL, notes TEXT, status TEXT);
CREATE TABLE IF NOT EXISTS refunds (
  id INTEGER PRIMARY KEY, bill_id INTEGER, refund_no TEXT, amount REAL, method TEXT, reason TEXT, restock INTEGER,
  lines TEXT, by_user TEXT, approved_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY, po_no TEXT, supplier TEXT, status TEXT, notes TEXT, expected TEXT,
  created_by TEXT, created_at TEXT, sent_at TEXT, closed_at TEXT);
CREATE TABLE IF NOT EXISTS po_lines (id INTEGER PRIMARY KEY, po_id INTEGER, item_id INTEGER, packs REAL, pack_cost REAL, received REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY, date TEXT, category TEXT, description TEXT, amount REAL, method TEXT, reference TEXT,
  shift_id INTEGER, by_user TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, name TEXT, phone TEXT UNIQUE, credit_limit REAL DEFAULT 0, points REAL DEFAULT 0, notes TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS ix_batches_item ON batches(item_id, expiry);
CREATE INDEX IF NOT EXISTS ix_moves_item ON stock_moves(item_id, created_at);
CREATE INDEX IF NOT EXISTS ix_moves_ref ON stock_moves(ref);
CREATE INDEX IF NOT EXISTS ix_lines_bill ON bill_lines(bill_id);
CREATE INDEX IF NOT EXISTS ix_pay_bill ON payments(bill_id);
CREATE INDEX IF NOT EXISTS ix_pay_date ON payments(created_at);
CREATE INDEX IF NOT EXISTS ix_visits_status ON visits(status);
CREATE INDEX IF NOT EXISTS ix_lab_status ON lab_orders(status);
CREATE INDEX IF NOT EXISTS ix_items_barcode ON items(barcode);
CREATE TABLE IF NOT EXISTS lab_params (
  id INTEGER PRIMARY KEY, test_id INTEGER, code TEXT, name TEXT, unit TEXT, kind TEXT, ref_low REAL, ref_high REAL,
  ref_low_f REAL, ref_high_f REAL, crit_low REAL, crit_high REAL, options TEXT, normal_text TEXT, ord INTEGER, UNIQUE(test_id, code));
CREATE TABLE IF NOT EXISTS lab_result_values (
  id INTEGER PRIMARY KEY, order_id INTEGER, param_id INTEGER, value REAL, text TEXT, flag TEXT, UNIQUE(order_id, param_id));
CREATE INDEX IF NOT EXISTS ix_lrv_order ON lab_result_values(order_id);
CREATE INDEX IF NOT EXISTS ix_visits_patient ON visits(patient_id, created_at);
CREATE INDEX IF NOT EXISTS ix_visits_created ON visits(created_at);
CREATE INDEX IF NOT EXISTS ix_notes_visit ON notes(visit_id);
CREATE INDEX IF NOT EXISTS ix_notes_created ON notes(created_at);
CREATE INDEX IF NOT EXISTS ix_notes_patient ON notes(patient_id);
CREATE INDEX IF NOT EXISTS ix_vitals_visit ON vitals(visit_id);
CREATE INDEX IF NOT EXISTS ix_lab_visit ON lab_orders(visit_id);
CREATE INDEX IF NOT EXISTS ix_lab_patient ON lab_orders(patient_id);
CREATE INDEX IF NOT EXISTS ix_rx_visit ON prescriptions(visit_id);
CREATE INDEX IF NOT EXISTS ix_bills_visit ON bills(visit_id);
CREATE INDEX IF NOT EXISTS ix_bills_status ON bills(status);
CREATE INDEX IF NOT EXISTS ix_bills_created ON bills(created_at);
CREATE INDEX IF NOT EXISTS ix_bills_patient ON bills(patient_id);
CREATE INDEX IF NOT EXISTS ix_bills_receipt ON bills(receipt_no);
CREATE INDEX IF NOT EXISTS ix_patients_phone ON patients(phone);
CREATE INDEX IF NOT EXISTS ix_patients_name ON patients(last_name, first_name);
CREATE INDEX IF NOT EXISTS ix_patients_nid ON patients(national_id);
`;
// Columns added after the first release: added to older databases on open
const ADDED_COLUMNS = [
  ['payments', 'shift_id', 'INTEGER'], ['bills', 'customer_id', 'INTEGER'], ['bills', 'customer_phone', 'TEXT'],
  ['items', 'gtin', 'TEXT'], ['items', 'location', 'TEXT'], ['batches', 'po_id', 'INTEGER'],
  ['suppliers', 'terms_days', 'INTEGER'], ['suppliers', 'contact', 'TEXT'], ['suppliers', 'paybill', 'TEXT'],
  ['audit', 'prev_hash', 'TEXT'], ['audit', 'hash', 'TEXT'],
  ['patients', 'consent_share', 'INTEGER'], ['patients', 'consent_at', 'TEXT'], ['patients', 'consent_by', 'TEXT'],
];
// Tamper-evident audit trail: each entry carries the SHA-256 of the previous entry and its own fields, so an entry
// edited or deleted directly in the database breaks the chain, and /api/audit/verify shows where.
const auditHash = (prev, r) => crypto.createHash('sha256').update([prev || '', r.user, r.action, r.entity, r.entity_id ?? '', r.created_at].join('|')).digest('hex');
function auditInsert(d, user, action, entity, entityId, at) {
  const prev = d.prepare('SELECT hash FROM audit WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1').get()?.hash || null;
  const r = { user: user ?? '', action: String(action ?? ''), entity: entity ?? '', entity_id: entityId ?? null, created_at: at };
  return d.prepare('INSERT INTO audit(user,action,entity,entity_id,created_at,prev_hash,hash) VALUES(?,?,?,?,?,?,?)').run(r.user, r.action, r.entity, r.entity_id, r.created_at, prev, auditHash(prev, r));
}
function auditVerify(d) {
  let prev = null, checked = 0, unsealed = 0;
  for (const r of d.prepare('SELECT * FROM audit ORDER BY id').all()) {
    if (!r.hash) { if (prev) return { ok: false, broken_at: r.id, checked, reason: 'an entry without a seal after sealing began' }; unsealed++; continue; }
    if (r.prev_hash !== prev || r.hash !== auditHash(prev, r)) return { ok: false, broken_at: r.id, checked, reason: r.prev_hash !== prev ? 'an entry before this one was removed or changed' : 'this entry was changed' };
    prev = r.hash; checked++;
  }
  return { ok: true, checked, unsealed };
}
// ledger money columns stored as integer cents (see migrate v3)
const MONEY_COLUMNS = {
  bill_lines: ['unit_price', 'amount'], payments: ['amount'], refunds: ['amount'], expenses: ['amount'],
  supplier_invoices: ['amount'], supplier_payments: ['amount'], claims: ['paid_amount'],
  shifts: ['opening_float', 'counted_cash', 'expected_cash', 'variance'], web_orders: ['total'],
};
function migrate(d) {
  for (const [t, c, type] of ADDED_COLUMNS) {
    const cols = d.prepare(`PRAGMA table_info(${t})`).all().map(r => r.name);
    if (!cols.includes(c)) d.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`);
  }
  // v3: money in the ledger is stored as whole cents (INTEGER) so totals, eTIMS and cash-ups never drift by fractions.
  // The KES column keeps its name as a read-only computed column (amount = amount_c / 100.0), so reports read as before;
  // writes go to the *_c column. Each table is rebuilt once, inside a transaction, keeping every row and id.
  for (const [t, cols] of Object.entries(MONEY_COLUMNS)) {
    const info = d.prepare(`PRAGMA table_xinfo("${t}")`).all();
    if (!info.length || info.some(c => c.name === cols[0] + '_c')) continue;
    const sql = d.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(t).sql;
    let def = sql.replace(/^CREATE TABLE (IF NOT EXISTS )?"?\w+"?/i, `CREATE TABLE "${t}__cents"`);
    for (const c of cols) def = def.replace(new RegExp(`\\b${c} REAL( DEFAULT [^,)]+)?`), `${c}_c INTEGER, ${c} REAL GENERATED ALWAYS AS (${c}_c / 100.0) VIRTUAL`);
    const plain = info.filter(c => !cols.includes(c.name)).map(c => `"${c.name}"`);
    d.exec('BEGIN');
    try {
      d.exec(def);
      d.exec(`INSERT INTO "${t}__cents"(${[...plain, ...cols.map(c => `"${c}_c"`)].join(',')}) SELECT ${[...plain, ...cols.map(c => `CAST(ROUND("${c}" * 100) AS INTEGER)`)].join(',')} FROM "${t}"`);
      const before = d.prepare(`SELECT COUNT(*) n, ${cols.map(c => `ROUND(COALESCE(SUM("${c}"),0) * 100)`).join(' + ')} s FROM "${t}"`).get();
      const after = d.prepare(`SELECT COUNT(*) n, ${cols.map(c => `COALESCE(SUM("${c}_c"),0)`).join(' + ')} s FROM "${t}__cents"`).get();
      if (before.n !== after.n || Math.abs(before.s - after.s) > before.n) throw new Error(`${t}: totals did not match after conversion`);
      d.exec(`DROP TABLE "${t}"`); d.exec(`ALTER TABLE "${t}__cents" RENAME TO "${t}"`);
      d.exec('COMMIT');
    } catch (e) { d.exec('ROLLBACK'); throw new Error('Money conversion stopped, nothing changed: ' + e.message); }
  }
  d.exec(SCHEMA); // indexes dropped with the rebuilt tables come back
  // v2: times written by older releases were UTC ("...Z"); rewrite them in facility time so day and month
  // reports compare like with like. Runs once per branch database.
  if (d.prepare('PRAGMA user_version').get().user_version < 2) {
    d.exec('BEGIN');
    try {
      for (const { name: t } of d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all())
        for (const { name: c } of d.prepare(`PRAGMA table_info("${t}")`).all().filter(x => /_at$/.test(x.name))) {
          const up = d.prepare(`UPDATE "${t}" SET "${c}"=? WHERE rowid=?`);
          for (const r of d.prepare(`SELECT rowid id, "${c}" v FROM "${t}" WHERE "${c}" LIKE '%Z'`).all()) { const x = new Date(r.v); if (!isNaN(x)) up.run(iso(x), r.id); }
        }
      d.exec('PRAGMA user_version = 2'); d.exec('COMMIT');
    } catch (e) { d.exec('ROLLBACK'); console.error('Time migration skipped:', e.message); }
  }
}

// structured lab panels from the catalogue, added to any branch that has the test but not yet its parameters
function seedLabParams(d) {
  const ins = d.prepare('INSERT OR IGNORE INTO lab_params(test_id,code,name,unit,kind,ref_low,ref_high,ref_low_f,ref_high_f,crit_low,crit_high,options,normal_text,ord) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (const [code, params] of Object.entries(CAT.LAB_PARAMS || {})) {
    const t = d.prepare('SELECT id FROM lab_tests WHERE code=?').get(code);
    if (!t || d.prepare('SELECT 1 FROM lab_params WHERE test_id=? LIMIT 1').get(t.id)) continue;
    params.forEach((p, i) => {
      if (p[2] === 'choice') ins.run(t.id, p[0], p[1], '', 'choice', null, null, null, null, null, null, JSON.stringify(p[3]), p[3][0], i);
      else if (p[2] === 'text') ins.run(t.id, p[0], p[1], '', 'text', null, null, null, null, null, null, null, p[3], i);
      else ins.run(t.id, p[0], p[1], p[2], 'numeric', p[3], p[4], p[5] ?? null, p[6] ?? null, p[7] ?? null, p[8] ?? null, null, null, i);
    });
  }
}
const open = {};
let db = null;           // the branch database the current request works on
let currentBranch = null;
function dbFile(branchId) { return path.join(BR_DIR, `branch-${branchId}.db`); }
function openBranch(branchId) {
  if (!open[branchId]) {
    const d = new DatabaseSync(dbFile(branchId));
    d.exec('PRAGMA journal_mode = WAL;');
    d.exec(SCHEMA);
    migrate(d);
    seedLabParams(d);
    open[branchId] = d;
  }
  return open[branchId];
}
function use(branchId) { db = openBranch(branchId); currentBranch = Number(branchId); return db; }
const all = (sql, ...p) => db.prepare(sql).all(...clean(p));
const get = (sql, ...p) => db.prepare(sql).get(...clean(p));
const run = (sql, ...p) => db.prepare(sql).run(...clean(p));
function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function getConfig() {
  const r = get("SELECT value FROM settings WHERE key='config'");
  return r ? JSON.parse(r.value) : null;
}
function setConfig(cfg) {
  run("INSERT INTO settings(key,value) VALUES('config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(cfg));
  R.run('UPDATE branches SET name=?, type=? WHERE id=?', cfg.facility_name, cfg.type, currentBranch);
}

// ---------- facility types and their sample setups ----------
const TYPES = {
  pharmacy: {
    label: 'Pharmacy', sample: 'neighbourhood pharmacy with a lab',
    defaults: { type: 'pharmacy', lab: 'both', imaging: 'outsourced', procedures: true, consultation: true, maternity: false, admissions: false, theatre: false, billing_mode: 'auto', auto_checkout: true, color: '#0f766e', tagline: 'Your trusted neighbourhood pharmacy and lab', partners: ['Lancet Kenya', 'Pathologists Lancet - Westlands', 'Metropolis Star Lab', 'Plaza Imaging Centre'] },
  },
  clinic: {
    label: 'Clinic', sample: 'maternity clinic with beds',
    defaults: { type: 'clinic', lab: 'inhouse', imaging: 'outsourced', procedures: true, consultation: true, maternity: true, admissions: true, beds: 30, theatre: false, billing_mode: 'auto', auto_checkout: false, color: '#0e7490', tagline: 'Caring for mothers, babies and families', partners: ['Lancet Kenya', 'Plaza Imaging Centre', 'Kenyatta National Hospital'] },
  },
  hospital: {
    label: 'Hospital', sample: 'General hospital',
    defaults: { type: 'hospital', lab: 'inhouse', imaging: 'inhouse', procedures: true, consultation: true, maternity: true, admissions: true, beds: 60, theatre: true, billing_mode: 'auto', auto_checkout: false, color: '#1d4ed8', tagline: 'Complete care under one roof', partners: ['Lancet Kenya', 'Kenyatta National Hospital'] },
  },
};

// Make sure wards and beds exist when admissions are switched on (used when a branch changes type)
function ensureStructure(cfg) {
  if (cfg.admissions && !get('SELECT id FROM wards LIMIT 1')) {
    const beds = Number(cfg.beds) || 20;
    const plan = cfg.maternity
      ? [['Maternity and postnatal', 2500, 0.35], ['General ward', 2000, 0.4], ['Paediatric ward', 1800, 0.15], ['Newborn unit', 2000, 0.1]]
      : [['General ward', 2000, 0.7], ['Paediatric ward', 1800, 0.3]];
    let left = beds;
    plan.forEach(([name, rate, share], i) => {
      const w = run('INSERT INTO wards(name,daily_rate) VALUES(?,?)', name, rate).lastInsertRowid;
      const n = i === plan.length - 1 ? left : Math.max(1, Math.round(beds * share));
      left -= n;
      const prefix = name.split(' ')[0].slice(0, 3).toUpperCase();
      for (let b = 1; b <= n; b++) run('INSERT INTO beds(ward_id,label) VALUES(?,?)', w, `${prefix}-${String(b).padStart(2, '0')}`);
    });
  } else if (cfg.admissions) {
    // grow or report bed count changes: add beds to the general ward if more were requested
    const have = get('SELECT COUNT(*) c FROM beds').c;
    const want = Number(cfg.beds) || have;
    if (want > have) {
      const w = get("SELECT * FROM wards WHERE name LIKE 'General%'") || get('SELECT * FROM wards LIMIT 1');
      const prefix = w.name.split(' ')[0].slice(0, 3).toUpperCase();
      const n0 = get('SELECT COUNT(*) c FROM beds WHERE ward_id=?', w.id).c;
      for (let b = 1; b <= want - have; b++) run('INSERT INTO beds(ward_id,label) VALUES(?,?)', w.id, `${prefix}-${String(n0 + b).padStart(2, '0')}`);
    }
  }
}

function seedCatalogue() {
  for (const it of CAT.ITEMS) {
    run(`INSERT INTO items(code,name,generic,form,strength,category,grp,shop_cat,unit,pack_size,pack_name,price,pack_price,cost,reorder_level,rx_only,controlled,web,sell_loose,description)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, it.code, it.name, it.generic, it.form, it.strength, it.category, it.group, it.shop,
      it.unit, it.pack_size, it.pack_name, it.price, it.pack_price, it.cost, it.reorder_level, it.rx_only, it.controlled, it.web, it.sell_loose, it.desc);
  }
  for (const t of CAT.LAB_TESTS) {
    run(`INSERT INTO lab_tests(code,name,dept,unit,kind,ref_low,ref_high,crit_low,crit_high,abnormal_text,price,sample,outsourced_only,tat,ref_low_f,ref_high_f)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8], t[9], t[10], t[11], t[12], t[13], t[14] ?? null, t[15] ?? null);
  }
  seedLabParams(db);
  for (const [n, codes] of CAT.LAB_PANELS) run('INSERT INTO lab_panels(name,codes) VALUES(?,?)', n, codes.join(','));
  for (const [n, mod, p] of CAT.IMAGING) run('INSERT INTO imaging_studies(name,modality,price) VALUES(?,?,?)', n, mod, p);
  for (const s of CAT.SERVICES) run('INSERT INTO services(code,name,category,price,needs) VALUES(?,?,?,?,?)', s[0], s[1], s[2], s[3], s[4] || null);
  for (const s of ['Dawa Ltd', 'Surgipharm Ltd', 'Harleys Ltd', 'Laborex Kenya', 'Phillips Pharmaceuticals', 'KEMSA']) run('INSERT INTO suppliers(name) VALUES(?)', s);
}

// Create a branch database. sample=true loads realistic demo patients, stock and history.
function createBranchDb(branchId, cfg, sample) {
  const f = dbFile(branchId);
  if (open[branchId]) { open[branchId].close(); delete open[branchId]; }
  for (const x of [f, f + '-wal', f + '-shm']) { try { fs.unlinkSync(x); } catch {} }
  use(branchId);
  tx(() => {
    setConfig(cfg);
    seedCatalogue();
    ensureStructure(cfg);
    if (sample) require('./sample').seedSample(module.exports, cfg);
  });
}

// Remove sample clinical and sales data but keep the catalogue, prices, wards and settings
function clearSample({ zeroStock = true } = {}) {
  tx(() => {
    for (const t of ['patients', 'visits', 'vitals', 'notes', 'lab_orders', 'imaging_orders', 'prescriptions', 'procedures', 'bills', 'bill_lines',
      'payments', 'admissions', 'nursing_notes', 'partograph', 'pregnancies', 'anc_visits', 'deliveries', 'referrals', 'appointments', 'web_orders', 'audit',
      'shifts', 'refunds', 'purchase_orders', 'po_lines', 'expenses', 'customers', 'stock_counts', 'stock_count_lines', 'disposals', 'supplier_invoices', 'supplier_payments', 'price_changes', 'claims', 'med_admin']) run(`DELETE FROM ${t}`);
    if (zeroStock) { run('DELETE FROM batches'); run('DELETE FROM stock_moves'); }
  });
  R.run('UPDATE branches SET sample=0 WHERE id=?', currentBranch);
}

// Delete a branch database file (used when Pentarch removes an expired online demo)
// close a branch database so its file can be replaced (restore); the next openBranch() opens the new file
function closeBranch(branchId) {
  if (open[branchId]) { try { open[branchId].exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {} open[branchId].close(); delete open[branchId]; }
  if (Number(currentBranch) === Number(branchId)) db = null;
}
function dropBranch(branchId) {
  if (open[branchId]) { open[branchId].close(); delete open[branchId]; }
  const f = dbFile(branchId);
  for (const x of [f, f + '-wal', f + '-shm']) { try { fs.unlinkSync(x); } catch {} }
}

function nextMrn() {
  const r = get("SELECT MAX(CAST(substr(mrn,3) AS INTEGER)) m FROM patients");
  return 'MC' + String((r.m || 100000) + 1);
}

module.exports = {
  closeBranch, dbFile, DatabaseSync,
  tokenHash, MONEY_COLUMNS, auditInsert, auditVerify,
  get db() { return db; }, get currentBranch() { return currentBranch; },
  R, hashPin, verifyPin, use, openBranch, all, get, run, tx, now, addDays, dateOnly, iso, today,
  getConfig, setConfig, TYPES, ensureStructure, createBranchDb, clearSample, nextMrn, UPLOAD_DIR, dropBranch, DATA_DIR, SUPPORT_FILE,
};
