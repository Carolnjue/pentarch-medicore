// Pentarch MediCore - protection of data on the facility computer
//  1. HTTPS on the LAN: with MEDICORE_HTTPS=1 (or "Use HTTPS on the LAN" in Settings, which writes data/tls/enabled),
//     a self-signed certificate is made once for this computer's name and LAN addresses, and MediCore also listens on
//     HTTPS_PORT (default 4443). Staff devices open https://<address>:4443 so PINs and records never cross Wi-Fi in clear.
//  2. Encryption at rest: node:sqlite cannot encrypt the database file itself, so MediCore relies on the operating
//     system and checks it. Windows: BitLocker on the drive, or EFS on the data folder (one click below, "cipher /e").
//     Linux: the data folder on a LUKS (dm-crypt) volume. Settings -> Data shows the status so nobody has to guess.
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const { execFileSync } = require('child_process');

module.exports = function security(app, H) {
  const { D, wrap, fail, adminOnly, audit } = H;
  const TLS_DIR = path.join(D.DATA_DIR, 'tls');
  const KEY = path.join(TLS_DIR, 'medicore.key'), CRT = path.join(TLS_DIR, 'medicore.crt'), FLAG = path.join(TLS_DIR, 'enabled');
  const HTTPS_PORT = Number(process.env.HTTPS_PORT || 4443);
  const lanIps = () => Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);

  function ensureCert() {
    if (fs.existsSync(KEY) && fs.existsSync(CRT)) return;
    const selfsigned = require('selfsigned');
    const host = os.hostname();
    const alt = [{ type: 2, value: 'localhost' }, { type: 2, value: host }, { type: 7, ip: '127.0.0.1' }, ...lanIps().map(ip => ({ type: 7, ip }))];
    const pem = selfsigned.generate([{ name: 'commonName', value: `MediCore ${host}` }, { name: 'organizationName', value: 'Pentarch MediCore (this facility)' }],
      { days: 3650, keySize: 2048, algorithm: 'sha256', extensions: [{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, keyEncipherment: true }, { name: 'extKeyUsage', serverAuth: true }, { name: 'subjectAltName', altNames: alt }] });
    fs.mkdirSync(TLS_DIR, { recursive: true });
    fs.writeFileSync(KEY, pem.private, { mode: 0o600 });
    fs.writeFileSync(CRT, pem.cert);
  }
  let server = null;
  function startHttps(handler) {
    const on = process.env.MEDICORE_HTTPS === '1' || (process.env.MEDICORE_HTTPS !== '0' && fs.existsSync(FLAG));
    if (!on || server) return null;
    ensureCert();
    server = https.createServer({ key: fs.readFileSync(KEY), cert: fs.readFileSync(CRT) }, handler).listen(HTTPS_PORT, '0.0.0.0');
    return HTTPS_PORT;
  }

  // ---------- encryption at rest: what protects the data folder on this computer ----------
  const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  function diskStatus() {
    const dir = D.DATA_DIR;
    if (process.platform === 'win32') {
      const drive = path.parse(path.resolve(dir)).root.replace(/\\$/, '');
      const bde = run('manage-bde', ['-status', drive]);
      const bitlocker = bde ? (/Protection Status:\s+Protection On/i.test(bde) ? 'on' : 'off') : 'unknown';
      const efs = run('cipher', ['/c', path.join(dir, 'registry.db')]);
      const efsOn = efs ? /\bE\s+registry\.db/i.test(efs) || /is encrypted/i.test(efs) : null;
      return { platform: 'windows', folder: dir, bitlocker, efs: efsOn == null ? 'unknown' : efsOn ? 'on' : 'off', protected: bitlocker === 'on' || efsOn === true, can_encrypt_folder: !efsOn };
    }
    if (process.platform === 'linux') {
      const src = (run('findmnt', ['-no', 'SOURCE', '--target', dir]) || '').trim();
      const tree = src ? run('lsblk', ['-sno', 'TYPE', src]) : null;
      const luks = tree ? /\bcrypt\b/.test(tree) : null;
      return { platform: 'linux', folder: dir, device: src || null, luks: luks == null ? 'unknown' : luks ? 'on' : 'off', protected: luks === true, can_encrypt_folder: false };
    }
    if (process.platform === 'darwin') {
      const fv = run('fdesetup', ['status']);
      return { platform: 'mac', folder: dir, filevault: fv ? (/On/.test(fv) ? 'on' : 'off') : 'unknown', protected: !!(fv && /On/.test(fv)), can_encrypt_folder: false };
    }
    return { platform: process.platform, folder: dir, protected: false, can_encrypt_folder: false };
  }

  app.get('/api/security/status', adminOnly, wrap(() => ({
    disk: diskStatus(),
    https: { enabled: !!server, port: server ? HTTPS_PORT : null, urls: server ? ['localhost', ...lanIps()].map(h => `https://${h}:${HTTPS_PORT}`) : [], certificate: fs.existsSync(CRT) ? '/api/public/medicore-certificate.crt' : null },
  })));
  // switch HTTPS on for the next start (the launcher restarts MediCore); the certificate is made straight away
  app.post('/api/security/https', adminOnly, wrap(req => {
    if (process.env.MEDICORE_CLOUD === '1') fail('The Pentarch cloud server already uses HTTPS.');
    fs.mkdirSync(TLS_DIR, { recursive: true });
    if (req.body.enabled) { ensureCert(); fs.writeFileSync(FLAG, new Date().toISOString()); } else fs.rmSync(FLAG, { force: true });
    audit(req, `HTTPS on the LAN ${req.body.enabled ? 'switched on' : 'switched off'}`, 'security', null);
    const port = req.body.enabled ? startHttps(H.app) : null;
    return { ok: true, running: !!server, port: port || (server ? HTTPS_PORT : null) };
  }));
  // Windows only: EFS-encrypt the data folder for the Windows account that runs MediCore
  app.post('/api/security/encrypt-folder', adminOnly, wrap(req => {
    if (process.platform !== 'win32') fail('One-click folder encryption is for Windows. On Linux keep the data folder on an encrypted (LUKS) drive; see the manual.');
    const out = run('cipher', ['/e', '/s:' + D.DATA_DIR]);
    if (out == null) fail('Windows did not allow folder encryption here (Home editions have no EFS). Switch on BitLocker or Device encryption in Windows Settings instead.');
    audit(req, 'data folder encrypted with EFS', 'security', null);
    return { ok: true, status: diskStatus() };
  }));
  // public: the certificate, so staff can install it on their phones and stop the browser warning
  app.get('/api/public/medicore-certificate.crt', (req, res) => {
    if (!fs.existsSync(CRT)) return res.status(404).send('HTTPS is not switched on for this MediCore.');
    res.type('application/x-x509-ca-cert').set('content-disposition', 'attachment; filename="medicore.crt"').send(fs.readFileSync(CRT));
  });
  return { startHttps, diskStatus, HTTPS_PORT };
};
