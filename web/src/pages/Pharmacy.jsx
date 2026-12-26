import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { ConfigContext } from '../App';
import { useData, Modal, Field, Tabs, StatusBadge, Badge, act, money, fmtDate, fmtDT, fmtQty, Empty, todayISO, PageHead, Tip, Icon, Stat, takeTab, downloadCSV, escObj, localDay, maskDemo } from '../ui';
import { PayPanel, Receipt } from './Billing';
import ProductArt from '../shared/ProductArt';
import { ShiftBar, CustomerPicker, RefundDialog } from './Cash';
import { PurchaseOrders, Transfers, Labels, StockTake, Disposal, SupplierAccounts, Pricing } from './Stock';
import { Barcode, parseGS1, looksLikeCode } from '../shared/barcode';
import { toast } from '../ui';

const pl = (w, n) => n === 1 ? w : /(x|s|ch|sh)$/.test(w) ? w + 'es' : w + 's';

export default function Pharmacy() {
  const c = useContext(ConfigContext);
  const lead = ['admin', 'superadmin', 'pharmacist'].includes(c.user.role);
  const [tab, setTab] = useState(() => takeTab(['dispense', 'pos', 'inventory', 'po', 'suppliers', 'prices', 'transfers', 'count', 'disposal', 'labels', 'web', 'controlled']) || (c.user.role === 'cashier' ? 'pos' : 'dispense'));
  const [queue, reloadQ] = useData('/pharmacy/queue');
  const [orders, reloadO] = useData('/web-orders');
  const newOrders = (orders || []).filter(o => ['new', 'awaiting_review', 'confirmed'].includes(o.status)).length;
  return (
    <div className="page">
      <PageHead icon="pharmacy" title={c.type === 'pharmacy' ? 'Pharmacy & stock' : 'Pharmacy & stores'} sub="Stock is counted in single pieces. Selling 10 tablets from a box of 100 updates stock straight away." />
      <Tabs value={tab} onChange={setTab} tabs={[['dispense', `Prescriptions (${(queue || []).length})`], ['pos', 'Counter sale'], ['inventory', 'Inventory'], ['po', 'Purchase orders'], lead && ['suppliers', 'Suppliers'], lead && ['prices', 'Prices'],
        (c.branches || []).length > 1 && ['transfers', 'Transfers'], ['count', 'Stock take'], lead && ['disposal', 'Expired & disposal'], ['labels', 'Barcode labels'], ['web', `Website orders${newOrders ? ` (${newOrders})` : ''}`], ['controlled', 'Controlled drugs']]} />
      {tab === 'dispense' && <Dispense queue={queue} reload={reloadQ} />}
      {tab === 'pos' && <POS />}
      {tab === 'inventory' && <Inventory />}
      {tab === 'po' && <PurchaseOrders />}
      {tab === 'suppliers' && <SupplierAccounts />}
      {tab === 'prices' && <Pricing />}
      {tab === 'transfers' && <Transfers />}
      {tab === 'count' && <StockTake />}
      {tab === 'disposal' && <Disposal />}
      {tab === 'labels' && <Labels />}
      {tab === 'web' && <WebOrders orders={orders} reload={reloadO} />}
      {tab === 'controlled' && <Controlled />}
    </div>
  );
}

function Dispense({ queue, reload }) {
  const c = useContext(ConfigContext);
  const [sel, setSel] = useState({});
  const go = async g => {
    const ids = g.items.filter(i => sel[i.id] !== false && i.stock >= i.qty).map(i => i.id);
    await act(() => api.post(`/pharmacy/dispense/${g.visit_id}`, { prescription_ids: ids }), 'Dispensed. Stock updated and charged to the bill.');
    printLabels({ ...g, items: g.items.filter(i => ids.includes(i.id)) }, c);
    reload();
  };
  if (!queue) return null;
  if (!queue.length) return <Empty icon="pharmacy">No prescriptions waiting. New ones appear here as soon as a clinician sends them.</Empty>;
  return <div className="stack">{queue.map(g => <div key={g.visit_id} className="card">
    <div className="cardhead"><h3>#{g.queue_no || '-'} {g.pname}</h3><span className="faint small">{g.mrn}</span>{g.inpatient && <Badge tone="info">Inpatient</Badge>}{g.allergies && <Badge tone="bad">Allergy: {g.allergies}</Badge>}
      <a className="right small" href={'#/visit/' + g.visit_id}>Open visit →</a></div>
    <div className="stack" style={{ gap: 8 }}>{g.items.map(i => <div key={i.id} className="row" style={{ flexWrap: 'nowrap', padding: 8, border: '1px solid var(--line)', borderRadius: 12 }}>
      <label className="tick"><input type="checkbox" aria-label={`Dispense ${i.name}`} checked={sel[i.id] !== false && i.stock >= i.qty} disabled={i.stock < i.qty} onChange={e => setSel({ ...sel, [i.id]: e.target.checked })} /></label>
      <ProductArt item={i} size={52} rounded={10} />
      <div style={{ flex: 1 }}><b>{i.name}</b> {i.controlled ? <Badge tone="bad">Controlled</Badge> : null}<div className="small muted">{i.dose} · {i.frequency} · {i.days} days · by {i.prescriber}</div></div>
      <div style={{ textAlign: 'right' }}><b>Give {i.qty_text}</b><div className="small">{i.stock < i.qty ? <Badge tone="bad">Only {i.stock_text}</Badge> : <span className="faint">{i.stock_text} in stock</span>}</div></div>
      <b style={{ width: 90, textAlign: 'right' }}>{money(i.qty * i.price)}</b>
    </div>)}</div>
    <div className="row mt"><button className="primary" onClick={() => go(g)}>Dispense and print labels</button><button onClick={() => printLabels(g, c)}><Icon name="print" size={14} />Labels only</button>
      <span className="faint small">Out-of-stock items stay pending so the patient can buy them elsewhere or come back.</span></div>
  </div>)}</div>;
}

function printLabels(g, c = {}) {
  g = escObj(g); c = escObj(c);
  if (!g.items.length) return;
  const w = window.open('', '_blank', 'width=420,height=600');
  if (!w) return;
  w.document.write(`<html><body style="font-family:system-ui">${g.items.map(i => `<div style="border:1px solid #000;padding:8px;margin:8px;width:300px"><b>${i.name}</b><br/>${g.pname}<br/><b>${[i.dose, FW[i.frequency]?.[0] || i.frequency].filter(Boolean).join(', ')}${i.frequency === 'Stat' ? '' : ` for ${i.days} day${i.days > 1 ? 's' : ''}`}</b><br/><i>${[i.dose, FW[i.frequency]?.[1] || ''].filter(Boolean).join(', ')}${i.frequency === 'Stat' ? '' : `, kwa siku ${i.days}`}</i><br/>Quantity: ${i.qty_text || i.qty}<br/><small>${new Date().toLocaleDateString('en-KE')} · ${c.facility_name || ''}${c.phone ? ' · Tel ' + c.phone : ''}</small><br/><small>Keep out of reach of children · Weka mbali na watoto</small></div>`).join('')}<script>print()</script></body></html>`);
  w.document.close();
}

