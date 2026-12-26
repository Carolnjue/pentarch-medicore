// Backup and restore for one organisation: every branch's records plus its staff and settings, in one compressed file.
// Works the same offline (download to a flash drive) and on the Pentarch cloud (each facility only ever sees its own data).
const zlib = require('zlib');
const crypto = require('crypto');
const express = require('express');

// Downloaded backups hold patient records, so they are encrypted (AES-256-GCM) with a backup password the
// administrator chooses. Without it the file is unreadable on a lost flash drive or a shared Google Drive.
const MAGIC = Buffer.from('MCBK2\n');
function seal(buf, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(pass, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}
function open(buf, pass) {
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) return null;
  const o = MAGIC.length, salt = buf.subarray(o, o + 16), iv = buf.subarray(o + 16, o + 28), tag = buf.subarray(o + 28, o + 44);
  const key = crypto.scryptSync(pass || '', salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAuthTag(tag);
  return Buffer.concat([d.update(buf.subarray(o + 44)), d.final()]);
}

module.exports = function backup(app, H) {
  const { D, R, wrap, fail, now, adminOnly, audit } = H;

  // Daily safety copy of every database on this computer or server, kept for 7 days in data/backups.
  // It protects against a damaged file or a mistake; the downloaded .mcbak protects against losing the computer.
  const fs = require('fs'), path = require('path');
  const AUTO = path.join(D.DATA_DIR, 'backups');
  function autoBackup() {
    try {
      const day = D.today(), dir = path.join(AUTO, day);
      if (fs.existsSync(path.join(dir, 'registry.db'))) return;
      fs.mkdirSync(dir, { recursive: true });
      R.exec(`VACUUM INTO '${path.join(dir, 'registry.db').replace(/'/g, "''")}'`);
      for (const b of R.all('SELECT b.id FROM branches b LEFT JOIN orgs o ON o.id=b.org_id LEFT JOIN licences l ON l.org_id=o.id WHERE COALESCE(o.demo,0)=0 OR l.key IS NOT NULL')) D.openBranch(b.id).exec(`VACUUM INTO '${path.join(dir, `branch-${b.id}.db`).replace(/'/g, "''")}'`);
      for (const old of fs.readdirSync(AUTO).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(0, -7)) fs.rmSync(path.join(AUTO, old), { recursive: true, force: true });
      console.log('Automatic backup saved to', dir);
    } catch (e) { console.error('Automatic backup failed:', e.message); }
  }
  setTimeout(autoBackup, Number(process.env.MEDICORE_AUTOBACKUP_DELAY || 60e3)).unref();
  setInterval(autoBackup, 3 * 3600e3).unref();
  app.get('/api/backup/auto', adminOnly, wrap(() => ({ cloud: process.env.MEDICORE_CLOUD === '1', days: fs.existsSync(AUTO) ? fs.readdirSync(AUTO).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse() : [] })));

  const tables = db => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
  const dump = db => Object.fromEntries(tables(db).map(t => [t, db.prepare(`SELECT * FROM "${t}"`).all()]));
  const orgOf = req => req.user.org_id || req.branch?.org_id;

  app.get('/api/backup', adminOnly, (req, res) => res.status(400).json({ error: 'Choose a backup password: backups are now encrypted. Update MediCore on this device.' }));
  app.post('/api/backup', adminOnly, (req, res) => {
    try {
      const pass = String(req.body?.password || '');
      if (pass.length < 8) return res.status(400).json({ error: 'Choose a backup password of at least 8 characters. You will need it to restore.' });
      const orgId = orgOf(req);
      const org = R.get('SELECT * FROM orgs WHERE id=?', orgId);
      if (!org) return res.status(400).json({ error: 'No facility to back up' });
      const branches = R.all('SELECT * FROM branches WHERE org_id=?', orgId);
      const data = {
        kind: 'pentarch-medicore-backup', version: 1, made_at: now(), made_by: req.user.name,
        org, branches, users: R.all('SELECT * FROM users WHERE org_id=?', orgId), licence: R.get('SELECT * FROM licences WHERE org_id=?', orgId) || null,
        branch_data: Object.fromEntries(branches.map(b => [b.id, dump(D.openBranch(b.id))])),
      };
      if (req.branch) D.use(req.branch.id);
      const gz = seal(zlib.gzipSync(Buffer.from(JSON.stringify(data))), pass);
      for (const b of branches) { try { D.use(b.id); D.setConfig({ ...(D.getConfig() || {}), last_backup: now() }); } catch {} }
      if (req.branch) D.use(req.branch.id);
      audit(req, 'backup downloaded', 'org', orgId);
      const name = `MediCore-backup-${(org.name || 'facility').replace(/[^A-Za-z0-9]+/g, '-')}-${now().slice(0, 10)}.mcbak`;
      res.set({ 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${name}"` }).send(gz);
    } catch (e) { res.status(500).json({ error: 'Backup failed: ' + e.message }); }
  });

  // Restore replaces every record in this organisation's branches with the copy in the file
  app.post('/api/restore', adminOnly, express.raw({ type: () => true, limit: '300mb' }), wrap(req => {
    let data;
    let raw = req.body;
    if (Buffer.isBuffer(raw) && raw.subarray(0, MAGIC.length).equals(MAGIC)) {
      const pass = decodeURIComponent(req.get('x-backup-password') || '');
      if (!pass) fail('Enter the backup password for this file');
      try { raw = open(raw, pass); } catch { fail('Wrong backup password, or the file is damaged. Nothing was changed.'); }
    }
    try { data = JSON.parse(zlib.gunzipSync(raw).toString()); } catch { fail('That is not a MediCore backup file'); }
    if (data.kind !== 'pentarch-medicore-backup') fail('That is not a MediCore backup file');
    const orgId = orgOf(req);
    const org = R.get('SELECT * FROM orgs WHERE id=?', orgId);
    if (data.org && org && data.org.id !== org.id && data.org.name !== org.name && req.query.other !== '1')
      fail(`This backup belongs to "${data.org.name}", not "${org.name}". Nothing was changed.`);
    const mine = R.all('SELECT * FROM branches WHERE org_id=?', orgId);
    const map = {};
    for (const b of data.branches) {
      const target = mine.find(m => m.id === b.id) || mine.find(m => m.name === b.name);
      if (!target) fail(`The backup has a branch "${b.name}" that is not in this facility. Add a branch with that name first, or ask Pentarch.`);
      map[b.id] = target.id;
    }
    // Restore is all-or-nothing across branches:
    //  1. stage: copy each branch's structure into branch-<id>.restore.db and load the backup rows into it;
    //  2. verify: row counts per table match the file, money totals match to the cent, SQLite integrity_check is ok;
    //  3. safety copy of every live branch (data/backups/before-restore-<time>);
    //  4. swap: close each live database and rename the staged file over it. If any rename fails, the files already
    //     swapped are put back, so the facility is never left with some branches restored and others not.
    const stamp = now().replace(/[:.+]/g, '-');
    const staged = {};
    const cleanup = () => { for (const f of Object.values(staged)) for (const x of [f, f + '-journal']) fs.rmSync(x, { force: true }); };
    try {
      for (const [fromId, toId] of Object.entries(map)) {
        const file = D.dbFile(toId).replace(/\.db$/, '.restore.db');
        fs.rmSync(file, { force: true });
        D.openBranch(toId).exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
        staged[toId] = file;
        const db = new D.DatabaseSync(file);
        try {
          const tabs = tables(db);
          db.exec('BEGIN');
          for (const t of tabs) db.prepare(`DELETE FROM "${t}"`).run();
          const want = {};
          for (const [t, rows] of Object.entries(data.branch_data[fromId] || {})) {
            if (!tabs.includes(t) || !rows.length) continue;
            const cols = db.prepare(`PRAGMA table_info("${t}")`).all().map(c => c.name);
            // backups made before money moved to whole cents carry "amount"; the database now keeps "amount_c"
            const money = (D.MONEY_COLUMNS[t] || []).filter(c => !(c + '_c' in rows[0]) && c in rows[0]);
            const use = Object.keys(rows[0]).filter(c => cols.includes(c));
            const all = [...use, ...money.map(c => c + '_c')];
            const st = db.prepare(`INSERT INTO "${t}"(${all.map(c => `"${c}"`).join(',')}) VALUES(${all.map(() => '?').join(',')})`);
            for (const r of rows) st.run(...use.map(c => r[c]), ...money.map(c => r[c] == null ? null : Math.round(r[c] * 100)));
            want[t] = { n: rows.length, cents: (D.MONEY_COLUMNS[t] || []).reduce((a, c) => a + rows.reduce((x, r) => x + Math.round((r[c + '_c'] ?? (r[c] == null ? 0 : r[c] * 100)) || 0), 0), 0) };
          }
          db.exec('COMMIT');
          for (const [t, w] of Object.entries(want)) {
            const n = db.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n;
            if (n !== w.n) throw new Error(`${t}: ${n} rows loaded, the file has ${w.n}`);
            const mc = D.MONEY_COLUMNS[t];
            if (mc) { const got = db.prepare(`SELECT ${mc.map(c => `COALESCE(SUM("${c}_c"),0)`).join(' + ')} s FROM "${t}"`).get().s; if (got !== w.cents) throw new Error(`${t}: money totals differ from the file`); }
          }
          const ic = db.prepare('PRAGMA integrity_check').get();
          if (Object.values(ic)[0] !== 'ok') throw new Error('integrity check failed');
        } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; } finally { db.close(); }
      }
    } catch (e) { cleanup(); fail('Restore stopped before anything was changed: ' + e.message); }
    // a safety copy of every branch, so a wrong file can be undone (data/backups/before-restore-<time>)
    const safe = path.join(AUTO, 'before-restore-' + stamp);
    fs.mkdirSync(safe, { recursive: true });
    for (const toId of Object.values(map)) D.openBranch(toId).exec(`VACUUM INTO '${path.join(safe, `branch-${toId}.db`).replace(/'/g, "''")}'`);
    const swapped = [];
    try {
      for (const toId of Object.values(map)) {
        const live = D.dbFile(toId);
        D.closeBranch(toId);
        for (const x of [live + '-wal', live + '-shm']) fs.rmSync(x, { force: true });
        fs.renameSync(live, live + '.prev');
        swapped.push(toId);
        if (process.env.MEDICORE_TEST_FAIL_SWAP && swapped.length === Number(process.env.MEDICORE_TEST_FAIL_SWAP)) throw new Error('simulated failure while swapping');
        fs.renameSync(staged[toId], live);
      }
    } catch (e) {
      for (const toId of swapped) { const live = D.dbFile(toId); D.closeBranch(toId); if (fs.existsSync(live + '.prev')) { fs.rmSync(live, { force: true }); fs.renameSync(live + '.prev', live); } }
      cleanup();
      if (req.branch) D.use(req.branch.id);
      fail('Restore stopped and every branch was put back as it was: ' + e.message, 500);
    }
    for (const toId of swapped) fs.rmSync(D.dbFile(toId) + '.prev', { force: true });
    for (const toId of Object.values(map)) D.openBranch(toId);
    if (req.branch) D.use(req.branch.id);
    audit(req, 'restored backup from ' + data.made_at, 'org', orgId);
    return { ok: true, branches: Object.keys(map).length, made_at: data.made_at, safety_copy: safe };
  }));
};
