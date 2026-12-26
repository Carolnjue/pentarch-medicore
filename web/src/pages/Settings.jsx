import { LicencePanel } from '../shared/Licence';
import React, { useContext, useState } from 'react';
import { api, getSession, getBranchId } from '../api';
import { ConfigContext, ROLES } from '../App';
import QRCode from 'qrcode';
import { useData, Field, Tabs, Badge, act, money, PageHead, Tip, Modal, Icon, toast } from '../ui';
import { TypeCards, ModuleOptions } from './Onboard';

export default function Settings({ reload, refreshProfile }) {
  const c = useContext(ConfigContext);
  const admin = ['admin', 'superadmin'].includes(c.user.role);
  const [tab, setTab] = useState(admin ? 'facility' : 'account');
  return (
    <div className="page">
      <PageHead icon="settings" title="Settings" sub={`${c.facility_name} · ${c.type} · lab ${c.lab} · imaging ${c.imaging} · ${c.billing_mode} billing`} />
      <Tabs value={tab} onChange={setTab} tabs={[admin && ['facility', 'Facility details'], admin && ['type', 'Type & services'], admin && ['prices', 'Service prices'], admin && ['users', 'Staff & access'],
        admin && ['data', 'Data & backup'], admin && ['licence', 'Licence'], ['account', 'My account'], ['network', 'Other devices']]} />
      {tab === 'licence' && <LicencePanel />}
      {tab === 'facility' && <Facility reload={reload} refreshProfile={refreshProfile} />}
      {tab === 'type' && <TypeServices reload={reload} refreshProfile={refreshProfile} />}
      {tab === 'prices' && <Prices />}
      {tab === 'users' && <Users />}
      {tab === 'data' && <Data reload={reload} />}
      {tab === 'account' && <Account />}
      {tab === 'network' && <Network />}
    </div>
  );
}

function Facility({ reload, refreshProfile }) {
  const c = useContext(ConfigContext);
  const [f, setF] = useState({ ...c, partners: (c.partners || []).join('\n') });
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const save = async () => {
    const { user, reload: _r, session, branch, branches, ...rest } = f;
    await act(() => api.put('/config', { ...rest, partners: f.partners.split('\n').map(s => s.trim()).filter(Boolean) }), 'Settings saved');
    await refreshProfile(); reload();
  };
  return <div className="card stack">
    <div className="fields">
      <Field label="Facility name"><input value={f.facility_name} onChange={e => set('facility_name', e.target.value)} /></Field>
      <Field label="Tagline (website)"><input value={f.tagline || ''} onChange={e => set('tagline', e.target.value)} /></Field>
      <Field label="Phone"><input value={f.phone || ''} onChange={e => set('phone', e.target.value)} /></Field>
      <Field label="Email"><input value={f.email || ''} onChange={e => set('email', e.target.value)} /></Field>
      <Field label="Location"><input value={f.location || ''} onChange={e => set('location', e.target.value)} /></Field>
      <Field label="KMHFR facility code"><input value={f.kmhfr || ''} onChange={e => set('kmhfr', e.target.value)} /></Field>
      <Field label="KRA PIN"><input value={f.kra_pin || ''} onChange={e => set('kra_pin', e.target.value)} /></Field>
      <Field label="Brand colour"><input type="color" value={f.color || '#0f766e'} onChange={e => set('color', e.target.value)} style={{ height: 40, padding: 3 }} /></Field>
      <Field label="M-Pesa Till number" hint="Printed on receipts"><input value={f.till || ''} onChange={e => set('till', e.target.value)} placeholder="e.g. 5123456" /></Field>
      <Field label="M-Pesa Paybill and account"><input value={f.paybill || ''} onChange={e => set('paybill', e.target.value)} placeholder="e.g. 247247 · Acc 0712345678" /></Field>
      <Field label="Target markup over cost (%)" hint="Used to suggest selling prices when costs change"><input type="number" value={f.default_markup ?? 33} onChange={e => set('default_markup', Number(e.target.value))} /></Field>
      <Field label="Owner's WhatsApp (for the daily summary)"><input value={f.owner_whatsapp || ''} onChange={e => set('owner_whatsapp', e.target.value)} placeholder="e.g. 0712 345 678" inputMode="tel" /></Field>
      <Field label="Receipt footer" span={2}><input value={f.receipt_footer || ''} onChange={e => set('receipt_footer', e.target.value)} placeholder="e.g. Goods once sold are not returnable unless faulty. Get well soon!" /></Field>
    </div>
    <Field label="Partner labs, imaging centres and referral hospitals (one per line)"><textarea value={f.partners} onChange={e => set('partners', e.target.value)} /></Field>
    <div className="row" style={{ gap: 18 }}>
      <label className="check"><input type="checkbox" checked={!!f.auto_checkout} onChange={e => set('auto_checkout', e.target.checked)} />Close the visit automatically once the bill is fully paid</label>
      <label className="check"><input type="checkbox" checked={f.web_shop !== false} onChange={e => set('web_shop', e.target.checked)} />Medicine shop on the website</label>
      <label className="check"><input type="checkbox" checked={!!f.require_shift} onChange={e => set('require_shift', e.target.checked)} />Cashiers must open a shift (cash drawer) before selling</label>
    </div>
    <div><button className="primary" onClick={save}>Save details</button></div>
  </div>;
}