function useCategories(items) {
  return useMemo(() => ['All', ...[...new Set((items || []).map(i => i.shop_cat).filter(Boolean))].sort()], [items]);
}

function POS() {
  const c = useContext(ConfigContext);
  const [items, reloadItems] = useData('/items');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('All');
  const [cart, setCart] = useState([]);
  const [cust, setCust] = useState(null);
  const [paying, setPaying] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [refund, setRefund] = useState(false);
  const [tick, setTick] = useState(0);
  // parked sales stay on this counter's computer until resumed
  const parkKey = 'mc_parked_' + (c.branch?.id || '');
  const [parked, setParked] = useState(() => { try { return JSON.parse(localStorage.getItem(parkKey) || '[]'); } catch { return []; } });
  const saveParked = v => { setParked(v); try { localStorage.setItem(parkKey, JSON.stringify(v)); } catch {} };
  const park = () => {
    if (!cart.length) return;
    const label = cust?.name || `Sale ${parked.length + 1}`;
    saveParked([...parked, { id: Date.now(), label, at: new Date().toISOString(), cust, lines: cart.map(l => ({ item_id: l.item.id, qty: l.qty, mode: l.mode, rx_ref: l.rx_ref })) }]);
    setCart([]); setCust(null); toast(`Parked: ${label}. Resume it from the Parked list.`); searchRef.current?.focus();
  };
  const resume = p => {
    if (cart.length) return toast('Finish or park the current sale first', true);
    const lines = p.lines.map(l => ({ ...l, item: (items || []).find(i => i.id === l.item_id) })).filter(l => l.item);
    if (lines.length < p.lines.length) toast('Some parked items are no longer in the catalogue and were left out', true);
    setCart(lines); setCust(p.cust || null); saveParked(parked.filter(x => x.id !== p.id));
  };
  const searchRef = useRef();
  const cats = useCategories(items);
  const results = useMemo(() => (items || []).filter(i => i.category !== 'reagent' && (cat === 'All' || i.shop_cat === cat) &&
    (i.name.toLowerCase().includes(q.toLowerCase()) || (i.code || '').toLowerCase().includes(q.toLowerCase()) || (i.barcode || '') === q)).slice(0, 40), [items, q, cat]);
  const priceOf = l => l.mode === 'pack' ? l.item.pack_price : l.item.price;
  const baseOf = l => l.mode === 'pack' ? l.qty * l.item.pack_size : l.qty;
  const add = (it, mode0) => {
    if (it.stock <= 0) return toast(`${it.name} is out of stock`, true);
    setCart(c => {
      const mode = mode0 || (it.pack_size > 1 && !it.sell_loose ? 'pack' : 'unit');
      const ex = c.find(x => x.item.id === it.id && x.mode === mode);
      return ex ? c.map(x => x === ex ? { ...x, qty: x.qty + 1 } : x) : [...c, { item: it, qty: 1, mode, rx_ref: '' }];
    });
  };
  // a barcode scanner types the code and presses Enter
  const onEnter = async e => {
    if (e.key !== 'Enter') return;
    const t = q.trim();
    if (!t) return;
    if (looksLikeCode(t) || parseGS1(t)) {
      const r = await api.get('/items/by-code/' + encodeURIComponent(t)).catch(() => null);
      if (r?.item) { const it = (items || []).find(i => i.id === r.item.id) || r.item; add(it, it.pack_size > 1 && !parseGS1(t) && !it.sell_loose ? 'pack' : (parseGS1(t) ? 'pack' : undefined)); setQ(''); return; }
      toast(`No item has barcode ${t}. Link it from Inventory → item → Barcode.`, true); setQ(''); return;
    }
    if (results.length === 1) { add(results[0]); setQ(''); }
  };
  useEffect(() => {
    const k = e => {
      if (e.key === 'F2') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'F9' && cart.length) { e.preventDefault(); if (cart.some(l => l.item.rx_only && !l.rx_ref)) toast('Record the prescription for each Rx-only item first', true); else setPaying(true); }
      if (e.key === 'F8' && cart.length) { e.preventDefault(); park(); }
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [cart, cust, parked]);
  const total = cart.reduce((a, l) => a + l.qty * priceOf(l), 0);
  const needsRx = cart.some(l => l.item.rx_only && !l.rx_ref);
  const short = cart.find(l => baseOf(l) > l.item.stock);
  const credit = cust && cust.credit_limit > 0 ? Math.max(0, cust.credit_limit - (cust.owed || 0)) : 0;
  const finishing = useRef(false);
  const finish = async p => {
    if (finishing.current) return; // ignore a second tap while the first sale is saving
    finishing.current = true;
    let r;
    try { r = await act(() => api.post('/pos/sale', { customer_id: cust?.id, customer: cust?.name || 'Walk-in customer', lines: cart.map(l => ({ item_id: l.item.id, qty: l.qty, mode: l.mode, rx_ref: l.rx_ref })), payments: p ? [p] : [] }), p ? 'Sale complete' : 'Sale put on account'); } catch { return; } finally { finishing.current = false; }
    setCart([]); setCust(null); setPaying(false); setReceipt(r); reloadItems(); setTick(t => t + 1); searchRef.current?.focus();
  };
  return <div className="stack">
    <ShiftBar refreshKey={tick} />
    <div className="grid g-side">
    <div className="stack">
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <div className="scanbox"><Icon name="scan" size={18} /><input ref={searchRef} value={q} onChange={e => setQ(e.target.value)} onKeyDown={onEnter} placeholder="Scan a barcode or type a name, then Enter" autoFocus /></div>
        <button onClick={() => setRefund(true)} title="Return an item and refund"><Icon name="undo" size={15} />Return</button>
      </div>
      <div className="row chiprow" style={{ gap: 5 }}>{cats.map(x => <button key={x} className={'sm' + (cat === x ? ' primary' : '')} onClick={() => setCat(x)}>{x}</button>)}</div>
      <select className="chips-select" aria-label="Category" value={cat} onChange={e => setCat(e.target.value)}>{cats.map(x => <option key={x}>{x}</option>)}</select>
      <div className="pgrid">{results.map(i => <button key={i.id} type="button" className={'pcard' + (i.stock <= 0 ? ' out' : '')} disabled={i.stock <= 0} onClick={() => add(i)}>
        <div className="art"><ProductArt item={i} size={110} /></div>
        <span className="nm">{i.name}</span>
        <div className="row small"><span className="pr">{money(i.sell_loose || i.pack_size === 1 ? i.price : i.pack_price)}</span><span className="faint">/{i.sell_loose || i.pack_size === 1 ? i.unit : i.pack_name}</span>
          {i.rx_only ? <Badge tone="warn">Rx</Badge> : null}</div>
        <span className="small" style={{ color: i.stock <= 0 ? 'var(--bad)' : i.stock <= i.reorder_level ? 'var(--warn)' : 'var(--ink-3)' }}>{i.stock <= 0 ? 'Out of stock' : i.stock_text}</span>
      </button>)}</div>
      {items && !results.length && <Empty icon="search">Nothing matches “{q}”.</Empty>}
    </div>
    <div id="pos-cart" className="card stack cart" style={{ position: 'sticky', top: 16, alignSelf: 'start' }}>
      <div className="row"><h3 style={{ margin: 0 }}>Cart</h3><span className="faint small right">{cart.reduce((a, l) => a + l.qty, 0)} item{cart.reduce((a, l) => a + l.qty, 0) === 1 ? '' : 's'} · <kbd>F2</kbd> search · <kbd>F8</kbd> park · <kbd>F9</kbd> pay</span></div>
      {parked.length > 0 && <div className="row small" style={{ gap: 6 }}><span className="muted">Parked:</span>{parked.map(p => <button key={p.id} className="sm" onClick={() => resume(p)} title={`Parked ${new Date(p.at).toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' })}`}>{p.label} · {p.lines.length}</button>)}</div>}
      <CustomerPicker value={cust} onChange={setCust} />
      {cart.map((l, i) => <div key={i} className="stack" style={{ gap: 6, borderBottom: '1px solid var(--line)', paddingBottom: 10 }}>
        <div className="row" style={{ flexWrap: 'nowrap' }}><ProductArt item={l.item} size={40} rounded={8} /><b className="small" style={{ flex: 1 }}>{l.item.name}</b><button className="ghost sm" onClick={() => setCart(cart.filter((_, j) => j !== i))} aria-label="Remove">✕</button></div>
        <div className="row small">
          {l.item.pack_size > 1 && <div className="seg">
            {l.item.sell_loose ? <button className={l.mode === 'unit' ? 'on' : ''} onClick={() => setCart(cart.map((x, j) => j === i ? { ...x, mode: 'unit' } : x))}>{pl(l.item.unit, 2)}</button> : null}
            <button className={l.mode === 'pack' ? 'on' : ''} onClick={() => setCart(cart.map((x, j) => j === i ? { ...x, mode: 'pack' } : x))}>{pl(l.item.pack_name, 2)} of {l.item.pack_size}</button></div>}
          <div className="stepper"><button onClick={() => setCart(cart.map((x, j) => j === i ? { ...x, qty: Math.max(1, x.qty - 1) } : x))}>−</button>
            <input type="number" min="1" value={l.qty} onChange={e => setCart(cart.map((x, j) => j === i ? { ...x, qty: Math.max(1, Number(e.target.value)) } : x))} />
            <button onClick={() => setCart(cart.map((x, j) => j === i ? { ...x, qty: x.qty + 1 } : x))}>+</button></div>
          <span className="muted">× {money(priceOf(l))}</span><b className="right">{money(l.qty * priceOf(l))}</b></div>
        {baseOf(l) > l.item.stock && <span className="small" style={{ color: 'var(--bad)' }}>Only {l.item.stock_text} in stock</span>}
        {l.item.rx_only ? <input placeholder="Prescription-only: prescriber name or Rx number" value={l.rx_ref} onChange={e => setCart(cart.map((x, j) => j === i ? { ...x, rx_ref: e.target.value } : x))} style={{ borderColor: l.rx_ref ? null : '#f59e0b' }} /> : null}
      </div>)}
      {!cart.length && <Empty icon="scan">Scan an item or tap a product to add it.</Empty>}
      <div className="row" style={{ fontSize: 22 }}><b>Total</b><b className="right">{money(total)}</b></div>
      {needsRx && <div className="alert warn small">Record the prescription for each Rx-only item before selling.</div>}
      <button className="primary big" disabled={!cart.length || needsRx || !!short} onClick={() => setPaying(true)}>Take payment {cart.length ? money(total) : ''}</button>
      {cart.length > 0 && <button onClick={park} title="Keep this sale aside and serve the next customer">Park sale (F8)</button>}
      {cust && credit > 0 && cart.length > 0 && <button disabled={total > credit || needsRx || !!short} onClick={() => finish(null)}>Put on {cust.name.split(' ')[0]}'s account (up to {money(credit)})</button>}
    </div>
    </div>
    {cart.length > 0 && <button className="cartbar" onClick={() => document.getElementById('pos-cart')?.scrollIntoView({ behavior: 'smooth' })}><span>Cart · {cart.reduce((a, l) => a + l.qty, 0)} item{cart.length === 1 && cart[0].qty === 1 ? '' : 's'}</span><span>{money(total)} →</span></button>}
    {paying && <Modal title={`Payment · ${money(total)}`} onClose={() => setPaying(false)}><PayPanel balance={total} phone={cust?.phone} onPay={finish} /></Modal>}
    {receipt && <Receipt bill={receipt} onClose={() => { setReceipt(null); searchRef.current?.focus(); }} />}
    {refund && <RefundDialog onClose={() => setRefund(false)} onDone={() => { setRefund(false); reloadItems(); setTick(t => t + 1); }} />}
  </div>;
}

function Inventory() {
  const c = useContext(ConfigContext);
  const [items, reload] = useData('/items');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('All');
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState('grid');
  const [open, setOpen] = useState(null);
  const [receive, setReceive] = useState(null);
  const [adding, setAdding] = useState(false);
  const [valueOpen, setValueOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const cats = useCategories(items);
  const soon = localDay(Date.now() + 90 * 864e5);
  const list = (items || []).filter(i => (cat === 'All' || i.shop_cat === cat) && (i.name + ' ' + (i.grp || '') + ' ' + (i.code || '')).toLowerCase().includes(q.toLowerCase()))
    .filter(i => filter === 'low' ? i.stock <= i.reorder_level : filter === 'expiry' ? (i.next_expiry && i.next_expiry <= soon) || i.expired_qty > 0 : filter === 'out' ? i.stock <= 0 : true);
  const all = items || [];
  return <div className="stack">
    <div className="grid g4">
      <Stat icon="box" label="Items in catalogue" value={all.length} hint={`${all.filter(i => i.stock > 0).length} in stock · ${all.filter(i => i.stock <= 0).length} out of stock`} onClick={() => { setFilter(filter === 'out' ? 'all' : 'out'); setCat('All'); }} />
      <Stat icon="cash" label="Stock value at cost" value={money(all.reduce((a, i) => a + i.stock * (i.cost || 0), 0))} hint={`${money(all.reduce((a, i) => a + i.stock * i.price, 0))} at selling price`} onClick={() => setValueOpen(true)} />
      <Stat icon="alert" label="Below reorder level" value={all.filter(i => i.stock <= i.reorder_level).length} tone="warn" hint="Tap to list them and reorder" onClick={() => { setFilter('low'); setCat('All'); setView('list'); }} />
      <Stat icon="appointments" label="Expiring in 90 days" value={all.filter(i => i.next_expiry && i.next_expiry <= soon).length} hint={`${all.filter(i => i.expired_qty > 0).length} with expired batches`} onClick={() => { setFilter('expiry'); setCat('All'); setView('list'); }} />
    </div>
    <div className="row">
      <div style={{ position: 'relative', flex: '1 1 260px', maxWidth: 360 }}><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, group or code" style={{ paddingLeft: 34 }} />
        <span style={{ position: 'absolute', left: 10, top: 10, color: 'var(--ink-3)' }}><Icon name="search" size={16} /></span></div>
      <select value={filter} onChange={e => setFilter(e.target.value)} style={{ width: 'auto' }}><option value="all">All stock</option><option value="low">Below reorder level</option><option value="out">Out of stock</option><option value="expiry">Expiring / expired</option></select>
      <div className="seg"><button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} aria-label="Grid"><Icon name="grid" size={15} /></button><button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} aria-label="List"><Icon name="list" size={15} /></button></div>
      <div className="right row"><button onClick={() => downloadCSV(`stock-${todayISO()}.csv`, [['Code', 'code'], ['Item', 'name'], ['Category', 'shop_cat'], ['Unit', 'unit'], ['In stock (units)', 'stock'], ['Stock', 'stock_text'], ['Cost per unit', 'cost'], ['Value at cost', r => Math.round(r.stock * (r.cost || 0))], ['Selling price per unit', 'price'], ['Pack price', 'pack_price'], ['Reorder level', 'reorder_level'], ['Next expiry', 'next_expiry'], ['Expired units', 'expired_qty']], list)} title="Stock list with values, for your accountant"><Icon name="upload" size={15} />Export</button><button onClick={() => setImporting(true)} title="Load the shop's stock list from Excel when going live"><Icon name="upload" size={15} />Import stock</button><button onClick={() => setAdding(true)}><Icon name="plus" size={15} />New item</button><button className="primary" onClick={() => setReceive({})}>Receive stock</button></div>
    </div>
    {filter !== 'all' && <div className="tip"><Icon name="info" size={16} /><div>Showing <b>{{ low: 'items below reorder level', out: 'out-of-stock items', expiry: 'items expiring within 90 days or with expired batches' }[filter]}</b> ({list.length}). <a href="#" onClick={e => { e.preventDefault(); setFilter('all'); }}>Show all stock</a></div></div>}
    {valueOpen && <StockValue items={all} onClose={() => setValueOpen(false)} />}
    <div className="row chiprow" style={{ gap: 5 }}>{cats.map(x => <button key={x} className={'sm' + (cat === x ? ' primary' : '')} onClick={() => setCat(x)}>{x}</button>)}</div>
      <select className="chips-select" aria-label="Category" value={cat} onChange={e => setCat(e.target.value)}>{cats.map(x => <option key={x}>{x}</option>)}</select>
    {view === 'grid' ? <div className="pgrid">{list.map(i => <button key={i.id} type="button" className={'pcard' + (i.stock <= 0 ? ' out' : '')} onClick={() => setOpen(i.id)}>
      <div className="art"><ProductArt item={i} size={110} /></div>
      <span className="nm">{i.name}</span>
      <div className="row small"><span className="pr">{money(i.pack_price)}</span><span className="faint">/{i.pack_size > 1 ? `${i.pack_name} of ${i.pack_size}` : i.unit}</span></div>
      {i.pack_size > 1 && i.sell_loose ? <span className="small faint">{money(i.price)} per {i.unit}</span> : null}
      <span className="small" style={{ fontWeight: 600, color: i.stock <= 0 ? 'var(--bad)' : i.stock <= i.reorder_level ? 'var(--warn)' : 'var(--good)' }}>{i.stock <= 0 ? 'Out of stock' : i.stock_text}</span>
    </button>)}</div>
      : <div className="tablewrap"><table className="table">
        <thead><tr><th>Item</th><th>Group</th><th className="num">In stock</th><th className="num">Reorder at</th><th>Next expiry</th><th className="num">Pack price</th><th className="num">Unit price</th><th>Flags</th></tr></thead>
        <tbody>{list.map(i => <tr key={i.id} className="click" onClick={() => setOpen(i.id)}>
          <td><div className="row" style={{ flexWrap: 'nowrap' }}><ProductArt item={i} size={36} rounded={8} /><div><b>{i.name}</b><div className="faint small">{i.code}</div></div></div></td><td className="small">{i.grp}</td>
          <td className="num"><b style={{ color: i.stock <= 0 ? 'var(--bad)' : i.stock <= i.reorder_level ? 'var(--warn)' : null }}>{i.stock_text}</b></td>
          <td className="num muted small">{fmtQty(i, i.reorder_level)}</td>
          <td className="small">{i.next_expiry ? <span style={{ color: i.next_expiry <= soon ? 'var(--warn)' : null }}>{fmtDate(i.next_expiry)}</span> : '-'} {i.expired_qty > 0 && <Badge tone="bad">expired stock</Badge>}</td>
          <td className="num">{money(i.pack_price)}</td><td className="num">{i.pack_size > 1 && i.sell_loose ? money(i.price) : '-'}</td>
          <td><div className="row">{i.rx_only ? <Badge tone="warn">Rx</Badge> : <Badge>OTC</Badge>}{i.controlled ? <Badge tone="bad">Controlled</Badge> : null}</div></td></tr>)}</tbody>
      </table></div>}
    {items && !list.length && <Empty icon="box">No items match.</Empty>}
    {open && <ItemDetail id={open} onReceive={it => setReceive({ item_id: it.id })} onClose={() => { setOpen(null); reload(); }} />}
    {receive && <ReceiveStock items={all} initial={receive} onClose={() => setReceive(null)} onDone={() => { setReceive(null); reload(); }} />}
    {adding && <NewItem onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
    {importing && <ImportStock onClose={() => setImporting(false)} onDone={() => { setImporting(false); reload(); }} />}
  </div>;
}

function ItemDetail({ id, onClose, onReceive }) {
  const [d, reload] = useData('/items/' + id);
  const [adj, setAdj] = useState(null);
  const [edit, setEdit] = useState(null);
  const fileRef = useRef();
  if (!d) return null;
  const it = d.item;
  const save = async () => { await act(() => api.put('/items/' + id, edit), 'Item updated'); setEdit(null); reload(); };
  const upload = e => {
    const f = e.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = async () => { await act(() => api.post(`/items/${id}/image`, { dataUrl: r.result }), 'Photo saved'); reload(); };
    r.readAsDataURL(f);
  };
  return <Modal wide title={it.name} onClose={onClose} footer={<><button onClick={() => { onClose(); onReceive(it); }}>Receive stock</button><button className="primary" onClick={onClose}>Done</button></>}>
    <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap', gap: 18 }}>
      <div className="stack" style={{ alignItems: 'center' }}>
        <ProductArt item={it} size={150} />
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={upload} />
        <div className="row"><button className="sm" onClick={() => fileRef.current.click()}><Icon name="upload" size={14} />{it.image ? 'Change photo' : 'Upload photo'}</button>
          {it.image && <button className="sm ghost" onClick={async () => { await api.del(`/items/${id}/image`); reload(); }}>Remove</button>}</div>
      </div>
      <div style={{ flex: 1 }} className="stack">
        <div className="row"><Badge>{it.grp}</Badge><Badge tone="brand">{it.shop_cat}</Badge>{it.rx_only ? <Badge tone="warn">Prescription only</Badge> : <Badge tone="good">Over the counter</Badge>}{it.controlled ? <Badge tone="bad">Controlled (DDA)</Badge> : null}</div>
        <div className="grid g3" style={{ gap: 10 }}>
          <div><div className="faint small">In stock</div><b style={{ fontSize: 18 }}>{it.stock_text}</b><div className="faint small">{it.stock} {pl(it.unit, it.stock)} in total</div></div>
          <div><div className="faint small">Pack</div><b>{it.pack_size > 1 ? `${it.pack_name} of ${it.pack_size} ${pl(it.unit, it.pack_size)}` : `per ${it.unit}`}</b><div className="faint small">{it.sell_loose ? 'Sold loose or by pack' : 'Sold by pack only'}</div></div>
          <div><div className="faint small">Selling price</div><b>{money(it.pack_price)}</b>{it.pack_size > 1 && <div className="small">{money(it.price)} per {it.unit}</div>}<div className="faint small">Cost {money(it.cost * it.pack_size)} · margin {it.pack_price ? Math.round((1 - it.cost * it.pack_size / it.pack_price) * 100) : 0}%</div></div>
        </div>
        {it.description && <p className="small muted">{it.description}</p>}
        <BarcodeBox item={it} onChange={reload} />
        <div><button className="sm" onClick={() => setEdit({ ...it })}>Edit prices and settings</button></div>
      </div>
    </div>
    {edit && <div className="card stack mt" style={{ boxShadow: 'none', background: '#fafbfc' }}>
      <div className="fields"><Field label="Name" span={2}><input value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></Field>
        <Field label={`Price per ${it.pack_size > 1 ? it.pack_name : it.unit}`}><input type="number" value={edit.pack_price} onChange={e => setEdit({ ...edit, pack_price: e.target.value, ...(it.pack_size === 1 ? { price: e.target.value } : {}) })} /></Field>
        {it.pack_size > 1 && <Field label={`Price per ${it.unit} (loose)`}><input type="number" value={edit.price} onChange={e => setEdit({ ...edit, price: e.target.value })} /></Field>}
        <Field label={`Cost per ${it.unit}`}><input type="number" value={edit.cost} onChange={e => setEdit({ ...edit, cost: e.target.value })} /></Field>
        <Field label={`Reorder level (${pl(it.unit, 2)})`}><input type="number" value={edit.reorder_level} onChange={e => setEdit({ ...edit, reorder_level: e.target.value })} /></Field>
        <Field label="Description (shown on website)" span={3}><input value={edit.description || ''} onChange={e => setEdit({ ...edit, description: e.target.value })} /></Field></div>
      <div className="row"><label className="check"><input type="checkbox" checked={!!edit.rx_only} onChange={e => setEdit({ ...edit, rx_only: e.target.checked })} />Prescription only</label>
        <label className="check"><input type="checkbox" checked={!!edit.controlled} onChange={e => setEdit({ ...edit, controlled: e.target.checked })} />Controlled (DDA register)</label>
        {it.pack_size > 1 && <label className="check"><input type="checkbox" checked={!!edit.sell_loose} onChange={e => setEdit({ ...edit, sell_loose: e.target.checked })} />Can sell loose pieces</label>}
        <label className="check"><input type="checkbox" checked={!!edit.web} onChange={e => setEdit({ ...edit, web: e.target.checked })} />Show on website</label>
        <button className="primary right" onClick={save}>Save</button></div>
    </div>}
    <h3 className="mt">Batches (first to expire is sold first)</h3>
    <table className="table"><thead><tr><th>Batch</th><th>Expiry</th><th className="num">Quantity</th><th>Supplier</th><th>Received</th><th /></tr></thead>
      <tbody>{d.batches.map(b => <tr key={b.id}><td>{b.batch_no}</td><td>{fmtDate(b.expiry)} {b.expiry < todayISO() && <Badge tone="bad">Expired</Badge>}</td><td className="num">{b.qty_text}</td><td>{b.supplier}</td><td className="small">{fmtDate(b.received_at)}</td>
        <td><button className="sm" onClick={() => setAdj({ batch_id: b.id, new_qty: b.qty, reason: 'Stock take' })}>Count / adjust</button></td></tr>)}</tbody></table>
    {!d.batches.length && <Empty icon="box">No stock received yet.</Empty>}
    {adj && <div className="row mt"><span className="small">Counted quantity ({pl(it.unit, 2)}):</span><input type="number" value={adj.new_qty} onChange={e => setAdj({ ...adj, new_qty: e.target.value })} style={{ width: 110 }} />
      <select value={adj.reason} onChange={e => setAdj({ ...adj, reason: e.target.value })} style={{ width: 'auto' }}>{['Stock take', 'Damaged', 'Expired - disposed', 'Returned to supplier', 'Theft / loss'].map(r => <option key={r}>{r}</option>)}</select>
      <button className="primary" onClick={async () => { await act(() => api.post('/stock/adjust', adj), 'Stock adjusted'); setAdj(null); reload(); }}>Save count</button><button className="ghost" onClick={() => setAdj(null)}>Cancel</button></div>}
    <h3 className="mt">Recent movements</h3>
    <table className="table small"><tbody>{d.moves.map(m => <tr key={m.id}><td>{fmtDT(m.created_at)}</td><td style={{ textTransform: 'capitalize' }}>{m.type}</td><td className="num" style={{ color: m.qty < 0 ? 'var(--bad)' : 'var(--good)' }}>{m.qty > 0 ? '+' : ''}{m.qty} {pl(it.unit, Math.abs(m.qty))}</td><td>{m.ref}</td><td className="faint">{m.by_user}</td></tr>)}</tbody></table>
    {!d.moves.length && <Empty icon="list">No movements yet.</Empty>}
  </Modal>;
}

function ReceiveStock({ items, initial, onClose, onDone }) {
  const [suppliers] = useData('/suppliers');
  const [f, setF] = useState({ supplier: 'Dawa Ltd', expiry: localDay(Date.now() + 540 * 864e5), packs: '', loose: '', ...initial });
  const [q, setQ] = useState('');
  const it = items.find(i => i.id === f.item_id);
  const total = it ? (Number(f.packs) || 0) * it.pack_size + (Number(f.loose) || 0) : 0;
  const save = async () => { const r = await act(() => api.post('/stock/receive', f)); onDone(); toast(`Received ${r.received} of ${it.name}`); };
  const matches = q.length > 1 ? items.filter(i => i.name.toLowerCase().includes(q.toLowerCase())).slice(0, 8) : [];
  return <Modal wide title="Receive stock (goods received note)" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!it || !total || !f.expiry} onClick={save}>Receive {it && total ? fmtQty(it, total) : ''}</button></>}>
    {!it ? <div style={{ position: 'relative' }}><Field label="Item" hint="Scan the pack: the 2D code also fills in batch and expiry"><input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Scan the pack or search the item you received"
      onKeyDown={async e => { if (e.key !== 'Enter' || !q.trim()) return; const r = await api.get('/items/by-code/' + encodeURIComponent(q.trim())).catch(() => null);
        if (r?.item) { setF({ ...f, item_id: r.item.id, pack_cost: Math.round(r.item.cost * r.item.pack_size), ...(r.gs1?.batch ? { batch_no: r.gs1.batch } : {}), ...(r.gs1?.expiry ? { expiry: r.gs1.expiry } : {}) }); if (r.gs1) toast('Item, batch and expiry read from the pack'); }
        else toast('No item has that barcode yet. Search by name, then link the barcode on the item.', true); setQ(''); }} /></Field>
      {matches.length > 0 && <div className="dropdown">{matches.map(i => <button key={i.id} className="dd-item" onClick={() => setF({ ...f, item_id: i.id, pack_cost: Math.round(i.cost * i.pack_size) })}><ProductArt item={i} size={34} rounded={7} /><span>{i.name} <span className="faint small">· {i.stock_text} in stock</span></span></button>)}</div>}</div>
      : <div className="row" style={{ flexWrap: 'nowrap' }}><ProductArt item={it} size={64} /><div><b>{it.name}</b><div className="small muted">Pack: {it.pack_size > 1 ? `${it.pack_name} of ${it.pack_size} ${pl(it.unit, it.pack_size)}` : it.unit} · in stock {it.stock_text}</div></div>{!initial.item_id && <button className="sm right" onClick={() => setF({ ...f, item_id: null })}>Change</button>}</div>}
    {it && <div className="fields mt">
      <Field label={`Number of ${pl(it.pack_size > 1 ? it.pack_name : it.unit, 2)}`}><input type="number" min="0" value={f.packs} onChange={e => setF({ ...f, packs: e.target.value })} autoFocus /></Field>
      {it.pack_size > 1 && <Field label={`Plus loose ${pl(it.unit, 2)}`}><input type="number" min="0" value={f.loose} onChange={e => setF({ ...f, loose: e.target.value })} /></Field>}
      <Field label="Batch number"><input value={f.batch_no || ''} onChange={e => setF({ ...f, batch_no: e.target.value })} /></Field>
      <Field label="Expiry date *"><input type="date" value={f.expiry} min={todayISO()} onChange={e => setF({ ...f, expiry: e.target.value })} /></Field>
      <Field label={`Cost per ${it.pack_size > 1 ? it.pack_name : it.unit} (KES)`}><input type="number" value={f.pack_cost || ''} onChange={e => setF({ ...f, pack_cost: e.target.value })} /></Field>
      <Field label="Supplier"><input list="suppliers" value={f.supplier} onChange={e => setF({ ...f, supplier: e.target.value })} /><datalist id="suppliers">{(suppliers || []).map(s => <option key={s.id} value={s.name} />)}</datalist></Field>
      <Field label="Supplier invoice no."><input value={f.invoice || ''} onChange={e => setF({ ...f, invoice: e.target.value })} /></Field>
    </div>}
    {it && total > 0 && <div className="alert info mt">Adds <b>{fmtQty(it, total)}</b> ({total} {pl(it.unit, total)}). New stock: <b>{fmtQty(it, it.stock + total)}</b>.</div>}
    <p className="faint small mt">Supplier invoices are not yet checked against KRA eTIMS. Keep the paper invoice.</p>
  </Modal>;
}

