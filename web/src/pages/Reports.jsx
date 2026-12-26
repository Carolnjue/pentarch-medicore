import React, { useContext, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { api } from '../api';
import { ConfigContext } from '../App';
import { useData, Tabs, Stat, Badge, money, fmtDate, fmtDT, Empty, todayISO, Icon, localDay } from '../ui';

const minus = n => localDay(Date.now() - n * 864e5);
function csv(name, rows) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const body = [keys.join(','), ...rows.map(r => keys.map(k => `"${String(r[k] ?? '').replace(/"/g, '""')}"`).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/csv' }));
  a.download = name; a.click();
}

export default function Reports() {
  const c = useContext(ConfigContext);
  const owner = ['admin', 'superadmin'].includes(c.user?.role);
  const [tab, setTab] = useState(owner ? 'daily' : 'finance');
  return (
    <div className="page">
      <div className="pagehead"><div><h1>Reports</h1><p className="sub">Management reports and MOH monthly summaries, generated from what staff already recorded.</p></div>
        <div className="actions"><button onClick={() => window.print()}><Icon name="print" size={15} />Print</button></div></div>
      <Tabs value={tab} onChange={setTab} tabs={[owner && ['daily', 'Daily summary'], owner && ['profit', 'Profit & loss'], ['finance', 'Revenue'], ['sales', 'Sales & cashiers'], ['stock', 'Stock'], ['moh705', 'MOH 705 (OPD morbidity)'], c.type !== 'pharmacy' && ['moh711', 'MOH 711 / service summary'], c.lab !== 'none' && ['lab', 'Lab workload'], owner && ['audit', 'Audit trail']]} />
      <div className="printable">
        {tab === 'daily' && <Daily />}
        {tab === 'profit' && <Profit />}
        {tab === 'finance' && <Finance />}
        {tab === 'sales' && <Sales />}
        {tab === 'stock' && <Stock />}
        {tab === 'moh705' && <Moh705 />}
        {tab === 'moh711' && <Moh711 />}
        {tab === 'lab' && <LabReport />}
        {tab === 'audit' && <Audit />}
      </div>
    </div>
  );
}

function Range({ from, to, setFrom, setTo }) {
  return <div className="row noprint" style={{ marginBottom: 14 }}>
    <input type="date" aria-label="From date" value={from} onChange={e => setFrom(e.target.value)} style={{ width: 170 }} /><span>to</span>
    <input type="date" aria-label="To date" value={to} onChange={e => setTo(e.target.value)} style={{ width: 170 }} />
    {[['Today', 0], ['7 days', 6], ['30 days', 29]].map(([l, n]) => <button key={l} className="sm" onClick={() => { setFrom(minus(n)); setTo(todayISO()); }}>{l}</button>)}
  </div>;
}

function Finance() {
  const [from, setFrom] = useState(minus(29));
  const [to, setTo] = useState(todayISO());
  const [d] = useData(`/reports/summary?from=${from}&to=${to}`, [from, to]);
  if (!d) return null;
  const total = d.byMethod.reduce((a, r) => a + r.amount, 0);
  return <div className="stack">
    <Range {...{ from, to, setFrom, setTo }} />
    <div className="grid g4">
      <Stat label="Collected" value={money(total)} hint={`${fmtDate(d.from)} – ${fmtDate(d.to)}`} />
      <Stat label="Visits" value={d.visits} />
      <Stat label="New patients" value={d.newPatients} />
      <Stat label="Debtors" value={money(d.debtors.reduce((a, b) => a + b.balance, 0))} hint={`${d.debtors.length} credit bills`} href="#/billing" />
    </div>
    <div className="card"><h3>Collections by day</h3><div style={{ height: 230 }}><ResponsiveContainer>
      <BarChart data={d.byDay}><CartesianGrid vertical={false} stroke="#e2e8f0" /><XAxis dataKey="day" fontSize={11} tickFormatter={x => x.slice(5)} tickLine={false} axisLine={false} />
        <YAxis fontSize={11} tickLine={false} axisLine={false} tickFormatter={v => v >= 1000 ? Math.round(v / 1000) + 'k' : v} /><Tooltip formatter={v => money(v)} />
        <Bar dataKey="amount" fill="var(--brand)" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div></div>
    <div className="grid g3">
      <div className="card"><h3>By payment method</h3><table className="table"><tbody>{d.byMethod.map(r => <tr key={r.method}><td style={{ textTransform: 'uppercase' }}>{r.method}</td><td className="faint small">{r.n} payments</td><td className="num">{money(r.amount)}</td></tr>)}</tbody></table></div>
      <div className="card"><h3>By service type</h3><table className="table"><tbody>{d.byKind.map(r => <tr key={r.kind}><td style={{ textTransform: 'capitalize' }}>{r.kind}</td><td className="num">{money(r.amount)}</td></tr>)}</tbody></table></div>
      <div className="card"><h3>By cashier</h3><table className="table"><tbody>{d.byUser.map(r => <tr key={r.by_user}><td>{r.by_user}</td><td className="faint small">{r.n}</td><td className="num">{money(r.amount)}</td></tr>)}</tbody></table></div>
    </div>
    <div className="card"><h3>Top-selling medicines</h3><table className="table"><thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Revenue</th></tr></thead>
      <tbody>{d.topItems.map(r => <tr key={r.description}><td>{r.description}</td><td className="num">{r.qty}</td><td className="num">{money(r.amount)}</td></tr>)}</tbody></table></div>
  </div>;
}

function Stock() {
  const [d] = useData('/reports/stock');
  if (!d) return null;
  return <div className="stack">
    <div className="grid g4">
      <Stat label="Stock value (cost)" value={money(d.totalValue)} />
      <Stat label="Stock value (retail)" value={money(d.totalRetail)} hint={`Potential margin ${money(d.totalRetail - d.totalValue)}`} />
      <Stat label="Below reorder level" value={d.items.filter(i => i.stock <= i.reorder_level).length} tone="warn" href="#/pharmacy" />
      <Stat label="Expiring in 90 days" value={d.nearExpiry.length} hint={`${d.expired.length} batches already expired`} tone={d.nearExpiry.length ? 'warn' : null} />
    </div>
    <div className="card"><div className="cardhead"><h3>Near expiry and expired</h3></div>
      <table className="table"><thead><tr><th>Item</th><th>Batch</th><th>Expiry</th><th className="num">Qty</th></tr></thead>
        <tbody>{[...d.expired, ...d.nearExpiry].map(b => <tr key={b.id}><td>{b.name}</td><td>{b.batch_no}</td><td>{fmtDate(b.expiry)} {b.expiry < todayISO() ? <Badge tone="bad">Expired</Badge> : <Badge tone="warn">Soon</Badge>}</td><td className="num">{b.qty}</td></tr>)}</tbody></table>
      {!d.expired.length && !d.nearExpiry.length && <Empty>Nothing expiring in the next 90 days.</Empty>}</div>
    <div className="card"><div className="cardhead"><h3>Reorder list</h3><button className="sm right noprint" onClick={() => csv('reorder-list.csv', d.items.filter(i => i.stock <= i.reorder_level).map(i => ({ item: i.name, stock: i.stock, reorder_level: i.reorder_level, suggested_order: i.reorder_level * 2 - i.stock })))}>Download CSV</button></div>
      <table className="table"><thead><tr><th>Item</th><th className="num">In stock</th><th className="num">Reorder level</th><th className="num">Suggested order</th></tr></thead>
        <tbody>{d.items.filter(i => i.stock <= i.reorder_level).map(i => <tr key={i.id}><td>{i.name}</td><td className="num">{i.stock}</td><td className="num">{i.reorder_level}</td><td className="num"><b>{i.reorder_level * 2 - i.stock}</b></td></tr>)}</tbody></table></div>
  </div>;
}

function Moh705() {
  const c = useContext(ConfigContext);
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [sheet, setSheet] = useState('summary');
  const [d] = useData('/reports/moh705?month=' + month, [month]);
  if (!d) return null;
  const tot = d.lines.reduce((a, r) => ({ u: a.u + r.under5, o: a.o + r.over5 }), { u: 0, o: 0 });
  const days = Array.from({ length: d.days }, (_, i) => i + 1);
  const exportDaily = key => csv(`MOH705${key === 'days_u5' ? 'A' : 'B'}_${month}.csv`, d.lines.map(r => ({ disease: r.line, ...Object.fromEntries(days.map(n => [String(n), r[key][n] || 0])), total: key === 'days_u5' ? r.under5 : r.over5 })));
  return <div className="card">
    <div className="cardhead"><div><h3>MOH 705A / 705B · Outpatient morbidity summary</h3><p className="faint small">{c.facility_name} · KMHFR {c.kmhfr || 'not set'} · {month} · new cases, one final diagnosis per visit</p></div>
      <div className="right row noprint"><input type="month" aria-label="Month" value={month} onChange={e => setMonth(e.target.value)} style={{ width: 170 }} />
        <button className="sm" onClick={() => exportDaily('days_u5')}>705A CSV (daily)</button><button className="sm" onClick={() => exportDaily('days_o5')}>705B CSV (daily)</button></div></div>
    <Tabs value={sheet} onChange={setSheet} tabs={[['summary', 'MOH 705 lines'], ['705a', '705A by day'], ['705b', '705B by day'], ['dx', 'Diagnoses as written']]} />
    {sheet === 'summary' && <table className="table"><thead><tr><th>MOH 705 line</th><th className="num">705A: under 5</th><th className="num">705B: 5 and over</th><th className="num">Total</th></tr></thead>
      <tbody>{d.lines.map(r => <tr key={r.line} className={r.under5 + r.over5 ? '' : 'faint'}><td>{r.line}</td><td className="num">{r.under5}</td><td className="num">{r.over5}</td><td className="num"><b>{r.under5 + r.over5}</b></td></tr>)}
        <tr><td><b>Total</b></td><td className="num"><b>{tot.u}</b></td><td className="num"><b>{tot.o}</b></td><td className="num"><b>{tot.u + tot.o}</b></td></tr></tbody></table>}
    {(sheet === '705a' || sheet === '705b') && <><p className="phoneonly faint small">The day-by-day sheet has 31 columns. Open it on a computer or tablet, or use the CSV buttons.</p><div className="wideonly"><table className="table small daygrid"><thead><tr><th>Disease</th>{days.map(n => <th key={n} className="num">{n}</th>)}<th className="num">Total</th></tr></thead>
      <tbody>{d.lines.map(r => { const k = sheet === '705a' ? 'days_u5' : 'days_o5'; return <tr key={r.line}><td style={{ whiteSpace: 'nowrap' }}>{r.line}</td>{days.map(n => <td key={n} className="num">{r[k][n] || ''}</td>)}<td className="num"><b>{sheet === '705a' ? r.under5 : r.over5}</b></td></tr>; })}</tbody></table></div></>}
    {sheet === 'dx' && <table className="table"><thead><tr><th>Diagnosis</th><th>ICD-10</th><th>Counted under</th><th className="num">Under 5</th><th className="num">5 and over</th></tr></thead>
      <tbody>{d.rows.map(r => <tr key={r.diagnosis}><td>{r.diagnosis}</td><td className="mono">{r.code}</td><td>{r.moh_line}</td><td className="num">{r.under5}</td><td className="num">{r.over5}</td></tr>)}</tbody></table>}
    {!d.rows.length && <Empty>No diagnoses recorded in {month}.</Empty>}
    <p className="faint small mt">Diagnoses are placed on MOH 705 lines from their ICD-10 code. Check "Diagnoses as written" before submitting to the sub-county HRIO by the 5th of the following month. Direct KHIS (DHIS2) upload is not yet available.</p>
  </div>;
}

function Moh711() {
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [d] = useData('/reports/moh711?month=' + month, [month]);
  if (!d) return null;
  const rows = [['ANC first visits', d.anc_first], ['ANC re-visits', d.anc_revisit], ['Deliveries', d.deliveries], ['Live births', d.live_births], ['Low birth weight (<2.5 kg)', d.low_birth_weight],
    ['Admissions', d.admissions], ['Discharges', d.discharges], ['Referrals out', d.referrals_out], ['Referrals in', d.referrals_in]];
  return <div className="card">
    <div className="cardhead"><h3>MOH 711 integrated service summary (selected indicators)</h3><input className="right noprint" type="month" aria-label="Month" value={month} onChange={e => setMonth(e.target.value)} style={{ width: 170 }} /></div>
    <table className="table"><tbody>{rows.map(([l, v]) => <tr key={l}><td>{l}</td><td className="num"><b>{v}</b></td></tr>)}</tbody></table>
  </div>;
}

function LabReport() {
  const [d] = useData(`/reports/summary?from=${minus(29)}&to=${todayISO()}`);
  if (!d) return null;
  return <div className="card"><h3>Lab workload, last 30 days (MOH 240 register summary)</h3>
    <table className="table"><thead><tr><th>Test</th><th className="num">Total</th><th className="num">Outsourced</th><th className="num">Avg. turnaround (in-house)</th></tr></thead>
      <tbody>{d.labs.map(r => <tr key={r.name}><td>{r.name}</td><td className="num">{r.n}</td><td className="num">{r.outsourced}</td><td className="num">{r.tat_min != null ? `${r.tat_min} min` : '-'}</td></tr>)}</tbody></table></div>;
}

function Audit() {
  const [rows] = useData('/audit');
  const [seal, setSeal] = useState(null);
  const check = async () => setSeal(await api.get('/audit/verify'));
  return <div className="stack">
    <div className="card row" style={{ flexWrap: 'wrap' }}>
      <div><b>Tamper seal</b><div className="faint small">Each entry is sealed to the one before it. If anyone edits or deletes an entry directly in the database, the check shows where.</div></div>
      <button className="right" onClick={check}>Check the seal</button>
      {seal && (seal.ok ? <Badge tone="good">Intact: {seal.checked} sealed entries{seal.unsealed ? `, ${seal.unsealed} older unsealed` : ''}</Badge>
        : <Badge tone="bad">Broken at entry #{seal.broken_at}: {seal.reason}. Take a backup now and call Pentarch support.</Badge>)}
    </div>
    <div className="tablewrap"><table className="table">
    <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Record</th></tr></thead>
    <tbody>{(rows || []).map(r => <tr key={r.id}><td className="small">{fmtDT(r.created_at)}</td><td>{r.user}</td><td>{r.action}</td><td className="small">{r.entity} #{r.entity_id}</td></tr>)}</tbody>
  </table>{rows && !rows.length && <Empty>No activity yet.</Empty>}<p className="faint small" style={{ padding: 10 }}>Every view or change of a patient record is logged (Data Protection Act, 2019). Review this list every quarter.</p></div></div>;
}

// ---------- profit and loss ----------
function Profit() {
  const [from, setFrom] = useState(minus(29)); const [to, setTo] = useState(todayISO());
  const [d] = useData(`/reports/profit?from=${from}&to=${to}`, [from, to]);
  return <div>
    <Range from={from} to={to} setFrom={setFrom} setTo={setTo} />
    {!d ? null : <>
      <div className="grid g4">
        <Stat icon="cash" label="Net sales" value={money(d.netSales)} hint={`after ${money(d.discounts)} discounts and ${money(d.refunds)} refunds`} />
        <Stat icon="box" label="Gross profit" value={money(d.gross)} hint={`${d.grossMargin}% margin · cost of goods ${money(d.cogs)}`} />
        <Stat icon="billing" label="Expenses" value={money(d.expenses)} hint={d.shrinkage ? `+ ${money(d.shrinkage)} stock written off` : 'rent, salaries, utilities…'} />
        <Stat icon="trend" label="Net profit" value={money(d.net)} tone={d.net < 0 ? 'warn' : null} hint={d.netSales ? `${Math.round(d.net / d.netSales * 100)}% of sales` : ''} />
      </div>
      <div className="grid g2 mt">
        <div className="card"><h3>Profit and loss statement</h3>
          <table className="table"><tbody>
            <tr><td>Sales</td><td className="num">{money(d.sales)}</td></tr>
            <tr><td className="muted">less discounts</td><td className="num">−{money(d.discounts)}</td></tr>
            <tr><td className="muted">less refunds</td><td className="num">−{money(d.refunds)}</td></tr>
            <tr><td><b>Net sales</b></td><td className="num"><b>{money(d.netSales)}</b></td></tr>
            <tr><td className="muted">less cost of medicines and supplies sold</td><td className="num">−{money(d.cogs)}</td></tr>
            <tr><td><b>Gross profit</b></td><td className="num"><b>{money(d.gross)}</b></td></tr>
            {d.expenseByCat.map(e => <tr key={e.category}><td className="muted">less {e.category.toLowerCase()}</td><td className="num">−{money(e.amount)}</td></tr>)}
            {d.shrinkage > 0 && <tr><td className="muted">less stock written off (damage, expiry, loss)</td><td className="num">−{money(d.shrinkage)}</td></tr>}
            <tr><td><b>Net profit</b></td><td className="num"><b style={{ color: d.net < 0 ? 'var(--bad)' : 'var(--good)' }}>{money(d.net)}</b></td></tr>
          </tbody></table>
          <p className="faint small">Services (consultation, lab, procedures) have no stock cost, so their full price counts as gross profit. Record staff and running costs under Billing → Expenses for an accurate net figure.</p></div>
        <div className="card"><h3>Where the money comes from</h3>
          <ResponsiveContainer width="100%" height={240}><BarChart data={d.bySource.map(x => ({ ...x, kind: x.kind[0].toUpperCase() + x.kind.slice(1) }))} layout="vertical" margin={{ left: 20 }}>
            <CartesianGrid strokeDasharray="3 3" horizontal={false} /><XAxis type="number" tickFormatter={v => (v / 1000).toFixed(0) + 'k'} /><YAxis type="category" dataKey="kind" width={90} /><Tooltip formatter={v => money(v)} /><Bar dataKey="amount" fill="var(--brand)" radius={[0, 6, 6, 0]} /></BarChart></ResponsiveContainer></div>
      </div>
      <div className="grid g2 mt">
        <div className="card"><div className="row"><h3>Most profitable items</h3><button className="sm right noprint" onClick={() => csv('item-profit.csv', d.items)}>Export</button></div>
          <table className="table small"><thead><tr><th>Item</th><th className="num">Revenue</th><th className="num">Cost</th><th className="num">Profit</th><th className="num">Margin</th></tr></thead>
            <tbody>{d.items.slice(0, 15).map(i => <tr key={i.id}><td>{i.name}</td><td className="num">{money(i.revenue)}</td><td className="num">{money(i.cost)}</td><td className="num"><b>{money(i.profit)}</b></td><td className="num">{i.margin}%</td></tr>)}</tbody></table>
          {!d.items.length && <Empty icon="box">No item sales in this period.</Empty>}</div>
        <div className="card"><h3>Dead stock (no sales in 90 days)</h3>
          <table className="table small"><thead><tr><th>Item</th><th>In stock</th><th className="num">Money tied up</th></tr></thead>
            <tbody>{d.dead.map(i => <tr key={i.id}><td>{i.name}</td><td>{i.stock_text}</td><td className="num">{money(i.value)}</td></tr>)}</tbody></table>
          {!d.dead.length && <Empty icon="box">Everything in stock sold at least once in 90 days.</Empty>}
          <p className="faint small">Return slow items to the supplier, transfer them to a busier branch, or stop reordering them.</p></div>
      </div>
      {d.worst.some(w => w.margin < 15) && <div className="card mt"><h3>Low-margin items to re-price</h3>
        <table className="table small"><tbody>{d.worst.filter(w => w.margin < 15).map(i => <tr key={i.id}><td>{i.name}</td><td className="num">{money(i.revenue)} sold</td><td className="num"><Badge tone={i.margin < 0 ? 'bad' : 'warn'}>{i.margin}% margin</Badge></td></tr>)}</tbody></table></div>}
    </>}
  </div>;
}

// ---------- daily sales, cashiers, hours ----------
function Sales() {
  const [from, setFrom] = useState(todayISO()); const [to, setTo] = useState(todayISO());
  const [d] = useData(`/reports/sales?from=${from}&to=${to}`, [from, to]);
  if (!d) return <Range from={from} to={to} setFrom={setFrom} setTo={setTo} />;
  const cashiers = {};
  d.byCashier.forEach(r => { cashiers[r.by_user] ||= { name: r.by_user, total: 0, n: 0 }; cashiers[r.by_user][r.method] = r.amount; cashiers[r.by_user].total += r.amount; cashiers[r.by_user].n += r.n; });
  const methods = [...new Set(d.byCashier.map(r => r.method))];
  return <div>
    <Range from={from} to={to} setFrom={setFrom} setTo={setTo} />
    <div className="grid g4"><Stat icon="billing" label="Receipts" value={d.receipts} /><Stat icon="cash" label="Taken" value={money(Object.values(cashiers).reduce((a, x) => a + x.total, 0))} />
      <Stat icon="undo" label="Refunds" value={money(d.refunds.reduce((a, r) => a + r.amount, 0))} hint={`${d.refunds.length} refund${d.refunds.length === 1 ? '' : 's'}`} />
      <Stat icon="queue" label="Shifts" value={d.shifts.length} hint={d.shifts.filter(s => s.variance).length ? `${d.shifts.filter(s => s.variance).length} not balanced` : 'all balanced'} tone={d.shifts.some(s => s.variance) ? 'warn' : null} /></div>
    <div className="grid g2 mt">
      <div className="card"><h3>By cashier</h3><table className="table small"><thead><tr><th>Cashier</th>{methods.map(m => <th key={m} className="num">{m === 'mpesa' ? 'M-Pesa' : m[0].toUpperCase() + m.slice(1)}</th>)}<th className="num">Total</th></tr></thead>
        <tbody>{Object.values(cashiers).map(x => <tr key={x.name}><td><b>{x.name}</b></td>{methods.map(m => <td key={m} className="num">{x[m] ? money(x[m]) : '-'}</td>)}<td className="num"><b>{money(x.total)}</b></td></tr>)}</tbody></table></div>
      <div className="card"><h3>Busy hours</h3><ResponsiveContainer width="100%" height={220}><BarChart data={d.byHour.map(h => ({ ...h, hour: h.hour + ':00' }))}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="hour" /><YAxis tickFormatter={v => (v / 1000).toFixed(0) + 'k'} /><Tooltip formatter={v => money(v)} /><Bar dataKey="amount" fill="var(--brand)" radius={[6, 6, 0, 0]} /></BarChart></ResponsiveContainer></div>
    </div>
    <div className="card mt"><div className="row"><h3>Items sold</h3><button className="sm right noprint" onClick={() => csv('items-sold.csv', d.items)}>Export</button></div>
      <table className="table small"><thead><tr><th>Item</th><th className="num">Quantity</th><th className="num">Amount</th></tr></thead><tbody>{d.items.map((i, k) => <tr key={k}><td>{i.description}</td><td className="num">{i.qty}</td><td className="num">{money(i.amount)}</td></tr>)}</tbody></table>
      {!d.items.length && <Empty icon="box">No item sales in this period.</Empty>}</div>
  </div>;
}

// The owner's end-of-day picture, ready to send on WhatsApp
function Daily() {
  const [day, setDay] = useState(todayISO());
  const [d] = useData('/reports/daily?date=' + day, [day]);
  const wa = d ? `https://wa.me/${(d.owner_whatsapp || '').replace(/\D/g, '').replace(/^0/, '254')}?text=${encodeURIComponent(d.text)}` : '#';
  return <div className="stack">
    <div className="row noprint">
      <input type="date" aria-label="Day" value={day} max={todayISO()} onChange={e => setDay(e.target.value)} style={{ width: 170 }} />
      {d && <><a className="btn primary right" href={wa} target="_blank" rel="noreferrer" onClick={() => { try { localStorage.setItem('mc_summary_sent', localDay()); } catch {} }}><Icon name="upload" size={15} />Send on WhatsApp</a>
        <button onClick={() => { navigator.clipboard?.writeText(d.text); }}>Copy text</button></>}
    </div>
    {!d ? <div className="card">Loading…</div> : <>
      <div className="grid g4">
        <Stat label="Collected" value={money(d.collected)} hint={`${d.receipts} receipts`} />
        <Stat label="Gross profit" value={money(d.gross)} hint={d.sales - d.refunds > 0 ? `on ${money(d.sales - d.refunds)} billed today · ${Math.round(d.gross / (d.sales - d.refunds) * 100)}% margin` : ''} />
        <Stat label="Expenses paid" value={money(d.expenses)} hint={d.refunds ? `Refunds ${money(d.refunds)}` : 'No refunds'} />
        <Stat label="Cash-up" value={d.shifts.length ? (d.shifts.every(x => x.variance === 0) ? 'Balanced' : money(d.shifts.reduce((a, x) => a + x.variance, 0))) : 'No shift closed'} hint={d.open.length ? `Still open: ${d.open.map(o => o.user).join(', ')}` : `${d.shifts.length} shift${d.shifts.length === 1 ? '' : 's'} closed`} />
      </div>
      <div className="grid g2">
        <div className="card"><h3>Payments</h3>{d.pay.length ? <table className="table"><tbody>{d.pay.map(p => <tr key={p.method}><td style={{ textTransform: 'capitalize' }}>{p.method === 'mpesa' ? 'M-Pesa' : p.method}</td><td className="num">{money(p.amount)}</td></tr>)}</tbody></table> : <Empty icon="cash">No payments on this day.</Empty>}
          <h3 style={{ marginTop: 18 }}>Top earners today</h3>{d.top.length ? <table className="table"><tbody>{d.top.map(t => <tr key={t.description}><td>{t.description}</td><td className="num">{money(t.amount)}</td></tr>)}</tbody></table> : <Empty icon="reports">No sales.</Empty>}</div>
        <div className="card"><h3>Needs attention</h3>
          <p className="small muted">{d.out_count} out of stock · {d.low_count - d.out_count} low · {d.expiring_count} batch{d.expiring_count === 1 ? '' : 'es'} expiring within 60 days ({money(d.expiring_value)} at cost)</p>
          <table className="table small"><tbody>
            {d.low.map(i => <tr key={'l' + i.name}><td>{i.name}</td><td>{i.out ? <Badge tone="bad">Out</Badge> : <Badge tone="warn">Low</Badge>}</td><td className="num">{i.stock_text}</td></tr>)}
            {d.expiring.map(b => <tr key={'e' + b.name + b.expiry}><td>{b.name}</td><td><Badge tone="warn">Expires {fmtDate(b.expiry)}</Badge></td><td className="num">{b.qty_text}</td></tr>)}
          </tbody></table></div>
      </div>
      <div className="card noprint"><h3>Message preview</h3><pre className="small" style={{ whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'inherit' }}>{d.text}</pre>
        {!d.owner_whatsapp && <p className="small muted">Tip: add the owner's WhatsApp number in Settings → Facility so this opens straight to their chat.</p>}</div>
    </>}
  </div>;
}