function TypeServices({ reload, refreshProfile }) {
  const c = useContext(ConfigContext);
  const [boot] = useData('/bootstrap');
  const [o, setO] = useState({ type: c.type, lab: c.lab, imaging: c.imaging, consultation: c.consultation, procedures: c.procedures, maternity: c.maternity, admissions: c.admissions, beds: c.beds, theatre: c.theatre, billing_mode: c.billing_mode });
  const set = (k, v) => setO(x => ({ ...x, [k]: v }));
  const pickType = t => { const d = boot?.types[t]?.defaults || {}; setO(x => ({ ...x, type: t, admissions: d.admissions, maternity: d.maternity, theatre: d.theatre, beds: x.beds || d.beds, lab: x.lab === 'none' ? d.lab : x.lab, imaging: x.imaging === 'none' ? d.imaging : x.imaging })); };
  const save = async () => { await act(() => api.put('/config', o), 'Saved. Menus updated for the new setup.'); await refreshProfile(); reload(); };
  return <div className="card stack">
    <Tip id="typeswitch">You can switch between pharmacy, clinic and hospital at any time. <b>No data is lost</b>: patients, stock, bills and history stay. Only the menus and modules change. Wards are created automatically when admissions are switched on.</Tip>
    <TypeCards value={o.type} onPick={pickType} />
    <ModuleOptions type={o.type} o={o} set={set} />
    <div><button className="primary" onClick={save}>Save type and services</button></div>
  </div>;
}

function Prices() {
  const [cat, reload] = useData('/catalogue');
  const [adding, setAdding] = useState(null);
  if (!cat) return null;
  return <div className="stack">
    <div className="row"><Tip id="prices">Change a price and click away to save. Lab prices are under Laboratory → Test menu; medicine prices under Pharmacy → Inventory.</Tip></div>
    <div className="row"><button className="primary" onClick={() => setAdding({ category: 'procedure' })}><Icon name="plus" size={15} />Add service</button></div>
    {['consultation', 'procedure', 'bed', 'other'].map(k => {
      const list = cat.services.filter(s => s.category === k);
      if (!list.length) return null;
      return <div key={k} className="tablewrap"><table className="table">
        <thead><tr><th style={{ textTransform: 'capitalize' }}>{k === 'bed' ? 'Inpatient' : k} services</th><th className="num">Price (KES)</th></tr></thead>
        <tbody>{list.map(s => <tr key={s.id}><td>{s.name}</td><td className="num"><input type="number" defaultValue={s.price} style={{ width: 130, textAlign: 'right' }}
          onBlur={async e => { if (Number(e.target.value) !== s.price) { await act(() => api.put('/services/' + s.id, { price: Number(e.target.value) }), `${s.name}: ${money(e.target.value)}`); reload(); } }} /></td></tr>)}</tbody>
      </table></div>;
    })}
    {adding && <Modal title="Add a service" onClose={() => setAdding(null)} footer={<><button onClick={() => setAdding(null)}>Cancel</button><button className="primary" disabled={!adding.name} onClick={async () => { await act(() => api.post('/services', adding), 'Service added'); setAdding(null); reload(); }}>Add</button></>}>
      <div className="fields"><Field label="Name" span={2}><input autoFocus onChange={e => setAdding({ ...adding, name: e.target.value })} /></Field>
        <Field label="Type"><select value={adding.category} onChange={e => setAdding({ ...adding, category: e.target.value })}><option value="consultation">Consultation</option><option value="procedure">Procedure</option><option value="bed">Inpatient</option><option value="other">Other</option></select></Field>
        <Field label="Price (KES)"><input type="number" onChange={e => setAdding({ ...adding, price: e.target.value })} /></Field></div>
    </Modal>}
  </div>;
}