function NewItem({ onClose, onDone }) {
  const [f, setF] = useState({ category: 'drug', form: 'tablet', unit: 'tab', pack_size: 100, pack_name: 'box', web: true, shop_cat: 'Pain & fever', grp: 'Other' });
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const save = async () => { await act(() => api.post('/items', f), 'Item added'); onDone(); };
  const FORMS = [['tablet', 'tab'], ['capsule', 'cap'], ['syrup', 'bottle'], ['injection', 'vial'], ['infusion', 'bag'], ['cream', 'tube'], ['ointment', 'tube'], ['drops', 'bottle'], ['inhaler', 'inhaler'], ['sachet', 'sachet'], ['device', 'pc'], ['kit', 'test'], ['gloves', 'pair'], ['syringe', 'pc'], ['solution', 'bottle']];
  return <Modal wide title="New item" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!f.name || !f.pack_price} onClick={save}>Add item</button></>}>
    <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap', gap: 18 }}>
      <ProductArt item={{ ...f, name: f.name || 'New item' }} size={130} />
      <div className="fields" style={{ flex: 1 }}>
        <Field label="Name *" span={2}><input onChange={e => set('name', e.target.value)} placeholder="e.g. Paracetamol 120mg/5ml syrup 60ml" autoFocus /></Field>
        <Field label="Strength"><input onChange={e => set('strength', e.target.value)} placeholder="e.g. 500mg" /></Field>
        <Field label="Form"><select value={f.form} onChange={e => { const x = FORMS.find(y => y[0] === e.target.value); setF({ ...f, form: x[0], unit: x[1] }); }}>{FORMS.map(([fm]) => <option key={fm}>{fm}</option>)}</select></Field>
        <Field label="Base unit" hint="What you count: tab, cap, bottle…"><input value={f.unit} onChange={e => set('unit', e.target.value)} /></Field>
        <Field label="Units per pack"><input type="number" min="1" value={f.pack_size} onChange={e => set('pack_size', e.target.value)} /></Field>
        <Field label="Pack name"><input value={f.pack_name} onChange={e => set('pack_name', e.target.value)} placeholder="box, strip, bottle" /></Field>
        <Field label="Selling price per pack *"><input type="number" onChange={e => set('pack_price', e.target.value)} /></Field>
        <Field label="Price per unit (loose)" hint="Blank = pack price ÷ units + 20%"><input type="number" onChange={e => set('price', e.target.value)} /></Field>
        <Field label="Cost per pack"><input type="number" onChange={e => set('pack_cost', e.target.value)} /></Field>
        <Field label="Category"><select value={f.category} onChange={e => set('category', e.target.value)}><option value="drug">Medicine</option><option value="consumable">Supply / device</option><option value="reagent">Lab reagent</option></select></Field>
        <Field label="Shop category"><select value={f.shop_cat} onChange={e => set('shop_cat', e.target.value)}>{['Pain & fever', 'Cold, cough & flu', 'Prescription medicines', 'Malaria', 'Stomach & digestion', 'Allergy', 'Vitamins & supplements', 'Chronic care', 'Skin care', 'Eye & ear', 'Mum & baby', 'Sexual & reproductive health', 'First aid', 'Medical devices', 'Personal care', 'Clinical supplies', 'Lab supplies'].map(x => <option key={x}>{x}</option>)}</select></Field>
      </div>
    </div>
    <div className="row mt"><label className="check"><input type="checkbox" onChange={e => set('rx_only', e.target.checked)} />Prescription only</label>
      <label className="check"><input type="checkbox" onChange={e => set('controlled', e.target.checked)} />Controlled</label>
      <label className="check"><input type="checkbox" checked={f.web} onChange={e => set('web', e.target.checked)} />Show on website</label></div>
  </Modal>;
}

