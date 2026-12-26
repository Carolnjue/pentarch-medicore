// Pentarch MediCore - local server (offline-first, multi-branch)
// Facility time: Kenyan calendar days for 'today', shifts and MOH months, even on a server set to UTC
process.env.TZ = process.env.MEDICORE_TZ || 'Africa/Nairobi';
const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const D = require('./db');
const G = require('./guard');
const { R, all, get, run, tx, now, getConfig } = D;

const app = express();
app.use(express.json({ limit: '8mb' }));
// basic browser protections: no content sniffing, no leaking full addresses, the system cannot be framed by other sites
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'geolocation=(self), camera=(self), microphone=()' });
  if (!req.path.startsWith('/site') && !req.path.startsWith('/api/public')) res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});
app.set('trust proxy', 'loopback'); // only the host's own web server may say who the visitor is; on a LAN a forged X-Forwarded-For is ignored
// The Pentarch website may post the "Try the demo" form straight to this server
app.use('/api/public', (req, res, next) => {
  const o = req.get('origin') || '';
  if (/^https:\/\/([a-z0-9-]+\.)*(pentarchcommunications\.com|pentarchsystemssolutions\.co\.ke)$/.test(o)) { res.set('Access-Control-Allow-Origin', o); res.set('Vary', 'Origin'); res.set('Access-Control-Allow-Headers', 'content-type'); res.set('Access-Control-Allow-Methods', 'GET,POST'); }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
const PORT = process.env.PORT || 4000;
const CLOUD = process.env.MEDICORE_CLOUD === '1'; // Pentarch's online server: many facilities, no public first-run setup
const today = D.today;
const cfg = () => getConfig() || {};
const pad = (n, w = 6) => String(n).padStart(w, '0');
const userOf = req => req.user?.name || 'system';
const wrap = fn => (req, res) => {
  try { const out = fn(req, res); if (out !== undefined) res.json(out); }
  catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code, items: e.items } : {}) });
    // a rule we wrote (fail) always carries a status; anything else is a fault, so say so plainly and keep a reference
    if (/UNIQUE constraint/i.test(e.message)) return res.status(409).json({ error: 'That record already exists (same number or name). Check and use a different one.' });
    const ref = crypto.randomBytes(3).toString('hex').toUpperCase();
    console.error(`[error ${ref}] ${req.method} ${req.originalUrl}`, e);
    try { fs.appendFileSync(ERROR_LOG, `${now()} ${ref} ${req.method} ${req.originalUrl} ${req.user?.username || '-'}\n${e.stack || e}\n\n`); } catch {}
    res.status(500).json({ error: `MediCore hit an unexpected problem (reference ${ref}). It may not have been saved: check the record before trying again, and give Pentarch support this reference if it happens again.`, ref });
  }
};
const ERROR_LOG = path.join(D.DATA_DIR, 'logs', 'errors.log');
fs.mkdirSync(path.dirname(ERROR_LOG), { recursive: true });
const fail = (msg, status = 400) => { const e = new Error(msg); e.status = status; throw e; };
const res401mfa = () => { const e = new Error('Enter the 6-digit code from your authenticator app'); e.status = 401; e.code = 'mfa_required'; e.items = []; throw e; };
const res409 = (req, msg, items) => { const e = new Error(msg); e.status = 409; e.code = 'allergy'; e.items = items.map(i => i.name); throw e; };
function audit(req, action, entity, id) {
  D.auditInsert(D.db, userOf(req), action, entity, id, now());
}
const PHONE = /^(\+?254|0)?[17]\d{8}$/;
const H = {}; // helpers shared with commerce.js
const shiftOf = req => H.openShift ? H.openShift(req)?.id ?? null : null;