function Users() {
  const c = useContext(ConfigContext);
  const [users, reload] = useData('/org/users');
  const [edit, setEdit] = useState(null);
  const branchName = id => c.branches.find(b => b.id === id)?.name || 'All branches';
  const save = async () => {
    if (edit.id) await act(() => api.put('/org/users/' + edit.id, edit), 'Staff member updated');
    else await act(() => api.post('/org/users', edit), `Added ${edit.name}`);
    setEdit(null); reload();
  };
  return <div className="stack">
    <Tip id="users">Each person signs in with their own username and PIN, so every action in the audit trail is theirs. Limit someone to one branch, or leave it on all branches. Roles decide which menus they see.</Tip>
    <div className="row"><button className="primary" onClick={() => setEdit({ role: 'reception', branch_id: null })}><Icon name="plus" size={15} />Add staff member</button></div>
    <div className="tablewrap"><table className="table">
      <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Branch</th><th>Status</th><th /></tr></thead>
      <tbody>{(users || []).map(u => <tr key={u.id}><td><b>{u.name}</b></td><td>{u.username}</td><td><Badge tone="brand">{ROLES.find(r => r[0] === u.role)?.[1] || u.role}</Badge></td><td>{branchName(u.branch_id)}</td>
        <td>{u.active ? <Badge tone="good">Active</Badge> : <Badge>Disabled</Badge>} {u.mfa ? <Badge tone="info">Two-step</Badge> : null}</td><td><button className="sm" onClick={() => setEdit({ ...u })}>Edit</button></td></tr>)}</tbody>
    </table></div>
    {edit && <Modal title={edit.id ? `Edit ${edit.name}` : 'Add staff member'} onClose={() => setEdit(null)} footer={<><button onClick={() => setEdit(null)}>Cancel</button><button className="primary" disabled={!edit.name || (!edit.id && (!edit.username || !edit.pin))} onClick={save}>Save</button></>}>
      <div className="fields">
        <Field label="Full name *"><input value={edit.name || ''} onChange={e => setEdit({ ...edit, name: e.target.value })} autoFocus /></Field>
        {!edit.id && <Field label="Username *"><input value={edit.username || ''} onChange={e => setEdit({ ...edit, username: e.target.value.toLowerCase().replace(/\s/g, '') })} autoCapitalize="none" /></Field>}
        <Field label="Role"><select value={edit.role} onChange={e => setEdit({ ...edit, role: e.target.value })}>{ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Branch"><select value={edit.branch_id || ''} onChange={e => setEdit({ ...edit, branch_id: e.target.value ? Number(e.target.value) : null })}><option value="">All branches</option>{c.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label={edit.id ? 'New PIN (leave blank to keep)' : 'PIN (4–8 digits) *'}><input type="password" inputMode="numeric" value={edit.pin || ''} onChange={e => setEdit({ ...edit, pin: e.target.value.replace(/\D/g, '') })} /></Field>
      </div>
      {edit.id && <label className="check mt"><input type="checkbox" checked={!!edit.active} onChange={e => setEdit({ ...edit, active: e.target.checked ? 1 : 0 })} />Account active (untick when someone leaves)</label>}
      {edit.id && edit.mfa ? <label className="check mt"><input type="checkbox" checked={!!edit.reset_mfa} onChange={e => setEdit({ ...edit, reset_mfa: e.target.checked })} />Reset two-step sign-in (lost or new phone). They set it up again after signing in.</label> : null}
    </Modal>}
  </div>;
}

function Data({ reload }) {
  const c = useContext(ConfigContext);
  const [confirm, setConfirm] = useState(null);
  const [zero, setZero] = useState(true);
  const clear = async () => {
    const r = await act(() => api.post('/branch/clear-sample', { confirm, zero_stock: zero }));
    toast(r.demo_staff_disabled ? `Sample data removed. ${r.demo_staff_disabled} demo staff sign-ins were switched off; add your real staff under Staff.` : 'Sample data removed. The branch is ready for real use.');
    setConfirm(null); reload(); window.location.hash = '#/';
  };
  return <div className="stack">
    <div className="card stack">
      <h3>Start real use</h3>
      <p>Remove all sample patients, visits, lab results, prescriptions, bills, payments, appointments and website orders from <b>{c.facility_name}</b>.
        The medicine catalogue, lab menu, prices, wards, settings and staff accounts stay.</p>
      <label className="check"><input type="checkbox" checked={zero} onChange={e => setZero(e.target.checked)} />Also set all stock to zero (recommended, then receive your real stock)</label>
      <div><button className="danger" onClick={() => setConfirm('')}>Remove sample data…</button></div>
    </div>
    <BackupCard reload={reload} />
    <SecurityCard />
    {confirm !== null && <Modal title="Remove sample data?" onClose={() => setConfirm(null)} footer={<><button onClick={() => setConfirm(null)}>Cancel</button><button className="danger solid" disabled={confirm !== 'DELETE'} onClick={clear}>Remove permanently</button></>}>
      <p>This cannot be undone. Type <b>DELETE</b> to confirm.</p>
      <div className="mt"><input value={confirm} onChange={e => setConfirm(e.target.value)} autoFocus /></div>
    </Modal>}
  </div>;
}

// two-step sign-in with an authenticator app: scan the QR code, enter the code to confirm
function TwoStep() {
  const c = useContext(ConfigContext);
  const [on, setOn] = useState(!!c.user.mfa);
  const [setup, setSetup] = useState(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const start = async () => { const r = await act(() => api.post('/me/mfa/setup')); setSetup(r); setQr(await QRCode.toDataURL(r.uri, { margin: 1, width: 180 })); };
  const enable = async () => { await act(() => api.post('/me/mfa/enable', { code }), 'Two-step sign-in is on'); setOn(true); setSetup(null); setCode(''); };
  const disable = async () => { await act(() => api.post('/me/mfa/disable', { pin }), 'Two-step sign-in switched off'); setOn(false); setPin(''); };
  return <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 14 }}>
    <h3>Two-step sign-in</h3>
    {on ? <><p className="muted small" style={{ margin: 0 }}><Badge tone="good">On</Badge> Signing in needs your PIN and the 6-digit code from your authenticator app.</p>
      <div className="row"><input type="password" inputMode="numeric" placeholder="Your PIN" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} style={{ maxWidth: 160 }} /><button disabled={pin.length < 4} onClick={disable}>Switch off</button></div></>
      : !setup ? <><p className="muted small" style={{ margin: 0 }}>Adds a code from Google or Microsoft Authenticator on your phone, so a PIN seen over someone's shoulder is not enough. Strongly advised for administrators.</p>
        <div><button className="primary" onClick={start}>Set up two-step sign-in</button></div></>
      : <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {qr && <img src={qr} alt="QR code for your authenticator app" width="180" height="180" style={{ border: '1px solid var(--line)', borderRadius: 8 }} />}
        <div className="stack" style={{ flex: 1, minWidth: 220 }}>
          <p className="small" style={{ margin: 0 }}>1. In your authenticator app, add an account and scan this code. If you cannot scan, type this key: <code style={{ wordBreak: 'break-all' }}>{setup.secret}</code></p>
          <p className="small" style={{ margin: 0 }}>2. Enter the 6-digit code it shows.</p>
          <div className="row"><input inputMode="numeric" maxLength={6} placeholder="6 digits" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} style={{ maxWidth: 140, letterSpacing: '.2em' }} /><button className="primary" disabled={code.length !== 6} onClick={enable}>Confirm</button></div>
        </div></div>}
  </div>;
}