function WebOrders({ orders, reload }) {
  const [paying, setPaying] = useState(null);
  const status = async (o, s, p) => { await act(() => api.post(`/web-orders/${o.id}/status`, { status: s, payment: p?.method, reference: p?.reference }), s === 'fulfilled' ? 'Order fulfilled, stock deducted, receipt issued' : 'Order updated'); setPaying(null); reload(); };
  if (!orders) return null;
  if (!orders.length) return <Empty icon="globe">No website orders yet. Open the facility website and place one.</Empty>;
  return <div className="stack">
    <Tip id="weborders">Orders from your website land here. Prescription items wait for a pharmacist to approve the prescription. Then send the customer an M-Pesa prompt and fulfil the order.</Tip>
    {orders.map(o => <div key={o.id} className="card">
      <div className="cardhead"><h3>WEB-{o.id} · {o.name}</h3><span className="muted small">{maskDemo(o.phone)} · {fmtDT(o.created_at)} · {o.delivery === 'delivery' ? 'Delivery' : 'Pick-up'}</span><span className="right"><StatusBadge s={o.status} /></span></div>
      <table className="table small"><tbody>{o.items.map((l, i) => <tr key={i}><td>{l.name} {l.rx_only && <Badge tone="warn">Rx</Badge>}</td><td>{l.qty} {pl(l.unit || 'pc', l.qty)}</td><td className="num">{money(l.qty * l.price)}</td></tr>)}
        <tr><td><b>Total</b></td><td /><td className="num"><b>{money(o.total)}</b></td></tr></tbody></table>
      {o.prescription_note && <div className="alert warn small mt"><b>Prescription details from customer:</b> {o.prescription_note}</div>}
      {['new', 'awaiting_review', 'confirmed'].includes(o.status) && <div className="row mt">
        {o.status === 'awaiting_review' && <button className="primary" onClick={() => status(o, 'confirmed')}>Pharmacist approves prescription</button>}
        {o.status !== 'awaiting_review' && <button className="primary" onClick={() => setPaying(o)}>Collect payment and fulfil</button>}
        <button className="danger" onClick={() => status(o, 'cancelled')}>Cancel order</button></div>}
    </div>)}
    {paying && <Modal title={`Fulfil WEB-${paying.id} · ${money(paying.total)}`} onClose={() => setPaying(null)}>
      <PayPanel balance={paying.total} phone={paying.phone} onPay={p => status(paying, 'fulfilled', p)} />
    </Modal>}
  </div>;
}