// ================= authentication and branch selection =================
const OPEN = ['/api/health', '/api/bootstrap', '/api/login', '/api/login-users'];
const NO_BRANCH = ['/api/onboard', '/api/me', '/api/me/pin', '/api/logout'];
app.use('/api', (req, res, next) => {
  const full = '/api' + req.path;
  if (OPEN.includes(full) || full.startsWith('/api/public')) return next();
  const fromCookie = readCookies(req)[SESSION_COOKIE];
  const token = fromCookie || req.get('x-token');
  if (!fromCookie && token) res.set('Deprecation', 'true'); // old page still sending the header: works this release only
  // a write made with the cookie must prove it came from a MediCore page (CSRF)
  if (fromCookie && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-csrf') !== csrfFor(fromCookie))
    return res.status(403).json({ error: 'Security check failed. Reload the page and try again.', code: 'csrf' });
  const s = token && R.get('SELECT * FROM sessions WHERE token=?', D.tokenHash(token));
  let u = s && R.get('SELECT * FROM users WHERE id=? AND active=1', s.user_id);
  // sign-ins last 30 days (7 for Pentarch superadmin), then the person enters their PIN again
  if (u && Date.now() - new Date(s.created_at) > (u.role === 'superadmin' ? 7 : 30) * 864e5) { R.run('DELETE FROM sessions WHERE token=?', D.tokenHash(token)); u = null; }
  if (!u) {
    if (full === '/api/onboard' && !CLOUD && !R.get('SELECT id FROM orgs LIMIT 1')) return next(); // very first facility
    return res.status(401).json({ error: 'Please sign in again' });
  }
  req.user = u;
  const wanted = Number(req.get('x-branch')) || null;
  let b = wanted ? R.get('SELECT * FROM branches WHERE id=?', wanted) : null;
  if (b && u.role !== 'superadmin' && (b.org_id !== u.org_id || (u.branch_id && u.branch_id !== b.id))) b = null;
  if (!b && u.role !== 'superadmin') b = R.get('SELECT * FROM branches WHERE ' + (u.branch_id ? 'id=?' : 'org_id=? ORDER BY id'), u.branch_id || u.org_id);
  if (b) { req.branch = b; D.use(b.id); }
  if (!b && !(full.startsWith('/api/org') || full.startsWith('/api/admin') || NO_BRANCH.includes(full))) return res.status(400).json({ error: 'Choose a facility first' });
  next();
});
const adminOnly = (req, res, next) => ['admin', 'superadmin'].includes(req.user.role) ? next() : res.status(403).json({ error: 'Only an administrator can do this' });
const superOnly = (req, res, next) => req.user.role === 'superadmin' ? next() : res.status(403).json({ error: 'Pentarch super admin only' });
// ---------- role checks on the server for every write and every clinical read ----------
// The menu hides pages by role, but that is only convenience: these rules are what actually stop a cashier
// writing a diagnosis or a receptionist changing stock. Administrators pass every rule.
const ROLE_NAMES = { admin: 'Administrator', reception: 'Reception', nurse: 'Nurse / midwife', clinician: 'Clinician', lab: 'Lab technician', pharmacist: 'Pharmacist', cashier: 'Cashier' };
const STAFF_ROLES = Object.keys(ROLE_NAMES);
const CLIN = ['clinician'], CARE = ['clinician', 'nurse'], LABR = ['lab', 'clinician'], STOCK = ['pharmacist'];
const TILL = ['cashier', 'reception', 'pharmacist'], FRONT = ['reception', 'nurse', 'clinician', 'pharmacist'];
const RULES = [
  ['GET', /^\/patients\/\d+$/, ['reception', 'nurse', 'clinician', 'lab', 'pharmacist']],
  ['POST', /^\/patients$/, FRONT], ['PUT', /^\/patients\/\d+$/, FRONT],
  ['POST', /^\/visits$/, FRONT],
  ['POST', /^\/visits\/\d+\/vitals$/, CARE],
  ['POST', /^\/visits\/\d+\/(note|lab-orders|imaging-orders|prescriptions|admit)$/, CLIN],
  ['POST', /^\/visits\/\d+\/procedures$/, CARE],
  ['DELETE', /^\/prescriptions\/\d+$/, ['clinician', 'pharmacist']],
  ['POST', /^\/referrals$/, ['clinician', 'nurse', 'reception']],
  ['GET', /^\/lab\/orders/, ['lab', 'clinician', 'nurse']],
  ['POST', /^\/lab\/orders\/\d+\/collect$/, ['lab', 'nurse', 'clinician']],
  ['POST', /^\/lab\/orders\/\d+\/(result|validate)$/, LABR],
  ['POST', /^\/imaging\/orders\/\d+\/report$/, LABR],
  ['POST', /^\/items(\/\d+(\/(image|barcode))?)?$/, STOCK], ['PUT', /^\/items\/\d+$/, STOCK], ['DELETE', /^\/items\/\d+\/image$/, STOCK],
  ['POST', /^\/stock\//, STOCK], ['POST', /^\/purchase-orders/, STOCK], ['POST', /^\/transfers/, STOCK],
  ['POST', /^\/stock-counts/, STOCK],
  ['POST', /^\/pharmacy\/dispense\/\d+$/, ['pharmacist', 'nurse', 'clinician']],
  ['GET', /^\/controlled-register$/, ['pharmacist', 'clinician']],
  ['POST', /^\/pos\/sale$/, ['pharmacist', 'cashier']],
  ['POST', /^\/web-orders\/\d+\/status$/, ['pharmacist', 'cashier']],
  ['POST', /^\/bills\/\d+\//, TILL], ['DELETE', /^\/bills\/\d+\/lines\/\d+$/, TILL],
  ['POST', /^\/mpesa\//, TILL], ['POST', /^\/claims\/(\d+|batch)$/, TILL],
  ['POST', /^\/customers/, TILL], ['POST', /^\/expenses$/, ['cashier', 'pharmacist', 'reception']],
  ['POST', /^\/admissions\/\d+\/(note|med|partograph|transfer)$/, CARE],
  ['POST', /^\/admissions\/\d+\/discharge$/, CLIN],
  ['POST', /^\/wards\/charge$/, ['nurse', 'clinician', 'cashier']],
  ['POST', /^\/pregnancies/, CARE],
  ['POST', /^\/appointments/, ['reception', 'nurse', 'clinician', 'pharmacist']],
  ['GET', /^\/reports\//, ['clinician', 'pharmacist', 'cashier']],
];
app.use('/api', (req, res, next) => {
  const u = req.user;
  if (!u || ['admin', 'superadmin'].includes(u.role)) return next();
  const rule = RULES.find(([m, re]) => m === req.method && re.test(req.path));
  if (!rule) return next();
  // in a pharmacy the pharmacist also does the consultation, triage and lab requests
  const mine = [u.role, ...(u.role === 'pharmacist' && cfg().type === 'pharmacy' ? ['clinician', 'nurse'] : [])];
  if (rule[2].some(r => mine.includes(r))) return next();
  res.status(403).json({ error: `Your role (${ROLE_NAMES[u.role] || u.role}) cannot do this. Ask an administrator if you need access.` });
});
Object.assign(H, { R, wrap, fail, now, adminOnly });
const LIC = require('./licence')(app, H);

function profile(u) {
  const branches = u.role === 'superadmin' ? R.all('SELECT * FROM branches ORDER BY org_id, id')
    : u.branch_id ? R.all('SELECT * FROM branches WHERE id=?', u.branch_id) : R.all('SELECT * FROM branches WHERE org_id=? ORDER BY id', u.org_id);
  return { user: { id: u.id, name: u.name, username: u.username, role: u.role, org_id: u.org_id, branch_id: u.branch_id, mfa: !!u.totp_on },
    org: u.org_id ? R.get('SELECT * FROM orgs WHERE id=?', u.org_id) : null, branches };
}
// Sessions travel in an HttpOnly, SameSite=Strict cookie, so page scripts can never read the token.
// Writes made with the cookie must also carry x-csrf: a value derived from the session token and given to the page in a
// readable cookie (mc_csrf). Another site can neither read it nor send the session cookie (SameSite=Strict).
// Transition (this release only): the token is still returned in the sign-in response and the old x-token header is
// accepted, so browsers still running the previous MediCore page keep working until they reload. Remove in 2.4.
const SESSION_COOKIE = 'mc_session', CSRF_COOKIE = 'mc_csrf';
const csrfFor = token => crypto.createHash('sha256').update('csrf:' + token).digest('hex').slice(0, 40);
const readCookies = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(c => c.trim()).filter(Boolean)
  .map(c => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));
function setSessionCookies(req, res, token, days = 30) {
  const tail = `; SameSite=Strict; Path=/; Max-Age=${days * 86400}${req.secure ? '; Secure' : ''}`;
  res.append('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly${tail}`);
  res.append('Set-Cookie', `${CSRF_COOKIE}=${csrfFor(token)}${tail}`);
}
function clearSessionCookies(req, res) {
  for (const c of [SESSION_COOKIE, CSRF_COOKIE]) res.append('Set-Cookie', `${c}=; Path=/; Max-Age=0; SameSite=Strict${c === SESSION_COOKIE ? '; HttpOnly' : ''}`);
}
function sessionFor(u, req, res) {
  const token = crypto.randomBytes(24).toString('hex');
  R.run('INSERT INTO sessions(token,user_id,created_at) VALUES(?,?,?)', D.tokenHash(token), u.id, now());
  if (res) setSessionCookies(req, res, token, u.role === 'superadmin' ? 7 : 30);
  return { token, ...profile(u) };
}
const requestToken = req => readCookies(req)[SESSION_COOKIE] || req.get('x-token') || null;
const slug = s => (s || 'facility').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ')[0].slice(0, 12) || 'facility';
function uniqueUsername(base) { let u = base, i = 2; while (R.get('SELECT id FROM users WHERE username=?', u)) u = base + i++; return u; }

const VERSION = require('../package.json').version;
const BOOTED = now();
app.get('/api/health', (req, res) => res.json({ ok: true, time: now(), version: VERSION, booted: BOOTED }));
app.get('/api/bootstrap', wrap(() => ({
  hasOrgs: CLOUD || !!R.get('SELECT id FROM orgs LIMIT 1'), cloud: CLOUD,
  types: Object.fromEntries(Object.entries(D.TYPES).map(([k, v]) => [k, { label: v.label, sample: v.sample, defaults: v.defaults }])),
  lan: lanAddresses(), version: VERSION,
})));
app.get('/api/login-users', wrap(() => {
  const orgs = CLOUD ? [] : R.all('SELECT * FROM orgs');
  if (orgs.length !== 1) return { org: null, users: [] };
  return { org: orgs[0], users: R.all("SELECT id,name,username,role FROM users WHERE org_id=? AND active=1 ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, id", orgs[0].id) };
}));
app.post('/api/login', wrap((req, res) => {
  const name = String(req.body.username || '').trim().toLowerCase(), keys = ['u:' + name, 'ip:' + req.ip];
  G.check(keys);
  const u = R.get('SELECT * FROM users WHERE username=? AND active=1', name);
  // sign-ins and wrong PINs go into the facility's audit trail, so the owner sees who came in and any guessing
  const logAuth = (usr, action) => { try { const br = usr.branch_id || R.get('SELECT id FROM branches WHERE org_id=? ORDER BY id LIMIT 1', usr.org_id)?.id; if (br) D.auditInsert(D.openBranch(br), usr.name, action, 'sign-in', usr.id, now()); } catch {} };
  if (!u || !D.verifyPin(u.pin_hash, req.body.pin)) { G.failed(keys); if (u) logAuth(u, `wrong PIN from ${req.ip}`); fail('Wrong username or PIN', 401); }
  // second step for accounts that switched on an authenticator app (strongly advised for administrators)
  if (u.totp_on) {
    if (!req.body.code) return res401mfa();
    const step = G.totpCheck(u.totp_secret, req.body.code);
    if (step == null || (u.totp_last && step <= u.totp_last)) { G.failed(keys); logAuth(u, `wrong authenticator code from ${req.ip}`); fail('That authenticator code is wrong or already used. Enter the current 6-digit code.', 401); }
    R.run('UPDATE users SET totp_last=? WHERE id=?', step, u.id);
  }
  G.passed(keys);
  if (u.role !== 'superadmin') logAuth(u, `signed in from ${req.ip}${u.totp_on ? ' (two-step)' : ''}`);
  if (G.isLegacy(u.pin_hash)) R.run('UPDATE users SET pin_hash=? WHERE id=?', D.hashPin(String(req.body.pin)), u.id); // upgrade older PIN hashes on sign-in
  return sessionFor(u, req, res);
}));
// ---------- two-step sign-in (authenticator app) for the signed-in user ----------
app.post('/api/me/mfa/setup', wrap(req => {
  if (req.user.totp_on) fail('Two-step sign-in is already on. Switch it off first to set up a new phone.');
  const secret = G.newSecret();
  R.run('UPDATE users SET totp_secret=?, totp_on=0 WHERE id=?', secret, req.user.id);
  const label = encodeURIComponent(`MediCore:${req.user.username}`);
  return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('Pentarch MediCore')}&algorithm=SHA1&digits=6&period=30` };
}));
app.post('/api/me/mfa/enable', wrap(req => {
  const u = R.get('SELECT * FROM users WHERE id=?', req.user.id);
  const step = G.totpCheck(u.totp_secret, req.body.code);
  if (step == null) fail('That code does not match. Check the phone clock is right and enter the code showing now.');
  R.run('UPDATE users SET totp_on=1, totp_last=? WHERE id=?', step, u.id);
  audit(req, 'two-step sign-in switched on', 'user', u.id);
  return { ok: true };
}));
app.post('/api/me/mfa/disable', wrap(req => {
  const u = R.get('SELECT * FROM users WHERE id=?', req.user.id);
  if (!D.verifyPin(u.pin_hash, req.body.pin)) fail('Enter your PIN to switch two-step sign-in off', 403);
  R.run('UPDATE users SET totp_on=0, totp_secret=NULL, totp_last=NULL WHERE id=?', u.id);
  audit(req, 'two-step sign-in switched off', 'user', u.id);
  return { ok: true };
}));
app.post('/api/logout', wrap((req, res) => { const t = requestToken(req); if (t) R.run('DELETE FROM sessions WHERE token=?', D.tokenHash(t)); clearSessionCookies(req, res); return { ok: true }; }));
app.get('/api/me', wrap(req => profile(req.user)));
app.post('/api/me/pin', wrap(req => {
  const { old_pin, new_pin } = req.body;
  G.check(['u:' + req.user.username]);
  if (!D.verifyPin(req.user.pin_hash, old_pin)) { G.failed(['u:' + req.user.username]); fail('Current PIN is wrong'); }
  if (!/^\d{4,8}$/.test(String(new_pin))) fail('PIN must be 4 to 8 digits');
  R.run('UPDATE users SET pin_hash=? WHERE id=?', D.hashPin(String(new_pin)), req.user.id);
  R.run('DELETE FROM sessions WHERE user_id=? AND token!=?', req.user.id, D.tokenHash(requestToken(req))); // sign out other devices
  return { ok: true };
}));

// ---------- onboarding: new organisation and its first branch ----------
const SAMPLE_STAFF = [
  ['Mary Wairimu', 'reception', 'reception'], ['Nurse Jane Akinyi', 'nurse', 'nurse'], ['Dr. Peter Maina', 'doctor', 'clinician'],
  ['Lab Tech Samuel Kibet', 'lab', 'lab'], ['Pharm. Lucy Njeri', 'pharmacist', 'pharmacist'], ['Cashier Tom Odhiambo', 'cashier', 'cashier'],
];
function createBranch(orgId, b, sample) {
  const t = D.TYPES[b.type] || D.TYPES.pharmacy;
  const c = { ...t.defaults, ...(b.options || {}), facility_name: b.name, phone: b.phone, email: b.email, location: b.location, currency: 'KES', created_at: now() };
  const id = R.run('INSERT INTO branches(org_id,name,type,db_file,sample,created_at) VALUES(?,?,?,?,?,?)', orgId, b.name, c.type, '', sample ? 1 : 0, now()).lastInsertRowid;
  D.createBranchDb(id, c, sample);
  return id;
}
app.post('/api/onboard', wrap((req, res) => {
  const b = req.body;
  // only the very first set-up on this computer, or Pentarch, may create a new organisation
  if (req.user && req.user.role !== 'superadmin') fail('Only Pentarch can add a new organisation. To add a branch, use Branches.', 403);
  if (!b.facility_name?.trim() || !b.owner_name?.trim() || !b.phone) fail('Facility name, your name and phone are required');
  if (!PHONE.test(String(b.phone).replace(/\s/g, ''))) fail('Enter a valid Kenyan phone number, e.g. 0712 345 678');
  if (!/^\d{4,8}$/.test(String(b.admin_pin || ''))) fail('Choose a PIN of 4 to 8 digits');
  if (!D.TYPES[b.type]) fail('Choose the type of facility');
  const orgId = R.run('INSERT INTO orgs(name,owner_name,phone,email,location,created_at) VALUES(?,?,?,?,?,?)',
    b.org_name || b.facility_name, b.owner_name, b.phone, b.email, b.location, now()).lastInsertRowid;
  const branchId = createBranch(orgId, { name: b.facility_name.trim(), type: b.type, phone: b.phone, email: b.email, location: b.location, options: b.options }, !!b.sample);
  H.startTrial(orgId);
  const base = slug(b.facility_name);
  const adminUser = uniqueUsername(String(b.admin_username || base).trim().toLowerCase().replace(/\s+/g, ''));
  const adminId = R.run('INSERT INTO users(org_id,branch_id,name,username,pin_hash,role,created_at) VALUES(?,NULL,?,?,?,?,?)',
    orgId, b.owner_name.trim(), adminUser, D.hashPin(String(b.admin_pin)), 'admin', now()).lastInsertRowid;
  if (b.sample) {
    const staff = [...SAMPLE_STAFF];
    if (b.type !== 'pharmacy' && (b.options?.maternity ?? D.TYPES[b.type].defaults.maternity)) staff.push(['Midwife Rose Chebet', 'midwife', 'nurse']);
    for (const [n, r, role] of staff) {
      if (b.type === 'pharmacy' && r === 'nurse') continue;
      R.run('INSERT INTO users(org_id,branch_id,name,username,pin_hash,role,created_at) VALUES(?,NULL,?,?,?,?,?)', orgId, n, uniqueUsername(`${base}.${r}`), D.hashPin('1234'), role, now());
    }
  }
  if (req.user?.role === 'superadmin') return { ok: true, org_id: orgId, branch_id: branchId, admin_username: adminUser };
  return { ...sessionFor(R.get('SELECT * FROM users WHERE id=?', adminId), req, res), branch_id: branchId, admin_username: adminUser };
}));

// ---------- organisation: branches, users, unified overview ----------
app.post('/api/org/branches', adminOnly, wrap(req => {
  const b = req.body;
  const orgId = req.user.role === 'superadmin' ? Number(b.org_id) : req.user.org_id;
  const org = R.get('SELECT * FROM orgs WHERE id=?', orgId);
  if (!org) fail('Organisation not found');
  if (!b.name?.trim()) fail('Branch name is required');
  if (!D.TYPES[b.type]) fail('Choose the type of facility');
  // names identify branches in backups and reports, so each must be unique within the organisation
  if (R.get('SELECT id FROM branches WHERE org_id=? AND lower(trim(name))=lower(trim(?))', orgId, b.name)) fail(`There is already a branch called "${b.name.trim()}". Give this one its own name, e.g. with the town.`);
  const id = createBranch(orgId, { name: b.name.trim(), type: b.type, phone: b.phone || org.phone, email: org.email, location: b.location || org.location, options: b.options }, !!b.sample);
  return { id, ...profile(req.user) };
}));
const orgOf = req => req.user.role === 'superadmin' ? (Number(req.query.org) || req.branch?.org_id) : req.user.org_id;
app.get('/api/org/users', adminOnly, wrap(req => R.all('SELECT id,name,username,role,branch_id,active,COALESCE(totp_on,0) mfa FROM users WHERE org_id=? ORDER BY id', orgOf(req))));
app.post('/api/org/users', adminOnly, wrap(req => {
  const b = req.body;
  const username = String(b.username || '').toLowerCase().trim().replace(/\s+/g, '');
  if (!b.name || !username || !/^\d{4,8}$/.test(String(b.pin || ''))) fail('Name, username and a 4–8 digit PIN are required');
  if (!STAFF_ROLES.includes(b.role || 'reception')) fail('Choose a valid role');
  if (b.branch_id && !R.get('SELECT id FROM branches WHERE id=? AND org_id=?', b.branch_id, orgOf(req))) fail('Choose a branch of this organisation');
  if (R.get('SELECT id FROM users WHERE username=?', username)) fail('That username is taken');
  R.run('INSERT INTO users(org_id,branch_id,name,username,pin_hash,role,created_at) VALUES(?,?,?,?,?,?,?)', orgOf(req), b.branch_id || null, b.name, username, D.hashPin(String(b.pin)), b.role || 'reception', now());
  return { ok: true };
}));
app.put('/api/org/users/:id', adminOnly, wrap(req => {
  const b = req.body;
  const u = R.get('SELECT * FROM users WHERE id=?', req.params.id);
  if (!u || (req.user.role !== 'superadmin' && u.org_id !== req.user.org_id)) fail('User not found', 404);
  if (u.id === req.user.id && b.active === 0) fail('You cannot deactivate yourself');
  if (u.role === 'superadmin' || (b.role !== undefined && !STAFF_ROLES.includes(b.role))) fail('Choose a valid role');
  if (b.branch_id && !R.get('SELECT id FROM branches WHERE id=? AND org_id=?', b.branch_id, u.org_id)) fail('Choose a branch of this organisation');
  if (u.role === 'admin' && (b.role && b.role !== 'admin' || b.active === 0) && R.get("SELECT COUNT(*) c FROM users WHERE org_id=? AND role='admin' AND active=1", u.org_id).c <= 1) fail('Keep at least one active administrator');
  R.run('UPDATE users SET name=?, role=?, branch_id=?, active=? WHERE id=?', b.name ?? u.name, b.role ?? u.role, b.branch_id === undefined ? u.branch_id : b.branch_id || null, b.active ?? u.active, u.id);
  if (b.reset_mfa) { R.run('UPDATE users SET totp_on=0, totp_secret=NULL, totp_last=NULL WHERE id=?', u.id); R.run('DELETE FROM sessions WHERE user_id=?', u.id); audit(req, `two-step sign-in reset for ${u.username}`, 'user', u.id); }
  if (b.pin) { if (!/^\d{4,8}$/.test(String(b.pin))) fail('PIN must be 4 to 8 digits'); R.run('UPDATE users SET pin_hash=? WHERE id=?', D.hashPin(String(b.pin)), u.id); R.run('DELETE FROM sessions WHERE user_id=?', u.id); G.passed(['u:' + u.username]); }
  return { ok: true };
}));

function branchStats(b) {
  D.use(b.id);
  const c = getConfig() || {};
  const t = today();
  const rev = d => get('SELECT COALESCE(SUM(amount),0) a FROM payments WHERE substr(created_at,1,10)=?', d).a;
  const days = [];
  for (let i = 6; i >= 0; i--) { const d = D.addDays(now(), -i); days.push({ date: d, amount: rev(d) }); }
  const items = itemsWithStock();
  return {
    id: b.id, org_id: b.org_id, name: b.name, type: c.type, color: c.color, sample: b.sample, location: c.location, created_at: b.created_at,
    revenueToday: rev(t), revenue7: days.reduce((a, x) => a + x.amount, 0),
    revenue30: get('SELECT COALESCE(SUM(amount),0) a FROM payments WHERE created_at>=?', D.addDays(now(), -29)).a,
    days, patients: get('SELECT COUNT(*) c FROM patients').c,
    visitsToday: get('SELECT COUNT(*) c FROM visits WHERE substr(created_at,1,10)=?', t).c,
    inQueue: get("SELECT COUNT(*) c FROM visits WHERE status NOT IN ('closed','admitted') AND type!='IPD'").c,
    lowStock: items.filter(i => i.stock <= i.reorder_level && i.category !== 'reagent').length,
    stockValue: items.reduce((a, i) => a + i.stock * (i.cost || 0), 0),
    openBalance: all("SELECT id FROM bills WHERE status IN ('open','credit')").reduce((a, x) => a + billTotals(x.id).balance, 0),
    beds: c.admissions ? { total: get('SELECT COUNT(*) c FROM beds').c, occupied: get("SELECT COUNT(*) c FROM admissions WHERE status='admitted'").c } : null,
  };
}
app.get('/api/org/overview', wrap(req => {
  const orgId = orgOf(req);
  const list = req.user.branch_id ? R.all('SELECT * FROM branches WHERE id=?', req.user.branch_id) : R.all('SELECT * FROM branches WHERE org_id=? ORDER BY id', orgId);
  const stats = list.map(branchStats);
  if (req.branch) D.use(req.branch.id);
  return { org: R.get('SELECT * FROM orgs WHERE id=?', orgId), branches: stats };
}));
app.get('/api/admin/orgs', superOnly, wrap(req => {
  const orgs = R.all('SELECT * FROM orgs ORDER BY id DESC');
  for (const o of orgs) {
    o.branches = R.all('SELECT * FROM branches WHERE org_id=? ORDER BY id', o.id).map(branchStats);
    o.users = R.get('SELECT COUNT(*) c FROM users WHERE org_id=?', o.id).c;
    o.admin = R.get("SELECT username FROM users WHERE org_id=? AND role='admin' ORDER BY id LIMIT 1", o.id)?.username;
    o.licence = H.licenceState(o.id);
  }
  if (req.branch) D.use(req.branch.id);
  return orgs;
}));
app.delete('/api/admin/orgs/:id', superOnly, wrap(req => {
  const id = Number(req.params.id);
  for (const b of R.all('SELECT id FROM branches WHERE org_id=?', id)) D.dropBranch(b.id);
  R.run('DELETE FROM licences WHERE org_id=?', id);
  R.run('DELETE FROM branches WHERE org_id=?', id);
  R.run('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE org_id=?)', id);
  R.run('DELETE FROM users WHERE org_id=?', id);
  R.run('DELETE FROM orgs WHERE id=?', id);
  return { ok: true };
}));

// ================= billing core =================
function billForVisit(visitId) {
  let b = get("SELECT * FROM bills WHERE visit_id=? AND status='open' ORDER BY id DESC LIMIT 1", visitId);
  if (!b) {
    const v = get('SELECT * FROM visits WHERE id=?', visitId);
    const id = run('INSERT INTO bills(visit_id,patient_id,payer,status,created_at) VALUES(?,?,?,?,?)', visitId, v.patient_id, 'cash', 'open', now()).lastInsertRowid;
    b = get('SELECT * FROM bills WHERE id=?', id);
  }
  return b;
}
function addLine(billId, description, kind, refTable, refId, qty, unitPrice, user) {
  run('INSERT INTO bill_lines(bill_id,description,kind,ref_table,ref_id,qty,unit_price_c,amount_c,by_user,created_at) VALUES(?,?,?,?,?,?,CAST(ROUND(?*100) AS INTEGER),CAST(ROUND(?*100) AS INTEGER),?,?)',
    billId, description, kind, refTable, refId, qty, unitPrice, Math.round(qty * unitPrice * 100) / 100, user, now());
  if (refTable && refId && ['lab_orders', 'imaging_orders', 'prescriptions', 'procedures'].includes(refTable)) run(`UPDATE ${refTable} SET billed=1 WHERE id=?`, refId);
}
// automatic mode posts the charge immediately; manual mode leaves it for the cashier
function charge(visitId, description, kind, refTable, refId, qty, unitPrice, user, force = false) {
  if (cfg().billing_mode !== 'auto' && !force) return false;
  addLine(billForVisit(visitId).id, description, kind, refTable, refId, qty, unitPrice, user);
  return true;
}
function billTotals(billId) {
  // summed in whole cents, then shown in KES
  const total = get('SELECT COALESCE(SUM(amount_c),0) t FROM bill_lines WHERE bill_id=?', billId).t;
  const paid = get('SELECT COALESCE(SUM(amount_c),0) t FROM payments WHERE bill_id=?', billId).t;
  return { total: total / 100, paid: paid / 100, balance: (total - paid) / 100 };
}
const consultationService = () => get('SELECT * FROM services WHERE code=?', cfg().type === 'pharmacy' ? 'PCONS' : 'CONS');
function unbilledFor(visitId) {
  if (!visitId) return [];
  const out = [];
  for (const r of all(`SELECT lo.id, t.name, t.price FROM lab_orders lo JOIN lab_tests t ON t.id=lo.test_id WHERE lo.visit_id=? AND lo.billed=0 AND lo.mode='inhouse'`, visitId))
    out.push({ description: r.name, kind: 'lab', ref_table: 'lab_orders', ref_id: r.id, qty: 1, unit_price: r.price });
  for (const r of all(`SELECT io.id, s.name, s.price FROM imaging_orders io JOIN imaging_studies s ON s.id=io.study_id WHERE io.visit_id=? AND io.billed=0 AND io.mode='inhouse'`, visitId))
    out.push({ description: r.name, kind: 'imaging', ref_table: 'imaging_orders', ref_id: r.id, qty: 1, unit_price: r.price });
  for (const r of all(`SELECT p.id, i.name, i.price, p.qty FROM prescriptions p JOIN items i ON i.id=p.item_id WHERE p.visit_id=? AND p.billed=0 AND p.status='dispensed'`, visitId))
    out.push({ description: r.name, kind: 'drug', ref_table: 'prescriptions', ref_id: r.id, qty: r.qty, unit_price: r.price });
  for (const r of all(`SELECT p.id, s.name, s.price FROM procedures p JOIN services s ON s.id=p.service_id WHERE p.visit_id=? AND p.billed=0`, visitId))
    out.push({ description: r.name, kind: 'procedure', ref_table: 'procedures', ref_id: r.id, qty: 1, unit_price: r.price });
  const hasNote = get('SELECT id FROM notes WHERE visit_id=? LIMIT 1', visitId);
  const bill = get('SELECT id FROM bills WHERE visit_id=? ORDER BY id DESC LIMIT 1', visitId);
  const consBilled = bill && get("SELECT id FROM bill_lines WHERE bill_id=? AND kind='consultation'", bill.id);
  const s = consultationService();
  if (hasNote && !consBilled && s && s.price > 0) out.push({ description: s.name, kind: 'consultation', ref_table: 'services', ref_id: s.id, qty: 1, unit_price: s.price });
  return out;
}
function closeBillIfSettled(billId) {
  const b = get('SELECT * FROM bills WHERE id=?', billId);
  const t = billTotals(billId);
  if (t.total > 0 && t.balance <= 0 && b.status === 'open') {
    run("UPDATE bills SET status='paid', receipt_no=?, closed_at=? WHERE id=?", 'RCT' + pad(billId), now(), billId);
    if (b.visit_id) {
      const v = get('SELECT * FROM visits WHERE id=?', b.visit_id);
      if (v && v.status !== 'admitted' && (cfg().auto_checkout || v.status === 'billing')) run("UPDATE visits SET status='closed', closed_at=? WHERE id=?", now(), b.visit_id);
    }
    return true;
  }
  return false;
}

// ================= stock core: base units; a pack holds pack_size units =================
const stockOf = itemId => get('SELECT COALESCE(SUM(qty),0) q FROM batches WHERE item_id=? AND expiry>=?', itemId, today()).q;
const plural = (w, n) => n === 1 ? w : /(x|s|ch|sh)$/.test(w) ? w + 'es' : w + 's';
function fmtQty(it, q) {
  q = Math.round(q);
  if (!it.pack_size || it.pack_size <= 1) return `${q} ${plural(it.unit, q)}`;
  const p = Math.floor(q / it.pack_size), l = q % it.pack_size;
  return [p && `${p} ${plural(it.pack_name, p)}`, l && `${l} ${plural(it.unit, l)}`].filter(Boolean).join(' + ') || `0 ${plural(it.unit, 0)}`;
}
// first-expiry-first-out across unexpired batches
function deduct(itemId, qty, type, ref, user) {
  const item = get('SELECT * FROM items WHERE id=?', itemId);
  const have = stockOf(itemId);
  if (have < qty) fail(`Not enough stock for ${item.name}: have ${fmtQty(item, have)}, need ${fmtQty(item, qty)}`);
  let left = qty;
  for (const b of all('SELECT * FROM batches WHERE item_id=? AND qty>0 AND expiry>=? ORDER BY expiry, id', itemId, today())) {
    if (left <= 0) break;
    const take = Math.min(left, b.qty);
    run('UPDATE batches SET qty=qty-? WHERE id=?', take, b.id);
    run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', itemId, b.id, -take, type, ref, user, now());
    left -= take;
  }
}
function itemsWithStock() {
  return all(`SELECT i.*, (SELECT COALESCE(SUM(qty),0) FROM batches b WHERE b.item_id=i.id AND b.expiry>=?) stock,
    (SELECT MIN(expiry) FROM batches b WHERE b.item_id=i.id AND b.qty>0 AND b.expiry>=?) next_expiry,
    (SELECT COALESCE(SUM(qty),0) FROM batches b WHERE b.item_id=i.id AND b.expiry<? AND b.qty>0) expired_qty
    FROM items i WHERE i.active=1 ORDER BY i.name`, today(), today(), today());
}
const withText = i => ({ ...i, stock_text: fmtQty(i, i.stock) });

// ================= labs =================
function flagFor(test, value, text, sex) {
  if (test.kind === 'numeric') {
    const v = Number(value);
    if (Number.isNaN(v)) return null;
    const lo = sex === 'F' && test.ref_low_f != null ? test.ref_low_f : test.ref_low;
    const hi = sex === 'F' && test.ref_high_f != null ? test.ref_high_f : test.ref_high;
    if (test.crit_low != null && v < test.crit_low) return 'LL';
    if (test.crit_high != null && v > test.crit_high) return 'HH';
    if (lo != null && v < lo) return 'L';
    if (hi != null && v > hi) return 'H';
    return 'N';
  }
  if (test.abnormal_text && text && String(text).toLowerCase().startsWith(test.abnormal_text.toLowerCase())) return 'A';
  return 'N';
}
const SEXREF = `CASE WHEN p.sex='F' AND t.ref_low_f IS NOT NULL THEN t.ref_low_f ELSE t.ref_low END ref_low,
  CASE WHEN p.sex='F' AND t.ref_high_f IS NOT NULL THEN t.ref_high_f ELSE t.ref_high END ref_high`;

// ================= config =================
app.get('/api/config', wrap(req => ({ config: getConfig(), branch: req.branch, types: D.TYPES, lan: CLOUD ? [] : lanAddresses(), cloud: CLOUD, public_url: process.env.PUBLIC_URL || null })));
app.put('/api/config', adminOnly, wrap(req => {
  const { user, reload, ...body } = req.body;
  const old = cfg();
  const c = { ...old, ...body };
  if (!c.facility_name?.trim()) fail('Facility name is required');
  if (body.type && body.type !== old.type) {
    // switching type keeps all patients, stock and history; only switches modules on or off
    const t = D.TYPES[body.type];
    for (const k of ['admissions', 'maternity', 'theatre', 'lab', 'imaging']) if (body[k] === undefined) c[k] = t.defaults[k];
    if (c.admissions && !c.beds) c.beds = t.defaults.beds || 20;
  }
  D.setConfig(c);
  D.ensureStructure(c);
  audit(req, 'update', 'settings', 0);
  return { config: c };
}));
app.post('/api/branch/clear-sample', adminOnly, wrap(req => {
  if (req.body.confirm !== 'DELETE') fail('Type DELETE to confirm');
  D.clearSample({ zeroStock: req.body.zero_stock !== false });
  // the demo staff all share PIN 1234: once the facility goes live those accounts must not open real records
  const names = SAMPLE_STAFF.map(x => x[0]).concat('Midwife Rose Chebet');
  let off = 0;
  for (const u of R.all(`SELECT * FROM users WHERE org_id=? AND active=1 AND role!='admin' AND name IN (${names.map(() => '?').join(',')})`, orgOf(req), ...names))
    if (D.verifyPin(u.pin_hash, '1234')) { R.run('UPDATE users SET active=0 WHERE id=?', u.id); R.run('DELETE FROM sessions WHERE user_id=?', u.id); off++; }
  audit(req, `clear-sample-data (${off} demo staff sign-ins switched off)`, 'branch', req.branch.id);
  return { ok: true, demo_staff_disabled: off };
}));

// ---------- dashboard ----------
const PRIORITY = "CASE v.triage_level WHEN 'emergency' THEN 0 WHEN 'priority' THEN 1 ELSE 2 END";
app.get('/api/dashboard', wrap(() => {
  const t = today();
  const c = cfg();
  const queue = all(`SELECT v.*, p.first_name||' '||p.last_name name, p.mrn, p.sex, p.dob FROM visits v JOIN patients p ON p.id=v.patient_id
    WHERE v.status NOT IN ('closed','admitted') AND v.type!='IPD' ORDER BY ${PRIORITY}, v.created_at`);
  const pay = all('SELECT method, SUM(amount) amt FROM payments WHERE substr(created_at,1,10)=? GROUP BY method', t);
  const days = [];
  for (let i = 6; i >= 0; i--) { const d = D.addDays(now(), -i); days.push({ date: d, amount: get('SELECT COALESCE(SUM(amount),0) a FROM payments WHERE substr(created_at,1,10)=?', d).a }); }
  const items = itemsWithStock();
  const low = items.filter(i => i.stock <= i.reorder_level && i.category !== 'reagent').map(withText);
  const openBills = all("SELECT id FROM bills WHERE status='open'").map(b => billTotals(b.id));
  return {
    queue, revenueToday: pay.reduce((a, r) => a + r.amt, 0), payToday: pay, days,
    visitsToday: get('SELECT COUNT(*) c FROM visits WHERE substr(created_at,1,10)=?', t).c,
    totalPatients: get('SELECT COUNT(*) c FROM patients').c,
    lowStock: low.slice(0, 8), lowStockCount: low.length,
    expiring: all('SELECT b.*, i.name FROM batches b JOIN items i ON i.id=b.item_id WHERE b.qty>0 AND b.expiry<=? ORDER BY b.expiry LIMIT 8', D.addDays(now(), 90)),
    critical: all(`SELECT lo.*, t.name test, t.unit, p.first_name||' '||p.last_name name, p.id pid FROM lab_orders lo JOIN lab_tests t ON t.id=lo.test_id
      JOIN patients p ON p.id=lo.patient_id WHERE lo.flag IN ('LL','HH','A','H','L') AND lo.resulted_at>=? ORDER BY lo.resulted_at DESC LIMIT 8`, D.addDays(now(), -3)),
    pendingLab: get("SELECT COUNT(*) c FROM lab_orders WHERE status IN ('ordered','collected')").c,
    openBills: openBills.filter(b => b.total > 0).length, openBalance: openBills.reduce((a, b) => a + b.balance, 0),
    topDx: all('SELECT diagnosis, COUNT(*) n FROM notes WHERE created_at>=? AND diagnosis IS NOT NULL GROUP BY diagnosis ORDER BY n DESC LIMIT 6', D.addDays(now(), -60)),
    beds: c.admissions ? { total: get('SELECT COUNT(*) c FROM beds').c, occupied: get("SELECT COUNT(*) c FROM admissions WHERE status='admitted'").c } : null,
    appointmentsToday: all("SELECT * FROM appointments WHERE date=? AND status='booked' ORDER BY time", t),
    webOrders: get("SELECT COUNT(*) c FROM web_orders WHERE status IN ('new','awaiting_review','confirmed')").c,
    webBookings: get("SELECT COUNT(*) c FROM appointments WHERE source='web' AND status='booked'").c,
    deliveriesMonth: c.maternity ? get('SELECT COUNT(*) c FROM deliveries WHERE delivered_at>=?', D.addDays(now(), -30)).c : null,
    activePregnancies: c.maternity ? get("SELECT COUNT(*) c FROM pregnancies WHERE status='active'").c : null,
    sample: !!get('SELECT id FROM patients WHERE sample=1 LIMIT 1'),
  };
}));

// Drill-down behind each dashboard card
const who = "COALESCE(p.first_name||' '||p.last_name, b.customer_name, 'Walk-in customer')";
app.get('/api/dashboard/detail/:k', wrap(req => {
  const t = today(), k = req.params.k;
  if (k === 'revenue') {
    const day = d => get('SELECT COALESCE(SUM(amount),0) a FROM payments WHERE substr(created_at,1,10)=?', d).a;
    const week = []; for (let i = 1; i <= 7; i++) week.push(day(D.addDays(now(), -i)));
    return {
      payments: all(`SELECT pm.*, ${who} who, b.receipt_no FROM payments pm LEFT JOIN bills b ON b.id=pm.bill_id LEFT JOIN patients p ON p.id=b.patient_id
        WHERE substr(pm.created_at,1,10)=? ORDER BY pm.created_at DESC`, t),
      byMethod: all('SELECT method, COUNT(*) n, SUM(amount) amt FROM payments WHERE substr(created_at,1,10)=? GROUP BY method ORDER BY amt DESC', t),
      byKind: all("SELECT COALESCE(kind,'other') kind, SUM(amount) amt FROM bill_lines WHERE substr(created_at,1,10)=? GROUP BY kind ORDER BY amt DESC", t),
      yesterday: week[0], avg7: Math.round(week.reduce((a, b) => a + b, 0) / 7), today: day(t),
    };
  }
  if (k === 'queue') {
    const rows = all(`SELECT v.*, p.first_name||' '||p.last_name name, p.mrn, p.sex, p.dob FROM visits v JOIN patients p ON p.id=v.patient_id
      WHERE v.status NOT IN ('closed','admitted') AND v.type!='IPD' ORDER BY ${PRIORITY}, v.created_at`);
    return {
      rows, byStatus: all("SELECT status, COUNT(*) n FROM visits WHERE status NOT IN ('closed','admitted') AND type!='IPD' GROUP BY status"),
      seenToday: get("SELECT COUNT(*) c FROM visits WHERE substr(created_at,1,10)=? AND status='closed'", t).c,
      visitsToday: get('SELECT COUNT(*) c FROM visits WHERE substr(created_at,1,10)=?', t).c,
      newToday: get('SELECT COUNT(*) c FROM patients WHERE substr(created_at,1,10)=?', t).c,
    };
  }
  if (k === 'lab') {
    return {
      rows: all(`SELECT lo.*, t.name test, t.dept, t.tat, p.first_name||' '||p.last_name name, p.id pid FROM lab_orders lo JOIN lab_tests t ON t.id=lo.test_id
        JOIN patients p ON p.id=lo.patient_id WHERE lo.status IN ('ordered','collected','sent_out','resulted') ORDER BY lo.created_at`),
      byDept: all("SELECT t.dept, COUNT(*) n FROM lab_orders lo JOIN lab_tests t ON t.id=lo.test_id WHERE lo.status IN ('ordered','collected','sent_out','resulted') GROUP BY t.dept ORDER BY n DESC"),
      doneToday: get("SELECT COUNT(*) c FROM lab_orders WHERE substr(resulted_at,1,10)=?", t).c,
      abnormalToday: get("SELECT COUNT(*) c FROM lab_orders WHERE substr(resulted_at,1,10)=? AND flag IS NOT NULL AND flag!='N'", t).c,
    };
  }
  if (k === 'beds') {
    return {
      wards: all(`SELECT w.*, (SELECT COUNT(*) FROM beds WHERE ward_id=w.id) total,
        (SELECT COUNT(*) FROM admissions a JOIN beds bd ON bd.id=a.bed_id WHERE bd.ward_id=w.id AND a.status='admitted') occupied FROM wards w`),
      rows: all(`SELECT a.*, p.first_name||' '||p.last_name name, p.id pid, bd.label bed, w.name ward FROM admissions a JOIN patients p ON p.id=a.patient_id
        LEFT JOIN beds bd ON bd.id=a.bed_id LEFT JOIN wards w ON w.id=bd.ward_id WHERE a.status='admitted' ORDER BY a.admitted_at`),
      admittedToday: get('SELECT COUNT(*) c FROM admissions WHERE substr(admitted_at,1,10)=?', t).c,
      dischargedToday: get('SELECT COUNT(*) c FROM admissions WHERE substr(discharged_at,1,10)=?', t).c,
    };
  }
  if (k === 'bills') {
    const rows = all(`SELECT b.*, ${who} who FROM bills b LEFT JOIN patients p ON p.id=b.patient_id WHERE b.status IN ('open','credit') ORDER BY b.created_at`)
      .map(b => ({ ...b, ...billTotals(b.id) })).filter(b => b.balance > 0);
    return { rows, open: rows.filter(b => b.status === 'open'), credit: rows.filter(b => b.status === 'credit') };
  }
  fail('Unknown card');
}));

// ---------- patients ----------
app.get('/api/patients', wrap(req => {
  const q = `%${(req.query.q || '').trim()}%`;
  return all(`SELECT p.*, (SELECT MAX(created_at) FROM visits v WHERE v.patient_id=p.id) last_visit FROM patients p
    WHERE first_name||' '||last_name LIKE ? OR last_name||' '||first_name LIKE ? OR mrn LIKE ? OR phone LIKE ? OR national_id LIKE ? OR sha_number LIKE ?
    ORDER BY last_visit DESC NULLS LAST, p.id DESC LIMIT 300`, q, q, q, q, q, q);
}));
// Data Protection Act: the patient's choice about sharing their record beyond this facility (SHA claims, the national
// Shared Health Record, referrals) is recorded with who took it and when. Care here does not depend on it.
function setConsent(req, id, yes) {
  run('UPDATE patients SET consent_share=?, consent_at=?, consent_by=? WHERE id=?', yes ? 1 : 0, now(), userOf(req), id);
  audit(req, `consent to share records ${yes ? 'given' : 'refused'}`, 'patient', id);
}
function validatePatient(b) {
  if (!b.first_name?.trim() || !b.last_name?.trim()) fail('First and last name are required');
  if (!b.dob) fail('Date of birth is required (estimate it if unknown)');
  if (new Date(b.dob) > new Date()) fail('Date of birth cannot be in the future');
  if (b.phone && !PHONE.test(b.phone.replace(/\s/g, ''))) fail('Enter a valid Kenyan phone number, e.g. 0712 345 678');
}
app.post('/api/patients', wrap(req => {
  const b = req.body;
  validatePatient(b);
  if (b.phone) {
    const dup = get('SELECT mrn FROM patients WHERE phone=? AND lower(first_name)=lower(?) AND lower(last_name)=lower(?)', b.phone, b.first_name.trim(), b.last_name.trim());
    if (dup) fail(`This patient is already registered as ${dup.mrn}`);
  }
  if (b.national_id && get('SELECT id FROM patients WHERE national_id=?', b.national_id)) fail('A patient with this ID number is already registered. Search for them instead.');
  const id = run(`INSERT INTO patients(mrn,first_name,last_name,sex,dob,phone,national_id,sha_number,county,allergies,chronic,next_of_kin,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, D.nextMrn(), b.first_name.trim(), b.last_name.trim(), b.sex || 'F', b.dob, b.phone, b.national_id, b.sha_number,
    b.county, b.allergies, b.chronic, b.next_of_kin, now()).lastInsertRowid;
  if (b.consent_share !== undefined) setConsent(req, id, b.consent_share);
  audit(req, 'create', 'patient', id);
  return get('SELECT * FROM patients WHERE id=?', id);
}));
app.put('/api/patients/:id', wrap(req => {
  const b = req.body;
  validatePatient(b);
  run(`UPDATE patients SET first_name=?,last_name=?,sex=?,dob=?,phone=?,national_id=?,sha_number=?,county=?,allergies=?,chronic=?,next_of_kin=? WHERE id=?`,
    b.first_name.trim(), b.last_name.trim(), b.sex, b.dob, b.phone, b.national_id, b.sha_number, b.county, b.allergies, b.chronic, b.next_of_kin, req.params.id);
  if (b.consent_share !== undefined && (b.consent_share ? 1 : 0) !== (get('SELECT consent_share FROM patients WHERE id=?', req.params.id)?.consent_share ?? -1)) setConsent(req, req.params.id, b.consent_share);
  audit(req, 'update', 'patient', req.params.id);
  return get('SELECT * FROM patients WHERE id=?', req.params.id);
}));
app.get('/api/patients/:id', wrap(req => {
  const id = req.params.id;
  const p = get('SELECT * FROM patients WHERE id=?', id);
  if (!p) fail('Patient not found', 404);
  audit(req, 'view', 'patient', id);
  const pregnancies = all('SELECT * FROM pregnancies WHERE patient_id=? ORDER BY id DESC', id);
  for (const pr of pregnancies) { pr.anc = all('SELECT * FROM anc_visits WHERE pregnancy_id=? ORDER BY gest_weeks', pr.id); pr.delivery = get('SELECT * FROM deliveries WHERE pregnancy_id=?', pr.id); }
  return {
    patient: p,
    visits: all(`SELECT v.*, (SELECT diagnosis FROM notes n WHERE n.visit_id=v.id ORDER BY id DESC LIMIT 1) diagnosis FROM visits v WHERE patient_id=? ORDER BY created_at DESC`, id),
    vitals: all('SELECT * FROM vitals WHERE patient_id=? ORDER BY created_at', id),
    notes: all('SELECT * FROM notes WHERE patient_id=? ORDER BY created_at DESC', id),
    labs: all(`SELECT lo.*, t.name, t.code, t.dept, t.unit, t.kind, ${SEXREF} FROM lab_orders lo JOIN lab_tests t ON t.id=lo.test_id JOIN patients p ON p.id=lo.patient_id WHERE lo.patient_id=? ORDER BY lo.created_at`, id),
    imaging: all('SELECT io.*, s.name FROM imaging_orders io JOIN imaging_studies s ON s.id=io.study_id WHERE io.patient_id=? ORDER BY io.created_at DESC', id),
    prescriptions: all('SELECT pr.*, i.name, i.unit, i.form FROM prescriptions pr JOIN items i ON i.id=pr.item_id WHERE pr.patient_id=? ORDER BY pr.created_at DESC', id),
    procedures: all('SELECT pc.*, s.name FROM procedures pc JOIN services s ON s.id=pc.service_id WHERE pc.patient_id=? ORDER BY pc.created_at DESC', id),
    referrals: all('SELECT * FROM referrals WHERE patient_id=? ORDER BY created_at DESC', id),
    admissions: all('SELECT a.*, b.label bed, w.name ward FROM admissions a JOIN beds b ON b.id=a.bed_id JOIN wards w ON w.id=b.ward_id WHERE a.patient_id=? ORDER BY a.admitted_at DESC', id),
    pregnancies,
    bills: all('SELECT * FROM bills WHERE patient_id=? ORDER BY created_at DESC', id).map(b => ({ ...b, ...billTotals(b.id) })),
  };
}));

// ---------- visits / queue / triage ----------
app.get('/api/visits', wrap(() => all(`SELECT v.*, p.first_name||' '||p.last_name name, p.mrn, p.sex, p.dob, p.allergies,
    (SELECT COUNT(*) FROM lab_orders lo WHERE lo.visit_id=v.id AND lo.status IN ('ordered','collected')) pending_labs,
    (SELECT COUNT(*) FROM prescriptions pr WHERE pr.visit_id=v.id AND pr.status='pending') pending_rx
    FROM visits v JOIN patients p ON p.id=v.patient_id WHERE v.type!='IPD' AND v.status!='admitted' AND (v.status!='closed' OR substr(v.created_at,1,10)=?)
    ORDER BY ${PRIORITY}, v.created_at`, today())));
app.post('/api/visits', wrap(req => {
  const { patient_id, type, complaint } = req.body;
  if (!patient_id) fail('Choose a patient');
  const open = get("SELECT id FROM visits WHERE patient_id=? AND status NOT IN ('closed','admitted') AND type!='IPD'", patient_id);
  if (open && type !== 'IPD') return { ...get('SELECT * FROM visits WHERE id=?', open.id), already_open: true };
  const q = get('SELECT COUNT(*) c FROM visits WHERE substr(created_at,1,10)=?', today()).c + 1;
  const start = type === 'IPD' ? 'waiting_doctor' : cfg().consultation === false ? 'pharmacy' : 'waiting_triage';
  const id = run('INSERT INTO visits(patient_id,type,status,queue_no,complaint,triage_level,created_at) VALUES(?,?,?,?,?,?,?)', patient_id, type || 'OPD', start, q, complaint, 'queue', now()).lastInsertRowid;
  billForVisit(id);
  audit(req, 'create', 'visit', id);
  return get('SELECT * FROM visits WHERE id=?', id);
}));
app.get('/api/visits/:id', wrap(req => {
  const v = get('SELECT * FROM visits WHERE id=?', req.params.id);
  if (!v) fail('Visit not found', 404);
  const bill = get('SELECT * FROM bills WHERE visit_id=? ORDER BY id DESC LIMIT 1', v.id);
  // the cashier needs the bill and who the patient is, not the history, examination or results
  if (req.user.role === 'cashier') {
    const p = get('SELECT id,mrn,first_name,last_name,sex,phone,sha_number FROM patients WHERE id=?', v.patient_id);
    return { visit: { id: v.id, patient_id: v.patient_id, type: v.type, status: v.status, queue_no: v.queue_no, created_at: v.created_at, closed_at: v.closed_at }, patient: p, vitals: [], notes: [], labs: [], imaging: [], prescriptions: [], procedures: [], referrals: [], admission: null,
      bill: bill ? { ...bill, ...billTotals(bill.id), lines: all('SELECT * FROM bill_lines WHERE bill_id=? ORDER BY id', bill.id) } : null };
  }
  audit(req, 'open visit record', 'visit', v.id);
  return {
    visit: v, patient: get('SELECT * FROM patients WHERE id=?', v.patient_id),
    vitals: all('SELECT * FROM vitals WHERE visit_id=? ORDER BY created_at DESC', v.id),
    notes: all('SELECT * FROM notes WHERE visit_id=? ORDER BY created_at DESC', v.id),
    labs: all(`SELECT lo.*, t.name, t.code, t.dept, t.unit, t.kind, t.price, ${SEXREF} FROM lab_orders lo JOIN lab_tests t ON t.id=lo.test_id JOIN patients p ON p.id=lo.patient_id WHERE lo.visit_id=? ORDER BY lo.id`, v.id).map(l => ({ ...l, values: labValues(l.id) })),
    imaging: all('SELECT io.*, s.name FROM imaging_orders io JOIN imaging_studies s ON s.id=io.study_id WHERE io.visit_id=?', v.id),
    prescriptions: all('SELECT pr.*, i.name, i.unit, i.price, i.form, i.pack_size, i.pack_name FROM prescriptions pr JOIN items i ON i.id=pr.item_id WHERE pr.visit_id=?', v.id),
    procedures: all('SELECT pc.*, s.name, s.price FROM procedures pc JOIN services s ON s.id=pc.service_id WHERE pc.visit_id=?', v.id),
    referrals: all('SELECT * FROM referrals WHERE visit_id=?', v.id),
    admission: get('SELECT a.*, b.label bed, w.name ward FROM admissions a JOIN beds b ON b.id=a.bed_id JOIN wards w ON w.id=b.ward_id WHERE a.visit_id=?', v.id),
    bill: bill ? { ...bill, ...billTotals(bill.id), lines: all('SELECT * FROM bill_lines WHERE bill_id=? ORDER BY id', bill.id) } : null,
  };
}));
app.put('/api/visits/:id/status', wrap(req => {
  const st = req.body.status;
  if (!['waiting_triage', 'waiting_doctor', 'in_lab', 'pharmacy', 'billing', 'closed'].includes(st)) fail('Unknown status');
  if (st === 'closed') {
    const b = get('SELECT * FROM bills WHERE visit_id=? ORDER BY id DESC LIMIT 1', req.params.id);
    if (b && billTotals(b.id).balance > 0.01) fail('This visit has an unpaid balance. Settle it at the cashier first.');
  }
  run("UPDATE visits SET status=?, closed_at=CASE WHEN ?='closed' THEN ? ELSE closed_at END WHERE id=?", st, st, now(), req.params.id);
  audit(req, 'status:' + st, 'visit', req.params.id);
  return get('SELECT * FROM visits WHERE id=?', req.params.id);
}));
app.post('/api/visits/:id/vitals', wrap(req => {
  const v = get('SELECT * FROM visits WHERE id=?', req.params.id);
  if (!v) fail('Visit not found. It may have been removed; refresh the page.', 404);
  const b = req.body;
  const nums = ['temp', 'sys', 'dia', 'pulse', 'resp', 'spo2', 'weight', 'height', 'glucose', 'muac'];
  const has = k => b[k] !== undefined && b[k] !== '' && b[k] !== null;
  if (!nums.some(has) && !b.triage_level) fail('Enter at least one vital sign');
  const lim = { temp: [30, 44, 'Temperature'], sys: [50, 260, 'Systolic BP'], dia: [30, 160, 'Diastolic BP'], pulse: [20, 250, 'Pulse'], resp: [5, 90, 'Respiratory rate'], spo2: [50, 100, 'SpO2'],
    weight: [0.5, 300, 'Weight'], height: [30, 230, 'Height'], glucose: [0.5, 40, 'Glucose'], muac: [5, 40, 'MUAC'] };
  for (const k of nums) if (has(k) && (Number(b[k]) < lim[k][0] || Number(b[k]) > lim[k][1])) fail(`${lim[k][2]} of ${b[k]} looks wrong. Please check it.`);
  if (has('sys') && has('dia') && Number(b.dia) >= Number(b.sys)) fail('Diastolic BP must be lower than systolic');
  if (nums.some(has)) run(`INSERT INTO vitals(visit_id,patient_id,temp,sys,dia,pulse,resp,spo2,weight,height,glucose,muac,recorded_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    v.id, v.patient_id, ...nums.map(k => has(k) ? Number(b[k]) : null), userOf(req), now());
  run('UPDATE visits SET triage_level=COALESCE(?,triage_level), pain=COALESCE(?,pain), complaint=COALESCE(?,complaint) WHERE id=?', b.triage_level, has('pain') ? Number(b.pain) : null, b.complaint, v.id);
  if (v.status === 'waiting_triage') run("UPDATE visits SET status='waiting_doctor' WHERE id=?", v.id);
  return { ok: true };
}));
app.post('/api/visits/:id/note', wrap(req => {
  const v = get('SELECT * FROM visits WHERE id=?', req.params.id);
  if (!v) fail('Visit not found. It may have been removed; refresh the page.', 404);
  const b = req.body;
  if (!b.diagnosis && !b.history && !b.plan) fail('Write at least a history, diagnosis or plan');
  const first = !get('SELECT id FROM notes WHERE visit_id=?', v.id);
  run('INSERT INTO notes(visit_id,patient_id,history,exam,diagnosis,dx_code,plan,by_user,created_at) VALUES(?,?,?,?,?,?,?,?,?)', v.id, v.patient_id, b.history, b.exam, b.diagnosis, b.dx_code, b.plan, userOf(req), now());
  if (first && v.type !== 'IPD') { const s = consultationService(); if (s && s.price > 0) charge(v.id, s.name, 'consultation', 'services', s.id, 1, s.price, userOf(req)); }
  if (v.status === 'waiting_triage') run("UPDATE visits SET status='waiting_doctor' WHERE id=?", v.id);
  return { ok: true };
}));
app.post('/api/visits/:id/lab-orders', wrap(req => {
  const v = get('SELECT * FROM visits WHERE id=?', req.params.id);
  if (!v) fail('Visit not found. It may have been removed; refresh the page.', 404);
  const { test_ids = [], mode = 'inhouse', partner } = req.body;
  if (!test_ids.length) fail('Pick at least one test');
  let anyInhouse = false;
  tx(() => {
    for (const tid of test_ids) {
      const t = get('SELECT * FROM lab_tests WHERE id=?', tid);
      const m = t.outsourced_only || cfg().lab === 'outsourced' ? 'outsourced' : mode;
      if (m === 'inhouse') anyInhouse = true;
      const id = run('INSERT INTO lab_orders(visit_id,patient_id,test_id,mode,partner,status,created_at) VALUES(?,?,?,?,?,?,?)',
        v.id, v.patient_id, tid, m, m === 'outsourced' ? (partner || (cfg().partners || [])[0]) : null, m === 'outsourced' ? 'sent_out' : 'ordered', now()).lastInsertRowid;
      if (m === 'inhouse' && t.price > 0) charge(v.id, t.name, 'lab', 'lab_orders', id, 1, t.price, userOf(req));
    }
    if (anyInhouse && ['waiting_doctor', 'waiting_triage'].includes(v.status)) run("UPDATE visits SET status='in_lab' WHERE id=?", v.id);
  });
  return { ok: true };
}));
app.post('/api/visits/:id/imaging-orders', wrap(req => {
  const v = get('SELECT * FROM visits WHERE id=?', req.params.id);
  if (!v) fail('Visit not found. It may have been removed; refresh the page.', 404);
  const { study_id, partner, notes } = req.body;
  if (!study_id) fail('Choose a study');
  const s = get('SELECT * FROM imaging_studies WHERE id=?', study_id);
  const mode = cfg().imaging === 'inhouse' ? 'inhouse' : 'outsourced';
  const id = run('INSERT INTO imaging_orders(visit_id,patient_id,study_id,mode,partner,status,report,created_at) VALUES(?,?,?,?,?,?,?,?)',
    v.id, v.patient_id, study_id, mode, mode === 'outsourced' ? (partner || (cfg().partners || []).slice(-1)[0]) : null, mode === 'outsourced' ? 'sent_out' : 'ordered',
    notes ? 'Clinical notes: ' + notes : null, now()).lastInsertRowid;
  if (mode === 'inhouse') charge(v.id, s.name, 'imaging', 'imaging_orders', id, 1, s.price, userOf(req));
  return { ok: true };
}));
// Drug-allergy check: a recorded allergy blocks medicines of the same class unless the prescriber gives a reason.
// Classes cover the allergies Kenyan facilities record most; anything else is matched on the medicine's own name.
const ALLERGY_CLASSES = [
  [/penicill|amoxi|augmentin|beta.?lactam/, /penicillin|amoxicillin|ampicillin|cloxacillin|flucloxacillin|co-amoxiclav|augmentin|piperacillin|benzathine|benzylpenicillin|phenoxymethyl/],
  [/cephalo|cef/, /cef|ceph/],
  [/sulf|sulpha|septrin|cotrimox/, /sulfa|sulpha|sulfamethoxazole|co-trimoxazole|cotrimoxazole|septrin|sulfadoxine|fansidar|sulfasalazine/],
  [/aspirin|nsaid|ibuprofen|diclofenac/, /aspirin|ibuprofen|diclofenac|naproxen|mefenamic|indomethacin|piroxicam|ketoprofen|meloxicam|celecoxib|etoricoxib/],
  [/quinine|chloroquine/, /quinine|chloroquine/], [/artemether|artesunate|coartem/, /artemether|artesunate|coartem|dihydroartemisinin/],
  [/codeine|morphine|opioid|opiate/, /codeine|morphine|pethidine|tramadol|fentanyl/], [/metronidazole|flagyl/, /metronidazole|tinidazole/],
  [/macrolide|erythromycin|azithro|clarithro/, /erythromycin|azithromycin|clarithromycin/], [/quinolone|ciproflox|levoflox/, /ciprofloxacin|levofloxacin|ofloxacin|norfloxacin|moxifloxacin/],
];
function allergyConflicts(allergies, item) {
  const a = String(allergies || '').toLowerCase().trim(), name = ((item.name || '') + ' ' + (item.generic || '')).toLowerCase();
  if (!a || /^(none|nil|nka|nkda|no known)/.test(a)) return false;
  for (const [allergy, drugs] of ALLERGY_CLASSES) if (allergy.test(a) && drugs.test(name)) return true;
  return a.split(/[,;/]+|\band\b/).map(x => x.trim()).filter(x => x.length > 3).some(x => name.includes(x));
}
app.post('/api/visits/:id/prescriptions', wrap(req => {
  const v = get('SELECT * FROM visits WHERE id=?', req.params.id);
  if (!v) fail('Visit not found', 404);
  const items = (req.body.items || []).filter(r => r.item_id);
  if (!items.length) fail('Add at least one medicine');
  for (const r of items) if (!(Number(r.qty) > 0)) fail('Every medicine needs a quantity');
  const pt = get('SELECT allergies FROM patients WHERE id=?', v.patient_id);
  const clash = items.map(r => get('SELECT id,name,generic FROM items WHERE id=?', r.item_id)).filter(it => it && allergyConflicts(pt?.allergies, it));
  if (clash.length) {
    const why = String(req.body.allergy_override || '').trim();
    if (why.length < 5) { res409(req, `Allergy alert: the patient is recorded as allergic to "${pt.allergies}". ${clash.map(c => c.name).join(', ')} may cause a reaction.`, clash); }
    audit(req, `allergy override (${pt.allergies}) for ${clash.map(c => c.name).join(', ')}: ${why}`, 'visit', v.id);
  }
  tx(() => { for (const r of items) run('INSERT INTO prescriptions(visit_id,patient_id,item_id,dose,frequency,days,qty,status,prescriber,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)', v.id, v.patient_id, r.item_id, r.dose, r.frequency, r.days, Number(r.qty), 'pending', userOf(req), now()); });
  if (v.status !== 'admitted' && !req.body.keep_status) run("UPDATE visits SET status='pharmacy' WHERE id=?", v.id);
  return { ok: true };
}));
app.delete('/api/prescriptions/:id', wrap(req => {
  const p = get('SELECT * FROM prescriptions WHERE id=?', req.params.id);
  if (!p || p.status !== 'pending') fail('Only a pending prescription can be cancelled');
  run('DELETE FROM prescriptions WHERE id=?', p.id);
  return { ok: true };
}));
app.post('/api/visits/:id/procedures', wrap(req => {
  const v = get('SELECT * FROM visits WHERE id=?', req.params.id);
  if (!v) fail('Visit not found. It may have been removed; refresh the page.', 404);
  const { service_id, consent, notes, consumables = [] } = req.body;
  if (!service_id) fail('Choose the procedure');
  if (!consent) fail('Consent must be recorded before a procedure');
  const s = get('SELECT * FROM services WHERE id=?', service_id);
  tx(() => {
    const id = run('INSERT INTO procedures(visit_id,patient_id,service_id,consent,notes,status,by_user,created_at) VALUES(?,?,?,?,?,?,?,?)', v.id, v.patient_id, service_id, 1, notes, 'done', userOf(req), now()).lastInsertRowid;
    charge(v.id, s.name, 'procedure', 'procedures', id, 1, s.price, userOf(req));
    for (const c of consumables) {
      const it = get('SELECT * FROM items WHERE id=?', c.item_id);
      if (!it || !(Number(c.qty) > 0)) continue;
      deduct(it.id, Number(c.qty), 'procedure', 'PROC-' + id, userOf(req));
      charge(v.id, it.name, 'drug', 'items', it.id, Number(c.qty), it.price, userOf(req), true);
    }
  });
  return { ok: true };
}));
app.post('/api/visits/:id/admit', wrap(req => {
  const v = get('SELECT * FROM visits WHERE id=?', req.params.id);
  if (!v) fail('Visit not found. It may have been removed; refresh the page.', 404);
  const { bed_id, reason } = req.body;
  if (!bed_id) fail('Choose a bed');
  if (get("SELECT id FROM admissions WHERE bed_id=? AND status='admitted'", bed_id)) fail('That bed is occupied');
  if (get("SELECT id FROM admissions WHERE patient_id=? AND status='admitted'", v.patient_id)) fail('This patient is already admitted');
  const bed = get('SELECT b.*, w.daily_rate, w.name ward FROM beds b JOIN wards w ON w.id=b.ward_id WHERE b.id=?', bed_id);
  let id;
  tx(() => {
    run("UPDATE visits SET status='admitted', type='IPD' WHERE id=?", v.id);
    id = run('INSERT INTO admissions(patient_id,visit_id,bed_id,reason,status,admitted_at,last_charged) VALUES(?,?,?,?,?,?,?)', v.patient_id, v.id, bed_id, reason, 'admitted', now(), today()).lastInsertRowid;
    const bill = billForVisit(v.id).id;
    addLine(bill, `Bed day - ${bed.ward}`, 'bed', 'admissions', id, 1, bed.daily_rate, userOf(req));
    const fee = get("SELECT * FROM services WHERE code='ADMFEE'");
    if (fee) addLine(bill, fee.name, 'bed', 'services', fee.id, 1, fee.price, userOf(req));
  });
  audit(req, 'admit', 'admission', id);
  return { ok: true, admission_id: id };
}));

// ---------- referrals ----------
app.get('/api/referrals', wrap(() => all("SELECT r.*, p.first_name||' '||p.last_name name, p.mrn FROM referrals r JOIN patients p ON p.id=r.patient_id ORDER BY r.created_at DESC")));
app.post('/api/referrals', wrap(req => {
  const b = req.body;
  if (!b.patient_id || !b.facility || !b.reason) fail('Patient, facility and reason are required');
  const summary = b.summary || (b.visit_id ? autoSummary(b.visit_id) : '');
  const id = run('INSERT INTO referrals(patient_id,visit_id,direction,facility,reason,summary,urgency,status,by_user,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    b.patient_id, b.visit_id, b.direction || 'out', b.facility, b.reason, summary, b.urgency || 'routine', b.direction === 'in' ? 'received' : 'sent', userOf(req), now()).lastInsertRowid;
  if (b.visit_id && b.direction !== 'in' && b.close_visit) run("UPDATE visits SET status='billing' WHERE id=?", b.visit_id);
  return get('SELECT * FROM referrals WHERE id=?', id);
}));
function autoSummary(visitId) {
  const vt = get('SELECT * FROM vitals WHERE visit_id=? ORDER BY id DESC LIMIT 1', visitId);
  const n = get('SELECT * FROM notes WHERE visit_id=? ORDER BY id DESC LIMIT 1', visitId);
  const labs = all(`SELECT t.name, lo.result_value, lo.result_text, t.unit FROM lab_orders lo JOIN lab_tests t ON t.id=lo.test_id WHERE lo.visit_id=? AND lo.status IN ('resulted','validated')`, visitId);
  const rx = all('SELECT i.name, pr.dose, pr.frequency FROM prescriptions pr JOIN items i ON i.id=pr.item_id WHERE pr.visit_id=?', visitId);
  const parts = [];
  if (n) parts.push(`History: ${n.history || '-'}. Exam: ${n.exam || '-'}. Working diagnosis: ${n.diagnosis || '-'}.`);
  if (vt) parts.push(`Vitals: T ${vt.temp ?? '-'}°C, BP ${vt.sys ?? '-'}/${vt.dia ?? '-'}, P ${vt.pulse ?? '-'}, RR ${vt.resp ?? '-'}, SpO2 ${vt.spo2 ?? '-'}%.`);
  if (labs.length) parts.push('Labs: ' + labs.map(l => `${l.name} ${l.result_value ?? l.result_text ?? ''} ${l.unit || ''}`.trim()).join('; ') + '.');
  if (rx.length) parts.push('Treatment given: ' + rx.map(r => `${r.name} ${r.dose || ''} ${r.frequency || ''}`.trim()).join('; ') + '.');
  return parts.join('\n');
}

// ---------- lab ----------
app.get('/api/lab/tests', wrap(() => all('SELECT * FROM lab_tests WHERE active=1 ORDER BY dept, name')));
app.get('/api/lab/panels', wrap(() => all('SELECT * FROM lab_panels ORDER BY id').map(p => ({ ...p, codes: p.codes.split(',') }))));
app.post('/api/lab/tests', adminOnly, wrap(req => {
  const b = req.body;
  if (!b.name || !b.dept) fail('Name and department are required');
  run('INSERT INTO lab_tests(code,name,dept,unit,kind,ref_low,ref_high,price,sample,outsourced_only,tat) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    b.code || 'T' + Date.now().toString().slice(-5), b.name, b.dept, b.unit, b.kind || 'text', b.ref_low, b.ref_high, Number(b.price) || 0, b.sample, b.outsourced_only ? 1 : 0, b.tat);
  return { ok: true };
}));
app.put('/api/lab/tests/:id', adminOnly, wrap(req => {
  const b = req.body;
  run('UPDATE lab_tests SET price=?, ref_low=?, ref_high=?, outsourced_only=?, tat=? WHERE id=?', Number(b.price) || 0, b.ref_low, b.ref_high, b.outsourced_only ? 1 : 0, b.tat, req.params.id);
  return get('SELECT * FROM lab_tests WHERE id=?', req.params.id);
}));
app.get('/api/lab/orders', wrap(req => {
  const done = req.query.status === 'done';
  return all(`SELECT lo.*, t.name, t.code, t.dept, t.unit, t.kind, t.sample, t.tat, ${SEXREF}, p.first_name||' '||p.last_name pname, p.mrn, p.sex, p.dob
    FROM lab_orders lo JOIN lab_tests t ON t.id=lo.test_id JOIN patients p ON p.id=lo.patient_id
    WHERE lo.status IN ${done ? "('resulted','validated') AND lo.resulted_at>=?" : "('ordered','collected','sent_out','resulted') AND 1=?"} ORDER BY lo.created_at DESC LIMIT 300`, done ? D.addDays(now(), -14) : 1);
}));
app.post('/api/lab/orders/:id/collect', wrap(req => { run("UPDATE lab_orders SET status='collected' WHERE id=? AND status='ordered'", req.params.id); return { ok: true }; }));
// the parameters of an order's test (with the ranges for this patient's sex) and any values already entered
function labValues(orderId) {
  const rows = all(`SELECT lp.code, lp.name, lp.unit, lp.kind, lp.normal_text,
    CASE WHEN p.sex='F' AND lp.ref_low_f IS NOT NULL THEN lp.ref_low_f ELSE lp.ref_low END ref_low,
    CASE WHEN p.sex='F' AND lp.ref_high_f IS NOT NULL THEN lp.ref_high_f ELSE lp.ref_high END ref_high, v.value, v.text, v.flag
    FROM lab_result_values v JOIN lab_params lp ON lp.id=v.param_id JOIN lab_orders lo ON lo.id=v.order_id JOIN patients p ON p.id=lo.patient_id
    WHERE v.order_id=? ORDER BY lp.ord`, orderId);
  return rows.length ? rows : undefined;
}
// panel parameters of a test, and admin edits of their reference ranges (to match the facility's own analyser)
app.get('/api/lab/tests/:id/params', wrap(req => all('SELECT * FROM lab_params WHERE test_id=? ORDER BY ord', req.params.id)));
app.put('/api/lab/params/:id', adminOnly, wrap(req => {
  const p = get('SELECT * FROM lab_params WHERE id=?', req.params.id);
  if (!p) fail('Parameter not found', 404);
  const num = k => req.body[k] === '' || req.body[k] == null ? null : Number(req.body[k]);
  const v = { ref_low: num('ref_low'), ref_high: num('ref_high'), ref_low_f: num('ref_low_f'), ref_high_f: num('ref_high_f'), crit_low: num('crit_low'), crit_high: num('crit_high') };
  if (Object.values(v).some(x => x != null && Number.isNaN(x))) fail('Ranges must be numbers');
  if (v.ref_low != null && v.ref_high != null && v.ref_low > v.ref_high) fail(`${p.name}: the low end of the range is above the high end`);
  run('UPDATE lab_params SET ref_low=?, ref_high=?, ref_low_f=?, ref_high_f=?, crit_low=?, crit_high=?, unit=? WHERE id=?', v.ref_low, v.ref_high, v.ref_low_f, v.ref_high_f, v.crit_low, v.crit_high, req.body.unit ?? p.unit, p.id);
  audit(req, `reference range for ${p.name} changed to ${v.ref_low}–${v.ref_high}${v.ref_low_f != null ? ` (female ${v.ref_low_f}–${v.ref_high_f})` : ''}`, 'lab_param', p.id);
  return { ok: true };
}));
app.get('/api/lab/orders/:id/panel', wrap(req => {
  const lo = get('SELECT * FROM lab_orders WHERE id=?', req.params.id);
  if (!lo) fail('Lab order not found', 404);
  const sex = get('SELECT sex FROM patients WHERE id=?', lo.patient_id)?.sex;
  const vals = Object.fromEntries(all('SELECT * FROM lab_result_values WHERE order_id=?', lo.id).map(v => [v.param_id, v]));
  return all('SELECT * FROM lab_params WHERE test_id=? ORDER BY ord', lo.test_id).map(p => ({
    id: p.id, code: p.code, name: p.name, unit: p.unit, kind: p.kind, options: p.options ? JSON.parse(p.options) : null, normal_text: p.normal_text,
    ref_low: sex === 'F' && p.ref_low_f != null ? p.ref_low_f : p.ref_low, ref_high: sex === 'F' && p.ref_high_f != null ? p.ref_high_f : p.ref_high,
    crit_low: p.crit_low, crit_high: p.crit_high, value: vals[p.id]?.value ?? vals[p.id]?.text ?? null, flag: vals[p.id]?.flag ?? null }));
}));
app.post('/api/lab/orders/:id/result', wrap(req => {
  const lo = get('SELECT * FROM lab_orders WHERE id=?', req.params.id);
  if (!lo) fail('Lab order not found', 404);
  if (lo.status === 'validated') fail('This result is validated and locked. Ask an administrator to add a corrected result as a new test.');
  const t = get('SELECT * FROM lab_tests WHERE id=?', lo.test_id);
  const p = get('SELECT sex FROM patients WHERE id=?', lo.patient_id);
  const { value, text, comment, values } = req.body;
  const params = all('SELECT * FROM lab_params WHERE test_id=? ORDER BY ord', t.id);
  if (params.length && values && typeof values === 'object') {
    // structured panel: every parameter entered is checked and flagged on its own; the order's flag is the worst one
    const rows = [];
    for (const pr of params) {
      const raw = values[pr.code];
      if (raw === undefined || raw === null || String(raw).trim() === '') continue;
      if (pr.kind === 'numeric') {
        const v = Number(raw);
        if (Number.isNaN(v)) fail(`${pr.name}: enter a number`);
        if (v < 0 || v > 100000) fail(`${pr.name}: ${raw} is not a possible value. Check the entry.`);
        rows.push({ pr, value: v, text: null, flag: flagFor({ ...pr, kind: 'numeric' }, v, null, p.sex) });
      } else {
        const opts = pr.options ? JSON.parse(pr.options) : null;
        const tv = String(raw).trim();
        rows.push({ pr, value: null, text: tv, flag: opts ? (tv === opts[0] ? 'N' : 'A') : 'N' });
      }
    }
    if (!rows.length) fail('Enter at least one result in the panel');
    const rank = { HH: 5, LL: 5, H: 3, L: 3, A: 2, N: 1 };
    const flag = rows.reduce((w, r) => (rank[r.flag] || 0) > (rank[w] || 0) ? r.flag : w, 'N');
    const summary = rows.map(r => `${r.pr.code} ${r.value ?? r.text}${r.flag && r.flag !== 'N' ? ' ' + r.flag : ''}`).join(', ');
    tx(() => {
      run('DELETE FROM lab_result_values WHERE order_id=?', lo.id);
      for (const r of rows) run('INSERT INTO lab_result_values(order_id,param_id,value,text,flag) VALUES(?,?,?,?,?)', lo.id, r.pr.id, r.value, r.text, r.flag);
      run(`UPDATE lab_orders SET result_value=NULL, result_text=?, flag=?, comment=?, status='resulted', resulted_by=?, resulted_at=? WHERE id=?`, summary, flag, comment || text || null, userOf(req), now(), lo.id);
    });
    const pending = get("SELECT COUNT(*) c FROM lab_orders WHERE visit_id=? AND status IN ('ordered','collected')", lo.visit_id).c;
    const v = get('SELECT * FROM visits WHERE id=?', lo.visit_id);
    if (!pending && v && v.status === 'in_lab') run("UPDATE visits SET status='waiting_doctor' WHERE id=?", v.id);
    return { ok: true, flag, values: rows.map(r => ({ code: r.pr.code, value: r.value ?? r.text, flag: r.flag })) };
  }
  if (t.kind === 'numeric' ? (value === '' || value === undefined || Number.isNaN(Number(value))) : !text) fail('Enter the result');
  const flag = flagFor(t, value, text, p.sex);
  run(`UPDATE lab_orders SET result_value=?, result_text=?, flag=?, comment=?, status='resulted', resulted_by=?, resulted_at=? WHERE id=?`,
    t.kind === 'numeric' ? Number(value) : null, t.kind === 'numeric' ? null : text, flag, comment, userOf(req), now(), lo.id);
  const pending = get("SELECT COUNT(*) c FROM lab_orders WHERE visit_id=? AND status IN ('ordered','collected')", lo.visit_id).c;
  const v = get('SELECT * FROM visits WHERE id=?', lo.visit_id);
  if (!pending && v && v.status === 'in_lab') run("UPDATE visits SET status='waiting_doctor' WHERE id=?", v.id);
  return { ok: true, flag };
}));
app.post('/api/lab/orders/:id/validate', wrap(req => {
  const lo = get('SELECT * FROM lab_orders WHERE id=?', req.params.id);
  if (!lo) fail('Lab order not found', 404);
  if (lo.status !== 'resulted') fail(lo.status === 'validated' ? 'This result is already validated' : 'Enter the result before validating it');
  if (lo.resulted_by === userOf(req) && lo.mode === 'inhouse' && req.user.role !== 'admin') fail('A second person must validate this result');
  run("UPDATE lab_orders SET status='validated', validated_by=? WHERE id=?", userOf(req), req.params.id);
  audit(req, 'validate', 'lab_order', lo.id);
  return { ok: true };
}));

// ---------- imaging ----------
app.get('/api/imaging/studies', wrap(() => all('SELECT * FROM imaging_studies ORDER BY modality, name')));
app.get('/api/imaging/orders', wrap(() => all(`SELECT io.*, s.name, s.modality, p.first_name||' '||p.last_name pname, p.mrn FROM imaging_orders io
  JOIN imaging_studies s ON s.id=io.study_id JOIN patients p ON p.id=io.patient_id ORDER BY io.created_at DESC LIMIT 200`)));
app.post('/api/imaging/orders/:id/report', wrap(req => {
  if (!req.body.report) fail('Write the report');
  run("UPDATE imaging_orders SET report=?, status='reported', reported_at=? WHERE id=?", req.body.report, now(), req.params.id);
  return { ok: true };
}));

// ---------- pharmacy and inventory ----------
app.get('/api/items', wrap(() => itemsWithStock().map(withText)));
app.post('/api/items', wrap(req => {
  const b = req.body;
  if (!b.name?.trim()) fail('Item name is required');
  const pack = Math.max(1, Number(b.pack_size) || 1);
  const packPrice = Number(b.pack_price) || 0;
  if (!(packPrice > 0)) fail('Enter the selling price per pack');
  const unitPrice = Number(b.price) || (pack > 1 ? Math.ceil(packPrice / pack * 1.2) : packPrice);
  const id = run(`INSERT INTO items(code,name,generic,form,strength,category,grp,shop_cat,unit,pack_size,pack_name,price,pack_price,cost,reorder_level,rx_only,controlled,web,sell_loose,barcode,description)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, b.code || 'I' + Date.now().toString().slice(-6), b.name.trim(), b.generic, b.form || 'tablet', b.strength, b.category || 'drug',
    b.grp || 'Other', b.shop_cat || 'Prescription medicines', b.unit || 'tab', pack, b.pack_name || (pack > 1 ? 'box' : b.unit || 'pc'), unitPrice, packPrice,
    (Number(b.pack_cost) || packPrice * 0.68) / pack, Number(b.reorder_packs || 2) * pack, !!b.rx_only, !!b.controlled, b.web !== false, b.sell_loose ?? pack > 1, b.barcode, b.description).lastInsertRowid;
  return get('SELECT * FROM items WHERE id=?', id);
}));
app.put('/api/items/:id', wrap(req => {
  const b = req.body;
  const it = get('SELECT * FROM items WHERE id=?', req.params.id);
  if (!it) fail('Item not found', 404);
  for (const k of ['price', 'pack_price', 'cost']) if (b[k] !== undefined && !(Number(b[k]) >= 0)) fail('Prices must be zero or more');
  if (Number(b.price ?? it.price) !== it.price || Number(b.pack_price ?? it.pack_price) !== it.pack_price)
    run('INSERT INTO price_changes(item_id,old_price,new_price,old_pack_price,new_pack_price,cost,reason,by_user,created_at) VALUES(?,?,?,?,?,?,?,?,?)', it.id, it.price, Number(b.price ?? it.price), it.pack_price, Number(b.pack_price ?? it.pack_price), it.cost, 'Edited on item', userOf(req), now());
  run('UPDATE items SET name=?, price=?, pack_price=?, cost=?, reorder_level=?, rx_only=?, controlled=?, web=?, sell_loose=?, shop_cat=?, description=?, barcode=? WHERE id=?',
    b.name ?? it.name, Number(b.price ?? it.price), Number(b.pack_price ?? it.pack_price), Number(b.cost ?? it.cost), Number(b.reorder_level ?? it.reorder_level),
    !!(b.rx_only ?? it.rx_only), !!(b.controlled ?? it.controlled), !!(b.web ?? it.web), !!(b.sell_loose ?? it.sell_loose), b.shop_cat ?? it.shop_cat, b.description ?? it.description, b.barcode ?? it.barcode, it.id);
  return { ok: true };
}));
app.post('/api/items/:id/image', wrap(req => {
  const itemId = Number(req.params.id);
  if (!Number.isInteger(itemId) || !get('SELECT id FROM items WHERE id=?', itemId)) fail('Item not found', 404);
  const m = String(req.body.dataUrl || '').match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/);
  if (!m) fail('Upload a PNG, JPG or WebP image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3e6) fail('Image is too large (max 3 MB)');
  const name = `b${Number(req.branch.id)}-i${itemId}-${Date.now()}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(D.UPLOAD_DIR, name), buf);
  run('UPDATE items SET image=? WHERE id=?', '/uploads/' + name, itemId);
  return { image: '/uploads/' + name };
}));
app.delete('/api/items/:id/image', wrap(req => { run('UPDATE items SET image=NULL WHERE id=?', req.params.id); return { ok: true }; }));
app.get('/api/items/:id', wrap(req => {
  const item = get('SELECT * FROM items WHERE id=?', req.params.id);
  if (!item) fail('Item not found', 404);
  const s = stockOf(item.id);
  return { item: { ...item, stock: s, stock_text: fmtQty(item, s) },
    batches: all('SELECT * FROM batches WHERE item_id=? ORDER BY expiry', item.id).map(b => ({ ...b, qty_text: fmtQty(item, b.qty) })),
    moves: all('SELECT * FROM stock_moves WHERE item_id=? ORDER BY created_at DESC LIMIT 60', item.id) };
}));
app.get('/api/suppliers', wrap(() => all('SELECT * FROM suppliers ORDER BY name')));
app.post('/api/stock/receive', wrap(req => {
  const b = req.body;
  const it = get('SELECT * FROM items WHERE id=?', b.item_id);
  if (!it) fail('Choose the item');
  const qty = (Number(b.packs) || 0) * it.pack_size + (Number(b.loose) || 0);
  if (!(qty > 0)) fail('Enter how many packs or units you received');
  if (!b.expiry) fail('Expiry date is required');
  if (b.expiry <= today()) fail('That batch has already expired');
  if (b.supplier && !get('SELECT id FROM suppliers WHERE name=?', b.supplier)) run('INSERT INTO suppliers(name) VALUES(?)', b.supplier);
  const unitCost = Number(b.pack_cost) ? Number(b.pack_cost) / it.pack_size : it.cost;
  const id = run('INSERT INTO batches(item_id,batch_no,expiry,qty,cost,supplier,received_at) VALUES(?,?,?,?,?,?,?)',
    it.id, b.batch_no || 'B' + Date.now().toString().slice(-6), b.expiry, qty, unitCost, b.supplier, now()).lastInsertRowid;
  run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', it.id, id, qty, 'receive', [b.supplier, b.invoice && 'inv ' + b.invoice].filter(Boolean).join(' '), userOf(req), now());
  if (Number(b.pack_cost)) run('UPDATE items SET cost=? WHERE id=?', unitCost, it.id);
  return { ok: true, received: fmtQty(it, qty) };
}));
app.post('/api/stock/adjust', wrap(req => {
  const { batch_id, new_qty, reason } = req.body;
  const b = get('SELECT * FROM batches WHERE id=?', batch_id);
  if (!b) fail('Batch not found');
  if (new_qty === '' || Number(new_qty) < 0 || Number.isNaN(Number(new_qty))) fail('Enter the counted quantity');
  const diff = Number(new_qty) - b.qty;
  run('UPDATE batches SET qty=? WHERE id=?', Number(new_qty), batch_id);
  run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', b.item_id, batch_id, diff, 'adjust', reason || 'Stock take', userOf(req), now());
  audit(req, `stock adjust ${diff > 0 ? '+' : ''}${diff} (${reason || 'stock take'})`, 'batch', b.id);
  return { ok: true };
}));
app.get('/api/pharmacy/queue', wrap(() => {
  const rows = all(`SELECT pr.*, i.name, i.unit, i.price, i.controlled, i.form, i.pack_size, i.pack_name, i.image, i.strength, i.code, p.first_name||' '||p.last_name pname, p.mrn, p.allergies, v.queue_no, v.status vstatus
    FROM prescriptions pr JOIN items i ON i.id=pr.item_id JOIN patients p ON p.id=pr.patient_id JOIN visits v ON v.id=pr.visit_id WHERE pr.status='pending' ORDER BY pr.created_at`);
  const map = {};
  for (const r of rows) {
    r.stock = stockOf(r.item_id); r.stock_text = fmtQty(r, r.stock); r.qty_text = fmtQty(r, r.qty);
    (map[r.visit_id] ||= { visit_id: r.visit_id, pname: r.pname, mrn: r.mrn, allergies: r.allergies, queue_no: r.queue_no, inpatient: r.vstatus === 'admitted', items: [] }).items.push(r);
  }
  return Object.values(map);
}));
app.post('/api/pharmacy/dispense/:visitId', wrap(req => {
  const ids = req.body.prescription_ids || [];
  if (!ids.length) fail('Tick at least one item to dispense');
  tx(() => {
    for (const pid of ids) {
      const pr = get('SELECT pr.*, i.name, i.price FROM prescriptions pr JOIN items i ON i.id=pr.item_id WHERE pr.id=?', pid);
      if (!pr || pr.status !== 'pending') continue;
      deduct(pr.item_id, pr.qty, 'dispense', 'RX-' + pr.id, userOf(req));
      run("UPDATE prescriptions SET status='dispensed', dispensed_at=? WHERE id=?", now(), pr.id);
      charge(pr.visit_id, pr.name, 'drug', 'prescriptions', pr.id, pr.qty, pr.price, userOf(req));
    }
    const v = get('SELECT * FROM visits WHERE id=?', req.params.visitId);
    if (!v) fail('Visit not found. It may have been removed; refresh the page.', 404);
    const left = get("SELECT COUNT(*) c FROM prescriptions WHERE visit_id=? AND status='pending'", v.id).c;
    if (!left && v.status !== 'admitted') run("UPDATE visits SET status='billing' WHERE id=?", v.id);
  });
  return { ok: true };
}));
app.get('/api/controlled-register', wrap(() => all(`SELECT m.*, i.name, i.unit, b.batch_no FROM stock_moves m JOIN items i ON i.id=m.item_id LEFT JOIN batches b ON b.id=m.batch_id
  WHERE i.controlled=1 ORDER BY m.created_at DESC LIMIT 300`)));

// Sell loose units or whole packs on one bill line
function saleLine(billId, l, req, refPrefix) {
  const it = get('SELECT * FROM items WHERE id=?', l.item_id);
  if (!it) fail('Item not found');
  const qty = Number(l.qty);
  if (!(qty > 0)) fail(`Enter a quantity for ${it.name}`);
  const byPack = l.mode === 'pack' && it.pack_size > 1;
  if (!byPack && it.pack_size > 1 && !it.sell_loose) fail(`${it.name} is sold in whole ${plural(it.pack_name, 2)} only`);
  if (it.rx_only && !l.rx_ref) fail(`${it.name} is prescription-only: record the prescription first`);
  deduct(it.id, byPack ? qty * it.pack_size : qty, 'sale', refPrefix + billId, userOf(req));
  addLine(billId, it.name + (byPack ? ` (${it.pack_name} of ${it.pack_size})` : '') + (l.rx_ref ? ` · Rx: ${l.rx_ref}` : ''), 'drug', 'items', it.id, qty, byPack ? it.pack_price : it.price, userOf(req));
}
app.post('/api/pos/sale', wrap(req => {
  const { customer, patient_id, customer_id, lines = [], payments = [], payer } = req.body;
  if (!lines.length) fail('Cart is empty');
  if (cfg().require_shift && !shiftOf(req)) fail('Open your shift (cash drawer) before selling');
  const cu = customer_id ? get('SELECT * FROM customers WHERE id=?', customer_id) : null;
  let billId;
  tx(() => {
    billId = run('INSERT INTO bills(patient_id,customer_name,customer_id,customer_phone,payer,status,created_at) VALUES(?,?,?,?,?,?,?)', patient_id, cu?.name || customer || 'Walk-in customer', cu?.id, cu?.phone, payer || 'cash', 'open', now()).lastInsertRowid;
    for (const l of lines) saleLine(billId, l, req, 'POS-');
    const total = billTotals(billId).total;
    let left = total;
    for (const p of payments) {
      const amt = p.method === 'cash' ? Math.min(Number(p.amount), left) : Number(p.amount);
      if (!(amt > 0)) continue;
      run('INSERT INTO payments(bill_id,method,amount_c,reference,by_user,created_at,shift_id) VALUES(?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?)', billId, p.method, amt, p.reference, userOf(req), now(), shiftOf(req));
      left -= amt;
    }
    const t = billTotals(billId);
    if (t.balance > 0.01) {
      // the rest can go on a registered customer's account, within their credit limit
      const cu = customer_id && get('SELECT * FROM customers WHERE id=?', customer_id);
      if (!cu) fail(`Payment is short by KES ${t.balance}`);
      const owed = all("SELECT id FROM bills WHERE customer_id=? AND status='credit'", cu.id).reduce((a, x) => a + billTotals(x.id).balance, 0);
      if (owed + t.balance > (cu.credit_limit || 0) + 0.01) fail(`${cu.name} can only owe KES ${cu.credit_limit || 0}; they already owe KES ${Math.round(owed)}. Take payment for the rest.`);
      run("UPDATE bills SET status='credit', receipt_no=?, closed_at=? WHERE id=?", 'INV' + pad(billId), now(), billId);
    } else run("UPDATE bills SET status='paid', receipt_no=?, closed_at=? WHERE id=?", 'POS' + pad(billId), now(), billId);
    if (customer_id) run('UPDATE customers SET points=points+? WHERE id=?', Math.floor(total / 100), customer_id);
  });
  return receipt(billId);
}));

// Website orders
app.get('/api/web-orders', wrap(() => all('SELECT * FROM web_orders ORDER BY created_at DESC LIMIT 100').map(o => ({ ...o, items: JSON.parse(o.items) }))));
app.post('/api/web-orders/:id/status', wrap(req => {
  const o = get('SELECT * FROM web_orders WHERE id=?', req.params.id);
  if (!o) fail('Order not found. It may have been removed; refresh the page.', 404);
  const { status, payment, reference } = req.body;
  if (!o) fail('Order not found', 404);
  if (!['new', 'awaiting_review', 'confirmed', 'fulfilled', 'cancelled'].includes(status)) fail('Unknown status');
  if (['fulfilled', 'cancelled'].includes(o.status)) fail(`This order is already ${o.status}`);
  if (status === 'fulfilled') {
    tx(() => {
      const billId = run('INSERT INTO bills(customer_name,payer,status,created_at) VALUES(?,?,?,?)', o.name + ' (web order)', 'cash', 'open', now()).lastInsertRowid;
      for (const l of JSON.parse(o.items)) saleLine(billId, { item_id: l.id, qty: l.qty, mode: l.mode || 'unit', rx_ref: l.rx_only ? 'web order, Rx reviewed' : null }, req, 'WEB-');
      const t = billTotals(billId);
      run('INSERT INTO payments(bill_id,method,amount_c,reference,by_user,created_at,shift_id) VALUES(?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?)', billId, payment || 'mpesa', t.total, reference || 'WEB-' + o.id, userOf(req), now(), shiftOf(req));
      run("UPDATE bills SET status='paid', receipt_no=?, closed_at=? WHERE id=?", 'WEB' + pad(billId), now(), billId);
    });
  }
  run('UPDATE web_orders SET status=? WHERE id=?', status, o.id);
  return { ok: true };
}));

// ---------- billing ----------
app.get('/api/bills', wrap(req => {
  const st = req.query.status || 'open';
  const rows = all(`SELECT b.*, COALESCE(p.first_name||' '||p.last_name, b.customer_name) name, p.mrn, v.status visit_status, v.type visit_type, v.queue_no
    FROM bills b LEFT JOIN patients p ON p.id=b.patient_id LEFT JOIN visits v ON v.id=b.visit_id
    WHERE b.status=? ${st === 'paid' ? 'AND b.closed_at>=?' : 'AND 1=?'} ORDER BY b.created_at DESC LIMIT 300`, st, st === 'paid' ? D.addDays(now(), -7) : 1);
  return rows.map(b => ({ ...b, ...billTotals(b.id), unbilled: unbilledFor(b.visit_id).length })).filter(b => st !== 'open' || b.total > 0 || b.unbilled > 0);
}));
app.get('/api/bills/:id', wrap(req => receipt(req.params.id)));
function receipt(id) {
  const b = get(`SELECT b.*, COALESCE(p.first_name||' '||p.last_name, b.customer_name) name, p.mrn, p.sha_number, p.phone FROM bills b LEFT JOIN patients p ON p.id=b.patient_id WHERE b.id=?`, id);
  if (!b) fail('Bill not found', 404);
  return { ...b, ...billTotals(b.id), lines: all('SELECT * FROM bill_lines WHERE bill_id=? ORDER BY id', b.id),
    payments: all('SELECT * FROM payments WHERE bill_id=? ORDER BY id', b.id), suggestions: unbilledFor(b.visit_id),
    visit: b.visit_id ? get('SELECT * FROM visits WHERE id=?', b.visit_id) : null,
    etims: { mode: 'demo', cu_serial: 'KRACU0100DEMO01', invoice_no: b.receipt_no ? b.receipt_no.replace(/\D/g, '') : null } };
}
app.post('/api/bills/:id/lines', wrap(req => {
  const b = get('SELECT * FROM bills WHERE id=?', req.params.id);
  if (!b) fail('Bill not found. It may have been removed; refresh the page.', 404);
  if (b.status !== 'open') fail('Bill is closed');
  const l = req.body;
  if (l.ref_table === 'items' && l.ref_id) tx(() => saleLine(b.id, { item_id: l.ref_id, qty: l.qty || 1, mode: l.mode, rx_ref: l.rx_ref || (b.visit_id ? 'visit ' + b.visit_id : null) }, req, 'BILL-'));
  else {
    // discounts and refunds have their own steps with a supervisor PIN; a manual line can only add a charge
    if (!String(l.description || '').trim()) fail('Describe the charge');
    if (!(Number(l.unit_price) > 0) || !(Number(l.qty || 1) > 0)) fail('Enter a price and quantity above zero. Use Discount for reductions.');
    if (['discount', 'refund'].includes(l.kind)) fail('Use Discount for reductions');
    addLine(b.id, String(l.description).trim(), l.kind || 'other', null, null, Number(l.qty) || 1, Number(l.unit_price), userOf(req));
    audit(req, `manual charge ${l.description} KES ${Number(l.qty || 1) * Number(l.unit_price)}`, 'bill', b.id);
  }
  return receipt(b.id);
}));
app.delete('/api/bills/:id/lines/:lineId', wrap(req => {
  const l = get('SELECT * FROM bill_lines WHERE id=? AND bill_id=?', req.params.lineId, req.params.id);
  if (!l) fail('Line not found');
  const approver = H.supervisor(req, req.body?.pin);
  tx(() => {
    run('DELETE FROM bill_lines WHERE id=?', l.id);
    if (['lab_orders', 'imaging_orders', 'prescriptions', 'procedures'].includes(l.ref_table)) run(`UPDATE ${l.ref_table} SET billed=0 WHERE id=?`, l.ref_id);
  });
  audit(req, `remove-line:${l.description} (approved by ${approver})`, 'bill', req.params.id);
  return receipt(req.params.id);
}));
app.post('/api/bills/:id/discount', wrap(req => {
  const { amount, reason, pin } = req.body;
  if (!(Number(amount) > 0)) fail('Enter the discount amount');
  const approver = H.supervisor(req, pin);
  audit(req, `discount KES ${amount} approved by ${approver}${reason ? ': ' + reason : ''}`, 'bill', Number(req.params.id));
  if (Number(amount) > billTotals(req.params.id).balance) fail('Discount is more than the balance');
  addLine(req.params.id, 'Discount / waiver' + (reason ? ` - ${reason}` : ''), 'discount', null, null, 1, -Math.abs(Number(amount)), userOf(req));
  closeBillIfSettled(req.params.id);
  return receipt(req.params.id);
}));
app.post('/api/bills/:id/payer', wrap(req => { run('UPDATE bills SET payer=? WHERE id=?', req.body.payer, req.params.id); return receipt(req.params.id); }));
app.post('/api/bills/:id/pay', wrap(req => {
  const b = get('SELECT * FROM bills WHERE id=?', req.params.id);
  if (!b) fail('Bill not found. It may have been removed; refresh the page.', 404);
  const { method, amount, reference } = req.body;
  if (!(Number(amount) > 0)) fail('Enter an amount');
  const bal = billTotals(b.id).balance;
  if (bal <= 0) fail('Nothing to pay on this bill');
  if (method !== 'cash' && Number(amount) > bal + 0.01) fail(`Amount is more than the balance of KES ${bal}`);
  const take = Math.min(Number(amount), bal); // cash change is handed back
  run('INSERT INTO payments(bill_id,method,amount_c,reference,by_user,created_at,shift_id) VALUES(?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?)', b.id, method, take, reference, userOf(req), now(), shiftOf(req));
  closeBillIfSettled(b.id);
  return receipt(b.id);
}));
app.post('/api/bills/:id/checkout', wrap(req => {
  const b = get('SELECT * FROM bills WHERE id=?', req.params.id);
  if (!b) fail('Bill not found. It may have been removed; refresh the page.', 404);
  const t = billTotals(b.id);
  if (t.balance > 0.01 && !req.body.credit) fail(`Balance of KES ${t.balance} is unpaid`);
  if (req.body.credit && t.balance > 0.01) { const by = H.supervisor(req, req.body.pin); audit(req, `bill on credit KES ${t.balance} approved by ${by}`, 'bill', b.id); }
  if (req.body.credit) run("UPDATE bills SET status='credit', receipt_no=?, closed_at=? WHERE id=?", 'INV' + pad(b.id), now(), b.id);
  else if (b.status === 'open') run("UPDATE bills SET status='paid', receipt_no=?, closed_at=? WHERE id=?", 'RCT' + pad(b.id), now(), b.id);
  if (b.visit_id) { const v = get('SELECT * FROM visits WHERE id=?', b.visit_id); if (v.status !== 'admitted') run("UPDATE visits SET status='closed', closed_at=? WHERE id=?", now(), v.id); }
  return receipt(b.id);
}));
app.post('/api/bills/:id/settle-credit', wrap(req => {
  const b = get('SELECT * FROM bills WHERE id=?', req.params.id);
  if (!b) fail('Bill not found. It may have been removed; refresh the page.', 404);
  const { method, amount, reference } = req.body;
  if (!b || b.status !== 'credit') fail('Only a bill on credit can be settled here');
  if (!(Number(amount) > 0)) fail('Enter an amount');
  run('INSERT INTO payments(bill_id,method,amount_c,reference,by_user,created_at,shift_id) VALUES(?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?)', b.id, method, Math.min(Number(amount), billTotals(b.id).balance), reference, userOf(req), now(), shiftOf(req));
  if (billTotals(b.id).balance <= 0.01) run("UPDATE bills SET status='paid' WHERE id=?", b.id);
  return receipt(b.id);
}));
const servicesFor = c => all('SELECT * FROM services ORDER BY category, name').filter(s => !s.needs || c[s.needs] || (s.needs === 'hospital' && c.type === 'hospital'));
app.get('/api/catalogue', wrap(() => ({
  services: servicesFor(cfg()), tests: all('SELECT * FROM lab_tests WHERE active=1 ORDER BY dept, name'),
  panels: all('SELECT * FROM lab_panels').map(p => ({ ...p, codes: p.codes.split(',') })),
  imaging: all('SELECT * FROM imaging_studies ORDER BY modality, name'), items: itemsWithStock().map(withText),
})));
app.put('/api/services/:id', adminOnly, wrap(req => { run('UPDATE services SET price=? WHERE id=?', Number(req.body.price) || 0, req.params.id); return { ok: true }; }));
app.post('/api/services', adminOnly, wrap(req => {
  if (!req.body.name) fail('Service name is required');
  run('INSERT INTO services(code,name,category,price) VALUES(?,?,?,?)', 'S' + Date.now().toString().slice(-6), req.body.name, req.body.category || 'procedure', Number(req.body.price) || 0);
  return { ok: true };
}));

// M-Pesa STK push (demo simulation; Safaricom Daraja keys plug in here later)
const stk = {};
app.post('/api/mpesa/stk', wrap(req => {
  const { phone, amount } = req.body;
  if (!PHONE.test(String(phone).replace(/\s/g, ''))) fail('Enter a valid Safaricom number, e.g. 0712345678');
  if (!(Number(amount) > 0)) fail('Enter an amount');
  const id = 'ws_CO_' + Date.now();
  stk[id] = { phone, amount, started: Date.now() };
  return { checkout_id: id, message: 'STK push sent (demo). Ask the customer to enter their M-Pesa PIN.' };
}));
app.get('/api/mpesa/stk/:id', wrap(req => {
  const s = stk[req.params.id];
  if (!s) fail('Unknown request', 404);
  if (Date.now() - s.started < 3500) return { status: 'pending' };
  s.receipt ||= 'S' + crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 9);
  return { status: 'success', receipt: s.receipt, amount: s.amount };
}));

// ---------- wards / inpatient ----------
app.get('/api/wards', wrap(() => {
  const wards = all('SELECT * FROM wards ORDER BY id');
  for (const w of wards) w.beds = all(`SELECT b.*, a.id admission_id, a.patient_id, a.reason, a.admitted_at, a.visit_id, p.first_name||' '||p.last_name pname, p.mrn, p.sex, p.dob
      FROM beds b LEFT JOIN admissions a ON a.bed_id=b.id AND a.status='admitted' LEFT JOIN patients p ON p.id=a.patient_id WHERE b.ward_id=? ORDER BY b.label`, w.id);
  // nursing prompts on each occupied bed: observations older than 6 hours, doses due now
  const PER = { OD: 1, BD: 2, TDS: 3, QID: 4, Nocte: 1 };
  for (const w of wards) for (const b of w.beds) {
    if (!b.admission_id) continue;
    const lastObs = get('SELECT MAX(created_at) d FROM vitals WHERE visit_id=?', b.visit_id).d;
    b.obs_due = !lastObs || Date.now() - new Date(lastObs) > 6 * 3600e3;
    b.doses_due = all("SELECT pr.id, pr.frequency, pr.days, (SELECT MAX(at) FROM med_admin m WHERE m.prescription_id=pr.id) last, (SELECT COUNT(*) FROM med_admin m WHERE m.prescription_id=pr.id AND m.status='given') given FROM prescriptions pr WHERE pr.visit_id=? AND pr.status='dispensed'", b.visit_id)
      .filter(m => PER[m.frequency] && m.given < PER[m.frequency] * (m.days || 1) && (!m.last || Date.now() - new Date(m.last) >= (24 / PER[m.frequency]) * 3600e3 * 0.9)).length;
  }
  return wards;
}));
app.post('/api/wards', adminOnly, wrap(req => {
  const { name, daily_rate, beds } = req.body;
  if (!name || !(Number(beds) > 0)) fail('Ward name and number of beds are required');
  const w = run('INSERT INTO wards(name,daily_rate) VALUES(?,?)', name, Number(daily_rate) || 0).lastInsertRowid;
  const prefix = name.split(' ')[0].slice(0, 3).toUpperCase();
  for (let b = 1; b <= Number(beds); b++) run('INSERT INTO beds(ward_id,label) VALUES(?,?)', w, `${prefix}-${String(b).padStart(2, '0')}`);
  return { ok: true };
}));
app.put('/api/wards/:id', adminOnly, wrap(req => { run('UPDATE wards SET name=?, daily_rate=? WHERE id=?', req.body.name, Number(req.body.daily_rate) || 0, req.params.id); return { ok: true }; }));
app.get('/api/admissions/:id', wrap(req => {
  const a = get('SELECT a.*, b.label bed, w.name ward, w.daily_rate FROM admissions a JOIN beds b ON b.id=a.bed_id JOIN wards w ON w.id=b.ward_id WHERE a.id=?', req.params.id);
  if (!a) fail('Admission not found', 404);
  const bill = get('SELECT id FROM bills WHERE visit_id=? ORDER BY id DESC LIMIT 1', a.visit_id);
  return { ...a, notes: all('SELECT * FROM nursing_notes WHERE admission_id=? ORDER BY created_at DESC', a.id), bill: bill ? { id: bill.id, ...billTotals(bill.id) } : null,
    vitals: all('SELECT * FROM vitals WHERE visit_id=? ORDER BY created_at DESC LIMIT 12', a.visit_id),
    meds: all(`SELECT pr.*, i.name, i.unit, (SELECT COUNT(*) FROM med_admin m WHERE m.prescription_id=pr.id AND m.status='given') given,
      (SELECT MAX(at) FROM med_admin m WHERE m.prescription_id=pr.id AND m.status='given') last_given FROM prescriptions pr JOIN items i ON i.id=pr.item_id WHERE pr.visit_id=? AND pr.status!='cancelled' ORDER BY pr.id`, a.visit_id),
    mar: all('SELECT m.*, i.name, pr.dose FROM med_admin m JOIN prescriptions pr ON pr.id=m.prescription_id JOIN items i ON i.id=pr.item_id WHERE m.admission_id=? ORDER BY m.at DESC LIMIT 40', a.id),
    patient: get('SELECT id, first_name, last_name, mrn, sex, dob, allergies FROM patients WHERE id=?', a.patient_id),
    diagnosis: get("SELECT diagnosis, dx_code FROM notes WHERE visit_id=? AND diagnosis IS NOT NULL AND diagnosis!='' ORDER BY id DESC LIMIT 1", a.visit_id) || null };
}));
app.get('/api/admissions/:id/partograph', wrap(req => all('SELECT * FROM partograph WHERE admission_id=? ORDER BY at', req.params.id)));
app.post('/api/admissions/:id/partograph', wrap(req => {
  const b = req.body;
  if (b.dilation === '' || !(Number(b.dilation) >= 0 && Number(b.dilation) <= 10)) fail('Dilation must be between 0 and 10 cm');
  run('INSERT INTO partograph(admission_id,at,dilation,fhr,contractions,descent,sys,dia,by_user) VALUES(?,?,?,?,?,?,?,?,?)', req.params.id, now(), Number(b.dilation), b.fhr, b.contractions, b.descent, b.sys, b.dia, userOf(req));
  return { ok: true };
}));
app.post('/api/admissions/:id/note', wrap(req => {
  if (!req.body.note) fail('Write the note');
  run('INSERT INTO nursing_notes(admission_id,note,by_user,created_at) VALUES(?,?,?,?)', req.params.id, req.body.note, userOf(req), now());
  return { ok: true };
}));
// medicine administration record: each dose given, withheld or refused, with who and when
app.post('/api/admissions/:id/med', wrap(req => {
  const a = get("SELECT * FROM admissions WHERE id=? AND status='admitted'", req.params.id);
  if (!a) fail('This patient is no longer admitted');
  const pr = get('SELECT * FROM prescriptions WHERE id=? AND visit_id=?', req.body.prescription_id, a.visit_id);
  if (!pr) fail('Medicine not found on this admission');
  const st = req.body.status || 'given';
  if (!['given', 'withheld', 'refused'].includes(st)) fail('Unknown status');
  if (st !== 'given' && !req.body.reason?.trim()) fail('Say why the dose was not given');
  run('INSERT INTO med_admin(admission_id,prescription_id,status,reason,by_user,at) VALUES(?,?,?,?,?,?)', a.id, pr.id, st, req.body.reason || null, userOf(req), now());
  return { ok: true };
}));
app.post('/api/admissions/:id/transfer', wrap(req => {
  if (!req.body.bed_id) fail('Choose a bed');
  if (get("SELECT id FROM admissions WHERE bed_id=? AND status='admitted'", req.body.bed_id)) fail('That bed is occupied');
  if (!get("SELECT id FROM admissions WHERE id=? AND status='admitted'", req.params.id)) fail('This patient is not admitted');
  run('UPDATE admissions SET bed_id=? WHERE id=?', req.body.bed_id, req.params.id);
  run('INSERT INTO nursing_notes(admission_id,note,by_user,created_at) VALUES(?,?,?,?)', req.params.id, 'Transferred to bed ' + get('SELECT label FROM beds WHERE id=?', req.body.bed_id).label, userOf(req), now());
  return { ok: true };
}));
function postBedCharges(user) {
  let n = 0;
  for (const a of all("SELECT a.*, w.daily_rate, w.name ward FROM admissions a JOIN beds b ON b.id=a.bed_id JOIN wards w ON w.id=b.ward_id WHERE a.status='admitted'")) {
    let last = a.last_charged || D.dateOnly(a.admitted_at);
    while (last < today()) {
      last = D.addDays(last + 'T12:00:00Z', 1);
      addLine(billForVisit(a.visit_id).id, `Bed day - ${a.ward} (${last})`, 'bed', 'admissions', a.id, 1, a.daily_rate, user);
      n++;
    }
    run('UPDATE admissions SET last_charged=? WHERE id=?', last, a.id);
  }
  return n;
}
app.post('/api/wards/charge', wrap(req => ({ posted: postBedCharges(userOf(req)) })));
app.post('/api/admissions/:id/discharge', wrap(req => {
  const a = get('SELECT * FROM admissions WHERE id=?', req.params.id);
  if (!a || a.status !== 'admitted') fail('This patient is not admitted');
  if (!req.body.summary) fail('Write the discharge summary');
  postBedCharges(userOf(req));
  run("UPDATE admissions SET status='discharged', discharged_at=?, discharge_summary=? WHERE id=?", now(), req.body.summary, a.id);
  run("UPDATE visits SET status='billing' WHERE id=?", a.visit_id);
  return { ok: true, visit_id: a.visit_id };
}));

// ---------- maternity ----------
app.get('/api/maternity', wrap(() => ({
  pregnancies: all(`SELECT pr.*, p.first_name||' '||p.last_name pname, p.mrn, p.dob, p.phone,
    (SELECT COUNT(*) FROM anc_visits a WHERE a.pregnancy_id=pr.id) anc_count, (SELECT MAX(created_at) FROM anc_visits a WHERE a.pregnancy_id=pr.id) last_anc,
    (SELECT id FROM admissions ad WHERE ad.patient_id=pr.patient_id AND ad.status='admitted') admission_id
    FROM pregnancies pr JOIN patients p ON p.id=pr.patient_id WHERE pr.status='active' ORDER BY pr.edd`),
  deliveries: all("SELECT d.*, p.first_name||' '||p.last_name pname, p.mrn FROM deliveries d JOIN patients p ON p.id=d.patient_id ORDER BY d.delivered_at DESC LIMIT 50"),
})));
app.post('/api/pregnancies', wrap(req => {
  const { patient_id, lmp, gravida, parity } = req.body;
  if (!lmp) fail('LMP is required');
  if (new Date(lmp) > new Date() || (Date.now() - new Date(lmp)) / 864e5 > 300) fail('LMP must be within the last 43 weeks');
  if (Number(parity) >= Number(gravida)) fail('Parity must be less than gravida for a current pregnancy');
  if (get("SELECT id FROM pregnancies WHERE patient_id=? AND status='active'", patient_id)) fail('This patient already has an active pregnancy');
  const id = run('INSERT INTO pregnancies(patient_id,lmp,edd,gravida,parity,status,created_at) VALUES(?,?,?,?,?,?,?)', patient_id, lmp, D.addDays(lmp + 'T12:00:00Z', 280), gravida, parity, 'active', now()).lastInsertRowid;
  return get('SELECT * FROM pregnancies WHERE id=?', id);
}));
app.post('/api/pregnancies/:id/anc', wrap(req => {
  const pr = get('SELECT * FROM pregnancies WHERE id=?', req.params.id);
  if (!pr) fail('Pregnancy not found. It may have been removed; refresh the page.', 404);
  const b = req.body;
  const weeks = Math.floor((Date.now() - new Date(pr.lmp).getTime()) / (7 * 864e5));
  tx(() => {
    const v = run('INSERT INTO visits(patient_id,type,status,queue_no,complaint,triage_level,created_at) VALUES(?,?,?,?,?,?,?)', pr.patient_id, 'ANC', 'billing', 0, 'ANC visit', 'queue', now()).lastInsertRowid;
    run('INSERT INTO anc_visits(pregnancy_id,visit_id,gest_weeks,fundal_height,fhr,presentation,notes,created_at) VALUES(?,?,?,?,?,?,?,?)', pr.id, v, weeks, b.fundal_height, b.fhr, b.presentation, b.notes, now());
    if (b.sys || b.weight) run('INSERT INTO vitals(visit_id,patient_id,sys,dia,weight,recorded_by,created_at) VALUES(?,?,?,?,?,?,?)', v, pr.patient_id, b.sys, b.dia, b.weight, userOf(req), now());
    const s = get("SELECT * FROM services WHERE code='ANC'");
    if (s) addLine(billForVisit(v).id, s.name, 'consultation', 'services', s.id, 1, s.price, userOf(req));
  });
  return { ok: true };
}));
app.post('/api/pregnancies/:id/delivery', wrap(req => {
  const pr = get('SELECT * FROM pregnancies WHERE id=?', req.params.id);
  if (!pr) fail('Pregnancy not found. It may have been removed; refresh the page.', 404);
  const b = req.body;
  if (!(Number(b.baby_weight) > 0.3 && Number(b.baby_weight) < 7)) fail('Enter the birth weight in kg, e.g. 3.1');
  const adm = get("SELECT * FROM admissions WHERE patient_id=? AND status='admitted'", pr.patient_id);
  tx(() => {
    run('INSERT INTO deliveries(pregnancy_id,patient_id,admission_id,delivered_at,mode,outcome,baby_sex,baby_weight,apgar1,apgar5,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      pr.id, pr.patient_id, adm?.id, now(), b.mode, b.outcome, b.baby_sex, b.baby_weight, b.apgar1, b.apgar5, b.notes);
    run("UPDATE pregnancies SET status='delivered' WHERE id=?", pr.id);
    const s = get('SELECT * FROM services WHERE code=?', b.mode === 'Caesarean section' ? 'CS' : 'NVD');
    if (s && adm) addLine(billForVisit(adm.visit_id).id, s.name, 'procedure', 'services', s.id, 1, s.price, userOf(req));
  });
  return { ok: true, billed: !!adm };
}));

// ---------- appointments ----------
app.get('/api/appointments', wrap(() => all('SELECT * FROM appointments WHERE date>=? ORDER BY date, time', D.addDays(now(), -1))));
app.post('/api/appointments', wrap(req => {
  const b = req.body;
  if (!b.name || !b.date) fail('Patient and date are required');
  if (b.date < today()) fail('Choose today or a future date');
  const id = run('INSERT INTO appointments(patient_id,name,phone,service,date,time,source,status,notes,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    b.patient_id, b.name, b.phone, b.service, b.date, b.time, b.source || 'desk', 'booked', b.notes, now()).lastInsertRowid;
  return get('SELECT * FROM appointments WHERE id=?', id);
}));
app.post('/api/appointments/:id/status', wrap(req => { run('UPDATE appointments SET status=?, patient_id=COALESCE(?,patient_id) WHERE id=?', req.body.status, req.body.patient_id, req.params.id); return { ok: true }; }));

// ---------- reports ----------
app.get('/api/reports/summary', wrap(req => {
  const from = req.query.from || D.addDays(now(), -30), to = req.query.to || today();
  const range = [from, to + 'T23:59:59'];
  return {
    from, to,
    byMethod: all('SELECT method, SUM(amount) amount, COUNT(*) n FROM payments WHERE created_at BETWEEN ? AND ? GROUP BY method ORDER BY amount DESC', ...range),
    byKind: all('SELECT kind, SUM(amount) amount FROM bill_lines WHERE created_at BETWEEN ? AND ? GROUP BY kind ORDER BY amount DESC', ...range),
    byDay: all('SELECT substr(created_at,1,10) day, SUM(amount) amount FROM payments WHERE created_at BETWEEN ? AND ? GROUP BY day ORDER BY day', ...range),
    topItems: all("SELECT description, SUM(qty) qty, SUM(amount) amount FROM bill_lines WHERE kind='drug' AND created_at BETWEEN ? AND ? GROUP BY description ORDER BY amount DESC LIMIT 15", ...range),
    byUser: all('SELECT by_user, SUM(amount) amount, COUNT(*) n FROM payments WHERE created_at BETWEEN ? AND ? GROUP BY by_user', ...range),
    visits: get('SELECT COUNT(*) c FROM visits WHERE created_at BETWEEN ? AND ?', ...range).c,
    newPatients: get('SELECT COUNT(*) c FROM patients WHERE created_at BETWEEN ? AND ?', ...range).c,
    labs: all(`SELECT t.name, t.dept, COUNT(*) n, SUM(CASE WHEN lo.mode='outsourced' THEN 1 ELSE 0 END) outsourced,
      ROUND(AVG(CASE WHEN lo.resulted_at IS NOT NULL AND lo.mode='inhouse' THEN (julianday(lo.resulted_at)-julianday(lo.created_at))*24*60 END)) tat_min
      FROM lab_orders lo JOIN lab_tests t ON t.id=lo.test_id WHERE lo.created_at BETWEEN ? AND ? GROUP BY t.name ORDER BY n DESC`, ...range),
    debtors: all("SELECT b.id, b.receipt_no, COALESCE(p.first_name||' '||p.last_name, b.customer_name) name, b.payer, b.created_at FROM bills b LEFT JOIN patients p ON p.id=b.patient_id WHERE b.status='credit'")
      .map(b => ({ ...b, ...billTotals(b.id) })),
  };
}));
// MOH 705A (under 5) and 705B (5 and over): each visit's final diagnosis is placed on a standard MOH 705 line from its
// ICD-10 code (or, if no code was picked, from the diagnosis words), and counted on the day of the month it was made.
// Lines are those of the MOH 705 outpatient morbidity summary; anything unmatched goes to "All other diseases".
const MOH705 = [
  ['Diarrhoea', /^A0[89]|^K52/, /diarr|gastroent/], ['Cholera', /^A00/, /cholera/], ['Dysentery (bloody diarrhoea)', /^A0[36]/, /dysent/],
  ['Typhoid fever', /^A01/, /typhoid/], ['Tuberculosis', /^A1[5-9]/, /tubercul|\btb\b/],
  ['Confirmed malaria', /^B5[0-3]/, /confirmed malaria|falciparum|vivax/], ['Suspected malaria', /^B54/, /malaria/],
  ['Upper respiratory tract infections', /^J0[0-6]|^J3[0-9]/, /urti|upper resp|tonsil|pharyng|common cold|sinus/],
  ['Pneumonia', /^J1[2-8]/, /pneumon/], ['Other lower respiratory tract infections', /^J2[0-2]|^J4[0-2]/, /bronch|lrti|lower resp/],
  ['Asthma', /^J4[56]/, /asthma/], ['Ear infection', /^H6[5-7]/, /otitis|ear infect/], ['Eye infection', /^H10|^H00|^H01/, /conjunctiv|eye infect/],
  ['Urinary tract infection', /^N39\.?0|^N30/, /\buti\b|urinary tract/], ['Sexually transmitted infections', /^A5[0-9]|^A6[0-4]/, /\bsti\b|syphilis|gonorr/],
  ['Skin diseases', /^L[0-9]|^B35|^B86/, /skin|dermat|scabies|tinea|ringworm/], ['Intestinal worms', /^B[67][0-9]|^B8[0-3]/, /worm|helminth|ascari/],
  ['Malnutrition', /^E4[0-6]/, /malnutri|kwashi|marasm/], ['Anaemia', /^D5[0-9]|^D6[0-4]/, /anaem|anem/],
  ['Meningitis', /^G0[0-3]|^A39/, /mening/], ['Measles', /^B05/, /measles/], ['Chicken pox', /^B01/, /chicken ?pox|varicella/],
  ['Mumps', /^B26/, /mumps/], ['Hepatitis', /^B1[5-9]/, /hepatit/], ['Hypertension', /^I1[0-5]/, /hypertens/],
  ['Diabetes', /^E1[0-4]/, /diabet/], ['Mental disorders', /^F/, /depress|psych|anxiety|mental/], ['Epilepsy', /^G4[01]/, /epilep|convuls|seizure/],
  ['Dental disorders', /^K0[0-8]/, /dental|tooth|caries/], ['Arthritis and joint pains', /^M0[0-9]|^M1[0-9]|^M2[0-5]/, /arthrit|joint pain/],
  ['Road traffic injuries', /^V/, /road traffic|\brta\b|accident/], ['Burns', /^T2[0-9]|^T3[0-2]/, /burn/], ['Poisoning', /^T3[6-9]|^T[45][0-9]|^T6[0-5]/, /poison/],
  ['Dog bites', /^W54/, /dog bite/], ['Snake bites', /^T63\.?0/, /snake/], ['Sexual violence', /^T74\.?2/, /sexual (assault|violence)|rape/],
  ['Other injuries', /^S|^T0|^T1/, /injur|wound|fractur|sprain|cut\b/], ['Fevers (cause not known)', /^R50/, /fever/],
];
const moh705Line = (code, dx) => {
  const c = String(code || '').toUpperCase().trim(), t = String(dx || '').toLowerCase();
  for (const [name, re] of MOH705) if (c && re.test(c)) return name;
  for (const [name, , words] of MOH705) if (words.test(t)) return name;
  return 'All other diseases';
};
app.get('/api/reports/moh705', wrap(req => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : today().slice(0, 7);
  const [y, m] = month.split('-').map(Number), next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  // one diagnosis per visit (the latest note with a diagnosis); range on created_at so the index is used
  const rows = all(`SELECT n.diagnosis, n.dx_code, p.dob, n.created_at FROM notes n JOIN patients p ON p.id=n.patient_id JOIN visits v ON v.id=n.visit_id
    WHERE n.created_at >= ? AND n.created_at < ? AND v.type='OPD' AND COALESCE(n.diagnosis,'')!='' AND n.id=(SELECT MAX(n2.id) FROM notes n2 WHERE n2.visit_id=n.visit_id AND COALESCE(n2.diagnosis,'')!='')`, month + '-01', next + '-01');
  const t = {}, lines = {};
  for (const [name] of MOH705) lines[name] = { line: name, under5: 0, over5: 0, days_u5: {}, days_o5: {} };
  lines['All other diseases'] = { line: 'All other diseases', under5: 0, over5: 0, days_u5: {}, days_o5: {} };
  for (const r of rows) {
    const ageY = (new Date(r.created_at) - new Date(r.dob)) / (365.25 * 864e5), u5 = ageY < 5;
    const name = (r.diagnosis || 'Other').trim().replace(/\s+/g, ' '), k = name.toLowerCase();
    t[k] ||= { diagnosis: name, code: r.dx_code || '', moh_line: moh705Line(r.dx_code, name), under5: 0, over5: 0 };
    u5 ? t[k].under5++ : t[k].over5++;
    const L = lines[moh705Line(r.dx_code, name)], day = Number(r.created_at.slice(8, 10));
    if (u5) { L.under5++; L.days_u5[day] = (L.days_u5[day] || 0) + 1; } else { L.over5++; L.days_o5[day] = (L.days_o5[day] || 0) + 1; }
  }
  return { month, days: new Date(Date.UTC(y, m, 0)).getUTCDate(), lines: Object.values(lines), rows: Object.values(t).sort((a, b) => (b.under5 + b.over5) - (a.under5 + a.over5)) };
}));
app.get('/api/reports/moh711', wrap(req => {
  const month = req.query.month || today().slice(0, 7);
  const anc = all('SELECT a.*, (SELECT MIN(id) FROM anc_visits x WHERE x.pregnancy_id=a.pregnancy_id) first_id FROM anc_visits a WHERE substr(a.created_at,1,7)=?', month);
  const c1 = (sql, ...p) => get(sql, ...p).c;
  return {
    month, anc_first: anc.filter(a => a.id === a.first_id).length, anc_revisit: anc.filter(a => a.id !== a.first_id).length,
    deliveries: c1('SELECT COUNT(*) c FROM deliveries WHERE substr(delivered_at,1,7)=?', month),
    live_births: c1("SELECT COUNT(*) c FROM deliveries WHERE substr(delivered_at,1,7)=? AND outcome='Live birth'", month),
    low_birth_weight: c1('SELECT COUNT(*) c FROM deliveries WHERE substr(delivered_at,1,7)=? AND baby_weight<2.5', month),
    referrals_out: c1("SELECT COUNT(*) c FROM referrals WHERE direction='out' AND substr(created_at,1,7)=?", month),
    referrals_in: c1("SELECT COUNT(*) c FROM referrals WHERE direction='in' AND substr(created_at,1,7)=?", month),
    admissions: c1('SELECT COUNT(*) c FROM admissions WHERE substr(admitted_at,1,7)=?', month),
    discharges: c1('SELECT COUNT(*) c FROM admissions WHERE substr(discharged_at,1,7)=?', month),
    fp: c1("SELECT COUNT(*) c FROM procedures pc JOIN services s ON s.id=pc.service_id WHERE s.code IN ('FPINJ','IMPINS','IUCDINS') AND substr(pc.created_at,1,7)=?", month),
  };
}));
app.get('/api/reports/stock', wrap(() => {
  const items = itemsWithStock().map(i => ({ ...withText(i), value: i.stock * (i.cost || 0), retail: i.stock * i.price }));
  return {
    items, totalValue: items.reduce((a, i) => a + i.value, 0), totalRetail: items.reduce((a, i) => a + i.retail, 0),
    expired: all('SELECT b.*, i.name FROM batches b JOIN items i ON i.id=b.item_id WHERE b.qty>0 AND b.expiry<?', today()),
    nearExpiry: all('SELECT b.*, i.name FROM batches b JOIN items i ON i.id=b.item_id WHERE b.qty>0 AND b.expiry BETWEEN ? AND ? ORDER BY b.expiry', today(), D.addDays(now(), 90)),
  };
}));
app.get('/api/audit', adminOnly, wrap(() => all('SELECT * FROM audit ORDER BY id DESC LIMIT 300')));
app.get('/api/audit/verify', adminOnly, wrap(() => D.auditVerify(D.db)));

// ---------- public website API (per branch: ?b=<branch id>) ----------
function publicBranch(req) {
  const b = req.query.b ? R.get('SELECT * FROM branches WHERE id=?', Number(req.query.b)) : R.get('SELECT * FROM branches ORDER BY id LIMIT 1');
  if (!b) fail('No facility has been set up yet', 404);
  D.use(b.id);
  return b;
}
const CAT_ORDER = ['consultation', 'procedure', 'bed', 'other'];
app.get('/api/public/site', wrap(req => {
  const b = publicBranch(req);
  const c = cfg();
  return {
    branch_id: b.id, others: R.all('SELECT id,name,type FROM branches WHERE org_id=? AND id!=?', b.org_id, b.id),
    facility: { name: c.facility_name, tagline: c.tagline, phone: c.phone, email: c.email, location: c.location, type: c.type, color: c.color,
      lab: c.lab, imaging: c.imaging, maternity: c.maternity, admissions: c.admissions, procedures: c.procedures, beds: c.beds, shop: c.web_shop !== false },
    services: servicesFor(c).filter(s => s.price > 0).sort((a, x) => CAT_ORDER.indexOf(a.category) - CAT_ORDER.indexOf(x.category)).map(s => ({ name: s.name, category: s.category, price: s.price })),
    tests: c.lab === 'none' ? [] : all('SELECT name, dept, price, sample, tat FROM lab_tests WHERE price>0 AND active=1 ORDER BY dept, name'),
    imaging: c.imaging === 'none' ? [] : all('SELECT name, modality, price FROM imaging_studies ORDER BY modality, name'),
    products: itemsWithStock().filter(i => i.web && !i.controlled).map(i => ({
      id: i.id, name: i.name, form: i.form, strength: i.strength, unit: i.unit, pack_size: i.pack_size, pack_name: i.pack_name, price: i.pack_price,
      shop_cat: i.shop_cat, rx_only: !!i.rx_only, in_stock: i.stock >= i.pack_size, image: i.image, description: i.description, code: i.code })),
  };
}));
// public forms (website bookings and orders, agent sign-up): a fair limit per connection so nobody can flood a facility
const publicHits = new Map();
function publicLimit(req, kind, max = 20) {
  const k = kind + ':' + req.ip, list = (publicHits.get(k) || []).filter(t => Date.now() - t < 3600e3);
  if (list.length >= max) fail('Too many requests from this connection. Please call the facility instead.', 429);
  list.push(Date.now()); publicHits.set(k, list);
}
setInterval(() => { for (const [k, l] of publicHits) if (!l.some(t => Date.now() - t < 3600e3)) publicHits.delete(k); }, 30 * 60e3).unref();
app.post('/api/public/booking', wrap(req => {
  publicBranch(req);
  publicLimit(req, 'booking');
  const b = req.body;
  if (!b.name || !b.phone || !b.date) fail('Name, phone and date are required');
  if (!PHONE.test(String(b.phone).replace(/\s/g, ''))) fail('Enter a valid phone number, e.g. 0712 345 678');
  if (b.date < today()) fail('Choose today or a future date');
  run('INSERT INTO appointments(name,phone,service,date,time,source,status,notes,created_at) VALUES(?,?,?,?,?,?,?,?,?)', b.name, b.phone, b.service, b.date, b.time, 'web', 'booked', b.notes, now());
  return { ok: true, message: `Thank you ${b.name.split(' ')[0]}, your booking for ${b.date} at ${b.time || 'the next free time'} is received. We will confirm by SMS.` };
}));
app.post('/api/public/order', wrap(req => {
  publicBranch(req);
  publicLimit(req, 'order');
  const b = req.body;
  if (!b.name || !b.phone || !(b.items || []).length) fail('Name, phone and at least one item are required');
  if (!PHONE.test(String(b.phone).replace(/\s/g, ''))) fail('Enter a valid M-Pesa number, e.g. 0712 345 678');
  const items = b.items.map(l => {
    const it = get('SELECT * FROM items WHERE id=? AND web=1', l.id);
    if (!it) fail('An item is no longer available');
    const q = Number(l.qty); if (!Number.isInteger(q) || q < 1 || q > 100) fail('Choose a quantity between 1 and 100');
    return { id: it.id, name: it.name, qty: q, mode: it.pack_size > 1 ? 'pack' : 'unit', price: it.pack_price, rx_only: !!it.rx_only, unit: it.pack_size > 1 ? it.pack_name : it.unit };
  });
  const total = items.reduce((a, l) => a + l.qty * l.price, 0);
  const hasRx = items.some(l => l.rx_only);
  if (hasRx && !b.prescription_note) fail('Prescription-only items need the prescription details so our pharmacist can review them');
  const id = run('INSERT INTO web_orders(name,phone,items,total_c,delivery,prescription_note,status,created_at) VALUES(?,?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?)',
    b.name, b.phone, JSON.stringify(items), total, b.delivery || 'pickup', b.prescription_note, hasRx ? 'awaiting_review' : 'new', now()).lastInsertRowid;
  return { ok: true, order_no: 'WEB-' + id, total, message: hasRx ? 'A pharmacist will review your prescription and call you before dispensing.' : 'You will get an M-Pesa prompt once the pharmacy confirms.' };
}));
Object.assign(H, { publicLimit, D, R, all, get, run, tx, now, today, wrap, fail, userOf, audit, deduct, fmtQty, stockOf, billTotals, addLine, pad, adminOnly, itemsWithStock, cfg, PHONE });
require('./commerce')(app, H);
require('./backup')(app, H);
H.app = app;
const SEC = require('./security')(app, H);
Object.assign(H, { TYPES: D.TYPES, createBranch, SAMPLE_STAFF, uniqueUsername, sessionFor, dropBranch: D.dropBranch });
if (process.env.MEDICORE_CLOUD === '1') require('./cloud')(app, H);
// The MediCore section of the Pentarch website is kept here so the site can be updated from this repo
app.get('/api/public/website-section', (req, res) => res.type('text/html').sendFile(path.join(__dirname, '..', 'marketing', 'website', 'medicore-page.html')));
app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown API route' }));

// ---------- static files ----------
const DIST = path.join(__dirname, '..', 'web', 'dist');
app.use('/uploads', express.static(D.UPLOAD_DIR, { maxAge: '7d' }));
app.use(express.static(DIST));
app.get(['/site', '/site/*'], (req, res) => res.sendFile(path.join(DIST, 'site.html')));
app.get(['/portal', '/portal/*', '/try', '/try/*', '/agents'], (req, res) => res.sendFile(path.join(DIST, 'portal.html')));
app.get(/^\/(?!api).*/, (req, res) => {
  const f = path.join(DIST, 'index.html');
  if (fs.existsSync(f)) res.sendFile(f); else res.status(503).send('Web app not built yet. Run: npm run build');
});

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${PORT}`);
  return out;
}
// On the hosted server a deploy only replaces files; the running process restarts itself when the code changes
if (process.env.MEDICORE_CLOUD === '1') {
  const watched = () => [...fs.readdirSync(__dirname).filter(f => f.endsWith('.js')).map(f => path.join(__dirname, f)), path.join(__dirname, '..', 'package.json')].reduce((m, f) => { try { return Math.max(m, fs.statSync(f).mtimeMs); } catch { return m; } }, 0);
  const bootStamp = watched();
  setInterval(() => { try { if (watched() !== bootStamp) { console.log('Code updated, restarting'); setTimeout(() => process.exit(0), 1500); } } catch {} }, 30e3).unref();
}
app.listen(PORT, '0.0.0.0', () => {
  console.log('\n  Pentarch MediCore is running');
  console.log(`  This computer:  http://localhost:${PORT}`);
  for (const a of lanAddresses()) console.log(`  Other devices:  ${a}`);
  console.log(`  Facility site:  http://localhost:${PORT}/site`);
  const hp = CLOUD ? null : SEC.startHttps(app);
  if (hp) { console.log(`  Secure (HTTPS):  https://localhost:${hp}`); for (const a of lanAddresses()) console.log(`  Secure, other devices: ${a.replace(/^http:/, 'https:').replace(/:\d+$/, ':' + hp)}`); }
  console.log(process.env.MEDICORE_SUPER_PIN ? '  Pentarch support sign-in: set by MEDICORE_SUPER_PIN\n' : `  Pentarch support sign-in: see ${D.SUPPORT_FILE}\n`);
});