function Account() {
  const c = useContext(ConfigContext);
  const [f, setF] = useState({});
  const save = async () => { await act(() => api.post('/me/pin', f), 'PIN changed'); setF({}); };
  return <div className="card stack" style={{ maxWidth: 520 }}>
    <h3>{c.user.name}</h3>
    <p className="muted">Username <b>{c.user.username}</b> · role {c.user.role}</p>
    <div className="fields">
      <Field label="Current PIN"><input type="password" inputMode="numeric" value={f.old_pin || ''} onChange={e => setF({ ...f, old_pin: e.target.value })} /></Field>
      <Field label="New PIN (4–8 digits)"><input type="password" inputMode="numeric" value={f.new_pin || ''} onChange={e => setF({ ...f, new_pin: e.target.value.replace(/\D/g, '') })} /></Field>
    </div>
    <div><button className="primary" disabled={!f.old_pin || !f.new_pin} onClick={save}>Change PIN</button></div>
    <TwoStep />
  </div>;
}

function Network() {
  const [cfg] = useData('/config');
  return <div className="card stack">
    <h3>Use MediCore on other computers, tablets and phones</h3>
    {cfg?.cloud ? <><p>This MediCore runs online. On any computer, tablet or phone, open this address and sign in with your own username and PIN:</p>
      <code style={{ fontSize: 17, padding: '8px 12px', background: 'var(--brand-soft)', borderRadius: 8, alignSelf: 'flex-start' }}>{cfg.public_url || location.origin}</code>
      <p className="muted">Add staff under Staff &amp; access so each person signs in as themselves.</p></> : <>
    <p>Only the main computer runs MediCore. Other devices <b>do not need Node.js or any installation</b>: connect them to the same Wi-Fi or office network and open this address in Chrome, Edge or Safari:</p>
    {(cfg?.lan || []).map(a => <code key={a} style={{ fontSize: 17, padding: '8px 12px', background: 'var(--brand-soft)', borderRadius: 8, alignSelf: 'flex-start' }}>{a}</code>)}
    <p className="muted">Tip: ask the router to always give the main computer the same IP address (a "DHCP reservation"), so this address never changes. Bookmark it on each device.</p>
    <p className="muted">The facility website for this branch is the same address followed by <code>/site</code>.</p></>}
    <h3 className="mt">Integrations</h3>
    <div className="row">{['M-Pesa Daraja', 'KRA eTIMS', 'SHA claims', 'DHA HIE (AfyaConnect)', 'KHIS / DHIS2', 'SMS reminders'].map(x => <Badge key={x} tone="warn">{x}: demo</Badge>)}</div>
  </div>;
}