function Controlled() {
  const [rows] = useData('/controlled-register');
  return <div className="stack">
    <Tip id="dda">Pharmacy and Poisons Board register for controlled (DDA) drugs, generated automatically from receiving, dispensing and stock counts.</Tip>
    <div className="tablewrap"><table className="table">
      <thead><tr><th>Date</th><th>Drug</th><th>Batch</th><th>Movement</th><th className="num">Quantity</th><th>Reference</th><th>By</th></tr></thead>
      <tbody>{(rows || []).map(r => <tr key={r.id}><td className="small">{fmtDT(r.created_at)}</td><td>{r.name}</td><td>{r.batch_no}</td><td style={{ textTransform: 'capitalize' }}>{r.type}</td>
        <td className="num" style={{ color: r.qty < 0 ? 'var(--bad)' : 'var(--good)' }}>{r.qty > 0 ? '+' : ''}{r.qty} {pl(r.unit, Math.abs(r.qty))}</td><td>{r.ref}</td><td className="small">{r.by_user}</td></tr>)}</tbody>
    </table>{rows && !rows.length && <Empty icon="shield">No controlled drug movements yet.</Empty>}</div>
  </div>;
}

// Stock value broken down by category (opened from the stat card)
function StockValue({ items, onClose }) {
  const by = {};
  items.forEach(i => { const k = i.shop_cat || 'Other'; by[k] = by[k] || { cat: k, cost: 0, retail: 0, n: 0 }; by[k].cost += i.stock * (i.cost || 0); by[k].retail += i.stock * i.price; by[k].n += i.stock > 0 ? 1 : 0; });
  const rows = Object.values(by).sort((a, b) => b.cost - a.cost);
  const max = Math.max(1, ...rows.map(r => r.cost));
  const top = [...items].sort((a, b) => b.stock * (b.cost || 0) - a.stock * (a.cost || 0)).slice(0, 10);
  return <Modal title="Stock value by category" onClose={onClose} wide>
    <table className="table"><thead><tr><th>Category</th><th style={{ width: '35%' }} /><th className="num">Items in stock</th><th className="num">At cost</th><th className="num">At selling price</th><th className="num">Margin</th></tr></thead><tbody>
      {rows.map(r => <tr key={r.cat}><td><b>{r.cat}</b></td><td><div className="minibar"><i style={{ width: (r.cost / max * 100) + '%' }} /></div></td><td className="num">{r.n}</td><td className="num">{money(r.cost)}</td><td className="num">{money(r.retail)}</td><td className="num">{r.retail ? Math.round((r.retail - r.cost) / r.retail * 100) : 0}%</td></tr>)}
    </tbody></table>
    <h4 className="mt">Ten items holding the most money</h4>
    <table className="table"><tbody>{top.map(i => <tr key={i.id}><td><div className="row" style={{ flexWrap: 'nowrap' }}><ProductArt item={i} size={32} rounded={8} /><b>{i.name}</b></div></td><td className="small">{i.stock_text}</td><td className="num">{money(i.stock * (i.cost || 0))}</td></tr>)}</tbody></table>
  </Modal>;
}

// Link the barcode printed on the box, or create a shop barcode
function BarcodeBox({ item, onChange }) {
  const [scan, setScan] = useState(false);
  const save = async body => { await act(() => api.post(`/items/${item.id}/barcode`, body), 'Barcode saved'); setScan(false); onChange(); };
  return <div className="barcodebox">
    {item.barcode ? <><Barcode value={item.barcode} height={38} /><div className="stack" style={{ gap: 4 }}><span className="small faint">Scans at the till and on receiving</span><button className="sm" onClick={() => setScan(true)}>Change</button></div></>
      : <><span className="small muted">No barcode yet.</span><button className="sm" onClick={() => setScan(true)}><Icon name="scan" size={14} />Link barcode</button><button className="sm" onClick={() => save({ generate: true })}>Create shop barcode</button></>}
    {scan && <input autoFocus placeholder="Scan the box now (or type the number) and press Enter" onKeyDown={e => e.key === 'Enter' && e.target.value.trim() && save({ barcode: e.target.value.trim() })} onBlur={() => setScan(false)} />}
  </div>;
}

// Plain-language dosing for medicine labels, English and Kiswahili
const FW = { OD: ['once a day', 'mara moja kwa siku'], BD: ['twice a day', 'mara mbili kwa siku'], TDS: ['three times a day', 'mara tatu kwa siku'], QID: ['four times a day', 'mara nne kwa siku'],
  Nocte: ['at night', 'usiku'], PRN: ['when needed', 'inapohitajika'], Stat: ['take now, once', 'meza sasa, mara moja'], 'As directed': ['as directed', 'kama ulivyoelekezwa'] };