// How the records on this computer are protected: disk encryption status and HTTPS for the other devices
function SecurityCard() {
  const [d, reload] = useData('/security/status');
  if (!d) return null;
  const k = d.disk, tone = v => v === 'on' ? 'good' : v === 'off' ? 'bad' : '';
  const word = v => v === 'on' ? 'On' : v === 'off' ? 'Off' : 'Not known';
  const https = async on => { const r = await act(() => api.post('/security/https', { enabled: on }), on ? 'HTTPS switched on' : 'HTTPS switched off for the next start'); reload(); return r; };
  return <div className="card stack">
    <h3>Protection on this computer</h3>
    <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
      {k.platform === 'windows' && <><Badge tone={tone(k.bitlocker)}>BitLocker: {word(k.bitlocker)}</Badge><Badge tone={tone(k.efs)}>Folder encryption (EFS): {word(k.efs)}</Badge></>}
      {k.platform === 'linux' && <Badge tone={tone(k.luks)}>Encrypted drive (LUKS): {word(k.luks)}</Badge>}
      {k.platform === 'mac' && <Badge tone={tone(k.filevault)}>FileVault: {word(k.filevault)}</Badge>}
      <Badge tone={d.https.enabled ? 'good' : 'bad'}>HTTPS for other devices: {d.https.enabled ? 'On' : 'Off'}</Badge>
    </div>
    <p className="muted small" style={{ margin: 0 }}>{k.protected ? 'The records folder is encrypted, so a stolen computer or hard disk does not expose patient data.' : 'The records folder is not encrypted. If this computer is stolen, the patient records can be read. Switch on BitLocker (Windows Pro) or Device encryption in Windows Settings, or encrypt the folder below.'} <span className="faint">Folder: {k.folder}</span></p>
    {k.can_encrypt_folder && !k.protected && <div><button onClick={async () => { await act(() => api.post('/security/encrypt-folder'), 'Records folder encrypted for this Windows account'); reload(); }}>Encrypt the records folder (Windows EFS)</button></div>}
    <p className="muted small" style={{ margin: 0 }}>HTTPS protects PINs and records travelling over the facility Wi-Fi. MediCore makes its own certificate for this computer; each phone or tablet installs it once.</p>
    <div className="row" style={{ flexWrap: 'wrap' }}>
      {!d.https.enabled ? <button className="primary" onClick={() => https(true)}>Use HTTPS on the LAN</button> : <button onClick={() => https(false)}>Stop using HTTPS after the next restart</button>}
      {d.https.certificate && <a className="btn" href={d.https.certificate}>Download certificate for staff devices</a>}
    </div>
    {d.https.enabled && <p className="small" style={{ margin: 0 }}>Secure addresses: {d.https.urls.map(u => <code key={u} style={{ marginRight: 8 }}>{u}</code>)}</p>}
  </div>;
}