// ---------- opening stock from the shop's own list (Excel saved as CSV) ----------
const IMPORT_COLS = { code: ['code', 'item code', 'sku'], name: ['name', 'item', 'item name', 'product', 'description', 'drug'], barcode: ['barcode', 'ean', 'gtin'],
  packs: ['packs', 'boxes', 'cartons', 'qty packs', 'packs in stock'], qty: ['qty', 'quantity', 'units', 'pieces', 'loose', 'loose units', 'stock', 'qty units'],
  batch: ['batch', 'batch no', 'lot', 'batch number'], expiry: ['expiry', 'expiry date', 'exp', 'expires', 'exp date'], cost: ['cost', 'unit cost', 'cost per unit', 'buying price per unit'],
  pack_cost: ['pack cost', 'cost per pack', 'buying price', 'buying price per pack'], price: ['price', 'unit price', 'selling price', 'price per unit', 'selling price per unit'],
  pack_price: ['pack price', 'price per pack', 'selling price per pack'], pack_size: ['pack size', 'units per pack'], unit: ['unit'] };
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^\ufeff/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',' || ch === ';' || ch === '\t') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
function ImportStock({ onClose, onDone }) {
  const [rows, setRows] = useState(null);
  const [map, setMap] = useState({});
  const [create, setCreate] = useState(false);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = async f => {
    let all;
    if (/\.xlsx?$/i.test(f.name)) {
      // Excel file straight from the shop: read the first sheet (the reader loads only when needed)
      const XLSX = await import('xlsx');
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
      all = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, dateNF: 'yyyy-mm-dd', defval: '' }).map(r => r.map(c => String(c ?? ''))).filter(r => r.some(c => c.trim()));
    } else all = parseCSV(await f.text()); if (all.length < 2) return toast('That file has no rows under the headings', true);
    const head = all[0].map(h => h.trim().toLowerCase()), m = {};
    for (const [k, names] of Object.entries(IMPORT_COLS)) { const i = head.findIndex(h => names.includes(h)); if (i >= 0) m[k] = i; }
    if (m.name == null && m.code == null) return toast('Add a column called "Name" (or "Code") with the item names', true);
    setMap(m); setRows(all.slice(1).map(r => Object.fromEntries(Object.entries(m).map(([k, i]) => [k, (r[i] || '').trim()])))); setRes(null);
  };
  const check = async (apply = false) => {
    setBusy(true);
    try { const r = await api.post('/stock/import', { rows, create_missing: create, apply }); setRes(r); if (apply) { toast(`${r.applied} lines added to stock`); onDone(); } }
    catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const template = () => downloadCSV('MediCore-stock-template.csv', [['Code', 'code'], ['Name', 'name'], ['Packs', 'packs'], ['Loose units', 'qty'], ['Batch', 'batch'], ['Expiry', 'expiry'], ['Cost per pack', 'pack_cost'], ['Price per pack', 'pack_price']],
    [{ code: 'AMX500', name: 'Amoxicillin 500mg capsules', packs: 3, qty: 40, batch: 'AM2291', expiry: '2027-08-31', pack_cost: 240, pack_price: 350 }, { code: '', name: 'Your item name', packs: 2, qty: 0, batch: '', expiry: '31/12/2027', pack_cost: '', pack_price: '' }]);
  const tone = { ok: 'good', new: 'info', missing: 'warn', error: 'bad' };
  return <Modal wide title="Import stock from a list" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button>
    {rows && <button disabled={busy} onClick={() => check(false)}>Check the list</button>}
    {res && <button className="primary" disabled={busy || !(res.ok + res.new)} onClick={() => check(true)}>Add {res.ok + res.new} lines to stock</button>}</>}>
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>Use this when going live. In Excel, keep one row per batch with the item name (or code), how many packs and loose units, batch and expiry, then choose the file here (Excel or CSV both work). MediCore matches each row to the medicine list and shows you the result before anything changes.</p>
      <div className="row"><input type="file" accept=".xlsx,.xls,.csv,text/csv" onChange={e => e.target.files[0] && load(e.target.files[0])} style={{ maxWidth: 320 }} /><button className="sm" onClick={template}>Download a template</button></div>
      {rows && <p className="small" style={{ margin: 0 }}>{rows.length} rows read. Columns found: {Object.keys(map).join(', ')}.</p>}
      {rows && <label className="row small"><input type="checkbox" checked={create} onChange={e => { setCreate(e.target.checked); setRes(null); }} style={{ width: 'auto' }} />Add items that are not in the catalogue as new items (needs a selling price)</label>}
      {res && <>
        <div className="row"><Badge tone="good">{res.ok} matched</Badge>{res.new > 0 && <Badge tone="info">{res.new} new items</Badge>}{res.missing > 0 && <Badge tone="warn">{res.missing} not found</Badge>}{res.errors > 0 && <Badge tone="bad">{res.errors} to fix</Badge>}<span className="right small">Value at cost {money(res.value)}</span></div>
        <div className="tablewrap" style={{ maxHeight: 340, overflow: 'auto' }}><table className="table"><thead><tr><th>Row</th><th>In your list</th><th>Matched to</th><th>Quantity</th><th>Expiry</th><th /></tr></thead>
          <tbody>{res.rows.map(r => <tr key={r.line}><td className="faint">{r.line}</td><td>{r.name}</td><td>{r.item || '-'}</td><td>{r.qty_text}</td><td className="nowrap">{r.expiry || '-'}</td><td><Badge tone={tone[r.status]}>{r.status}</Badge>{r.note && <div className="small faint">{r.note}</div>}</td></tr>)}</tbody></table></div>
        {(res.missing + res.errors) > 0 && <p className="small muted" style={{ margin: 0 }}>Rows marked "not found" or "to fix" are skipped. Fix them in Excel and import them again later; nothing is added twice by checking.</p>}
      </>}
    </div>
  </Modal>;
}