// Download a backup of every branch, and restore from one
function BackupCard({ reload }) {
  const c = useContext(ConfigContext);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState(null);
  const [confirm, setConfirm] = useState('');
  const [pw, setPw] = useState({ a: '', b: '' });
  const [rpw, setRpw] = useState('');
  const [auto] = useData('/backup/auto');
  const last = c.last_backup;
  const days = last ? Math.floor((Date.now() - new Date(last)) / 864e5) : null;
  const download = async () => {
    if (pw.a.length < 8) return toast('Choose a backup password of at least 8 characters', true);
    if (pw.a !== pw.b) return toast('The two backup passwords do not match', true);
    setBusy(true);
    try {
      const s = getSession();
      const r = await fetch('/api/backup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': s?.token || '', 'x-branch': getBranchId() || '' }, body: JSON.stringify({ password: pw.a }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Backup failed');
      const name = (r.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'MediCore-backup.mcbak';
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = name; a.click();
      toast('Encrypted backup downloaded. Copy it to a flash drive or Google Drive, and keep the password somewhere safe.'); setPw({ a: '', b: '' }); reload?.();
    } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const restore = async () => {
    setBusy(true);
    try {
      const s = getSession();
      const r = await fetch('/api/restore', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-token': s?.token || '', 'x-branch': getBranchId() || '', 'x-backup-password': encodeURIComponent(rpw) }, body: file });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Restore failed');
      toast(`Restored the backup made ${new Date(d.made_at).toLocaleString('en-KE')}`); setFile(null); setConfirm(''); setTimeout(() => location.reload(), 1200);
    } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  return <div className="card stack">
    <h3>Backup</h3>
    <p className="muted" style={{ margin: 0 }}>One encrypted file holds every branch's patients, stock, sales and settings. Nobody can open it without the backup password, so write the password down and keep it apart from the file. Keep a copy away from this computer, on a flash drive or Google Drive, so a stolen or broken computer does not take your records with it.</p>
    <div className="row" style={{ flexWrap: 'wrap' }}>
      <input type="password" autoComplete="new-password" aria-label="Backup password" placeholder="Backup password (8+ characters)" value={pw.a} onChange={e => setPw({ ...pw, a: e.target.value })} style={{ maxWidth: 240 }} />
      <input type="password" autoComplete="new-password" aria-label="Repeat backup password" placeholder="Repeat password" value={pw.b} onChange={e => setPw({ ...pw, b: e.target.value })} style={{ maxWidth: 200 }} />
      <button className="primary" disabled={busy} onClick={download}><Icon name="upload" size={15} />{busy ? 'Working…' : 'Download backup now'}</button>
      <span className={'small ' + (days == null || days > 7 ? '' : 'muted')} style={{ color: days == null || days > 7 ? 'var(--bad)' : null }}>{last ? `Last backup ${days === 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago'}` : 'No backup made yet'}</span>
    </div>
    {auto && <p className="small muted" style={{ margin: 0 }}><Icon name="check" size={13} /> {auto.cloud ? "Pentarch also keeps" : "MediCore also keeps"} an automatic copy every day for 7 days{auto.cloud ? "" : <> in the <code>{"data\\backups"}</code> folder</>}{auto.days?.length ? `, latest ${auto.days[0]}` : ''}. That copy protects against a damaged file, not a lost computer, so still download your own.</p>}
    <details><summary className="small">Restore from a backup file</summary>
      <div className="stack mt">
        <p className="small" style={{ margin: 0 }}>Restoring replaces everything in this facility's branches with the copy in the file. Use it after moving to a new computer or recovering from a fault.</p>
        <input type="file" accept=".mcbak" onChange={e => setFile(e.target.files[0] || null)} />
        {file && <div className="row" style={{ flexWrap: 'wrap' }}><input type="password" aria-label="Backup password for this file" placeholder="Backup password" value={rpw} onChange={e => setRpw(e.target.value)} style={{ maxWidth: 200 }} /><input placeholder="Type RESTORE to confirm" value={confirm} onChange={e => setConfirm(e.target.value)} style={{ maxWidth: 220 }} /><button className="danger" disabled={busy || confirm !== 'RESTORE'} onClick={restore}>Restore {file.name}</button></div>}
      </div>
    </details>
  </div>;
}
