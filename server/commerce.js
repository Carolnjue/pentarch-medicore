// Pentarch MediCore - shop-floor commerce: shifts and cash-up, returns, barcodes, purchase orders,
// stock transfers between branches, expenses and profit. Registered by index.js.
const G = require('./guard');
module.exports = function commerce(app, H) {
  const { D, R, all, get, run, tx, now, today, wrap, fail, userOf, audit, deduct, fmtQty, stockOf, billTotals, addLine, pad, adminOnly, itemsWithStock, cfg } = H;
  // supplier balances: the owner and the pharmacist who orders stock
  const stockLead = (req, res, next) => ['admin', 'superadmin', 'pharmacist'].includes(req.user.role) ? next() : res.status(403).json({ error: 'Only the pharmacist or an administrator can see supplier accounts' });

  // ---------- supervisor approval: any active administrator's PIN in this organisation ----------
  function supervisor(req, pin) {
    if (['admin', 'superadmin'].includes(req.user.role)) return req.user.name;
    if (!pin) fail('A supervisor PIN is needed for this', 403);
    const orgId = req.user.org_id || req.branch?.org_id;
    const keys = ['sup:' + req.user.id];
    G.check(keys);
    const u = R.all("SELECT * FROM users WHERE org_id=? AND active=1 AND role='admin'", orgId).find(x => D.verifyPin(x.pin_hash, pin));
    if (!u) { G.failed(keys); fail('That supervisor PIN is not correct', 403); }
    G.passed(keys);
    return u.name;
  }
  H.supervisor = supervisor;

  // ================= shifts and cash-up =================
  const openShift = req => get("SELECT * FROM shifts WHERE user_id=? AND status='open' ORDER BY id DESC LIMIT 1", req.user.id);
  H.openShift = openShift;
  function shiftSummary(s) {
    const until = s.closed_at || '9999';
    const pays = all('SELECT method, SUM(amount) amount, COUNT(*) n FROM payments WHERE shift_id=? GROUP BY method ORDER BY amount DESC', s.id);
    const cashIn = pays.filter(p => p.method === 'cash').reduce((a, p) => a + p.amount, 0);
    const paidOut = get("SELECT COALESCE(SUM(amount),0) a FROM expenses WHERE shift_id=? AND method='cash'", s.id).a;
    const refunds = get("SELECT COALESCE(SUM(-amount),0) a, COUNT(*) n FROM payments WHERE shift_id=? AND amount<0", s.id);
    const sales = get('SELECT COUNT(DISTINCT bill_id) n, COALESCE(SUM(amount),0) a FROM payments WHERE shift_id=? AND amount>0', s.id);
    const expected = Math.round(((s.opening_float || 0) + cashIn - paidOut) * 100) / 100;
    return { ...s, byMethod: pays, cashIn, paidOut, refunds: refunds.a, refundCount: refunds.n, receipts: sales.n, taken: sales.a, expected,
      variance: s.counted_cash == null ? null : Math.round((s.counted_cash - expected) * 100) / 100, until };
  }
  app.get('/api/shifts/current', wrap(req => { const s = openShift(req); return s ? shiftSummary(s) : null; }));
  app.post('/api/shifts/open', wrap(req => {
    if (openShift(req)) fail('You already have a shift open');
    const f = Number(req.body.opening_float);
    if (!(f >= 0) || req.body.opening_float === '' || req.body.opening_float == null) fail('Count the float in the drawer and enter it (0 if empty)');
    const id = run("INSERT INTO shifts(user,user_id,opened_at,opening_float_c,status) VALUES(?,?,?,CAST(ROUND(?*100) AS INTEGER),'open')", userOf(req), req.user.id, now(), f).lastInsertRowid;
    audit(req, 'shift-open', 'shift', id);
    return shiftSummary(get('SELECT * FROM shifts WHERE id=?', id));
  }));
  app.post('/api/shifts/close', wrap(req => {
    const s = openShift(req);
    if (!s) fail('No open shift');
    const counted = Number(req.body.counted_cash);
    if (req.body.counted_cash === '' || req.body.counted_cash == null || !(counted >= 0)) fail('Count the cash in the drawer and enter the total');
    const sum = shiftSummary(s);
    const variance = Math.round((counted - sum.expected) * 100) / 100;
    if (Math.abs(variance) >= 1 && !req.body.notes) fail(`The drawer is ${variance > 0 ? 'over' : 'short'} by KES ${Math.abs(variance)}. Add a note explaining it before closing.`);
    run("UPDATE shifts SET closed_at=?, counted_cash_c=CAST(ROUND(?*100) AS INTEGER), expected_cash_c=CAST(ROUND(?*100) AS INTEGER), variance_c=CAST(ROUND(?*100) AS INTEGER), notes=?, status='closed' WHERE id=?", now(), counted, sum.expected, variance, req.body.notes, s.id);
    audit(req, `shift-close variance ${variance}`, 'shift', s.id);
    return shiftSummary(get('SELECT * FROM shifts WHERE id=?', s.id));
  }));
  app.get('/api/shifts', wrap(req => all('SELECT * FROM shifts ORDER BY id DESC LIMIT 60').map(shiftSummary)));
  app.get('/api/shifts/:id', wrap(req => { const s = get('SELECT * FROM shifts WHERE id=?', req.params.id); if (!s) fail('Shift not found', 404); return shiftSummary(s); }));

  // ================= returns and refunds =================
  function refundable(billId) {
    const lines = all("SELECT * FROM bill_lines WHERE bill_id=? AND amount>0 ORDER BY id", billId);
    const done = {};
    for (const r of all('SELECT lines FROM refunds WHERE bill_id=?', billId)) for (const l of JSON.parse(r.lines)) done[l.line_id] = (done[l.line_id] || 0) + l.qty;
    return lines.map(l => ({ ...l, refunded: done[l.id] || 0, left: Math.round((l.qty - (done[l.id] || 0)) * 1000) / 1000 }));
  }
  app.get('/api/bills/:id/refundable', wrap(req => ({ lines: refundable(Number(req.params.id)), refunds: all('SELECT * FROM refunds WHERE bill_id=? ORDER BY id', req.params.id) })));
  app.post('/api/bills/:id/refund', wrap(req => {
    const billId = Number(req.params.id);
    const bill = get('SELECT * FROM bills WHERE id=?', billId);
    if (!bill) fail('Receipt not found', 404);
    if (bill.status !== 'paid') fail('Only paid receipts can be refunded');
    const { lines = [], method = 'cash', reason, restock = true, pin, reference } = req.body;
    if (!reason?.trim()) fail('Give the reason for the return');
    const approver = supervisor(req, pin);
    const avail = Object.fromEntries(refundable(billId).map(l => [l.id, l]));
    const picked = lines.filter(l => Number(l.qty) > 0);
    if (!picked.length) fail('Choose what is being returned');
    let amount = 0;
    const saved = [];
    let refundId;
    tx(() => {
      for (const p of picked) {
        const l = avail[p.line_id];
        if (!l) fail('That line is not on this receipt');
        const q = Number(p.qty);
        if (q > l.left + 1e-9) fail(`Only ${l.left} of “${l.description}” can still be returned`);
        amount += Math.round(q * l.unit_price * 100) / 100;
        saved.push({ line_id: l.id, qty: q, description: l.description, amount: Math.round(q * l.unit_price * 100) / 100 });
        if (restock && l.ref_table === 'items' && l.ref_id) {
          const it = get('SELECT * FROM items WHERE id=?', l.ref_id);
          const byPack = /\(\w+ of \d+\)/.test(l.description) && it.pack_size > 1;
          let units = byPack ? q * it.pack_size : q;
          // put stock back into the batches it came from, newest first
          const moves = all("SELECT batch_id, -SUM(qty) q FROM stock_moves WHERE item_id=? AND ref LIKE ? AND qty<0 GROUP BY batch_id ORDER BY batch_id DESC", it.id, `%-${billId}`);
          for (const m of moves) {
            if (units <= 0) break;
            const back = Math.min(units, m.q);
            run('UPDATE batches SET qty=qty+? WHERE id=?', back, m.batch_id);
            run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', it.id, m.batch_id, back, 'return', 'RET-' + billId, userOf(req), now());
            units -= back;
          }
        }
      }
      amount = Math.round(amount * 100) / 100;
      refundId = run('INSERT INTO refunds(bill_id,amount_c,method,reason,restock,lines,by_user,approved_by,created_at) VALUES(?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?,?,?,?)',
        billId, amount, method, reason.trim(), restock ? 1 : 0, JSON.stringify(saved), userOf(req), approver, now()).lastInsertRowid;
      run('UPDATE refunds SET refund_no=? WHERE id=?', 'RF' + pad(refundId), refundId);
      addLine(billId, `Return RF${pad(refundId)}: ${saved.map(s => `${s.qty} × ${s.description}`).join('; ')}`, 'refund', 'refunds', refundId, 1, -amount, userOf(req));
      run('INSERT INTO payments(bill_id,method,amount_c,reference,by_user,created_at,shift_id) VALUES(?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?)',
        billId, method, -amount, reference || 'RF' + pad(refundId), userOf(req), now(), openShift(req)?.id ?? null);
    });
    audit(req, `refund KES ${amount} approved by ${approver}: ${reason}`, 'bill', billId);
    return { ok: true, refund_no: 'RF' + pad(refundId), amount };
  }));
  // find a receipt to return against
  app.get('/api/receipts/search', wrap(req => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return [];
    return all(`SELECT b.id, b.receipt_no, b.closed_at, b.status, COALESCE(p.first_name||' '||p.last_name, b.customer_name) name FROM bills b LEFT JOIN patients p ON p.id=b.patient_id
      WHERE b.status='paid' AND (b.receipt_no LIKE ? OR b.customer_name LIKE ? OR p.first_name||' '||p.last_name LIKE ? OR EXISTS(SELECT 1 FROM payments x WHERE x.bill_id=b.id AND x.reference LIKE ?))
      ORDER BY b.id DESC LIMIT 15`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`).map(b => ({ ...b, ...billTotals(b.id) }));
  }));

  // ================= barcodes =================
  // GS1: (01) GTIN-14, (17) expiry YYMMDD, (10) batch, (21) serial. Scanners send FNC1 as ASCII 29 (GS).
  function parseGS1(raw) {
    let s = String(raw || '').trim().replace(/^\]d2|^\]C1|^\]Q3/, '');
    if (!/^01\d{14}/.test(s)) return null;
    const out = {};
    while (s.length) {
      const ai = s.slice(0, 2);
      if (ai === '01') { out.gtin = s.slice(2, 16); s = s.slice(16); }
      else if (ai === '17' || ai === '11' || ai === '15') { const d = s.slice(2, 8); if (ai === '17') out.expiry = `20${d.slice(0, 2)}-${d.slice(2, 4)}-${d.slice(4, 6) === '00' ? '28' : d.slice(4, 6)}`; s = s.slice(8); }
      else if (ai === '10' || ai === '21') { const end = s.indexOf('\x1d'); const v = end < 0 ? s.slice(2) : s.slice(2, end); out[ai === '10' ? 'batch' : 'serial'] = v; s = end < 0 ? '' : s.slice(end + 1); }
      else break;
      if (s[0] === '\x1d') s = s.slice(1);
    }
    return out;
  }
  H.parseGS1 = parseGS1;
  const gtinVariants = c => { const d = String(c).replace(/\D/g, ''); return [...new Set([d, d.replace(/^0+/, ''), d.padStart(13, '0'), d.padStart(14, '0')])]; };
  function findByCode(code) {
    const raw = String(code || '').trim();
    if (!raw) return null;
    const gs = parseGS1(raw);
    const codes = gs ? gtinVariants(gs.gtin) : gtinVariants(raw).concat(raw);
    const qs = codes.map(() => '?').join(',');
    const it = get(`SELECT * FROM items WHERE active=1 AND (barcode IN (${qs}) OR gtin IN (${qs}) OR code=?) LIMIT 1`, ...codes, ...codes, raw);
    return it ? { item: { ...it, stock: stockOf(it.id), stock_text: fmtQty(it, stockOf(it.id)) }, gs1: gs } : { item: null, gs1: gs };
  }
  app.get('/api/items/by-code/:code', wrap(req => findByCode(decodeURIComponent(req.params.code))));
  // EAN-13 for shop-made labels: prefix 2 (in-store use), branch-independent item code
  function ean13(base12) { const d = base12.split('').map(Number); const sum = d.reduce((a, x, i) => a + x * (i % 2 ? 3 : 1), 0); return base12 + ((10 - sum % 10) % 10); }
  app.post('/api/items/:id/barcode', wrap(req => {
    const it = get('SELECT * FROM items WHERE id=?', req.params.id);
    if (!it) fail('Item not found', 404);
    let code = String(req.body.barcode || '').trim();
    if (req.body.generate) code = ean13('2' + String(it.id).padStart(11, '0'));
    else {
      const gs = parseGS1(code); if (gs) code = gs.gtin.replace(/^0/, '');
      if (!/^[0-9A-Za-z\-]{4,32}$/.test(code)) fail('Scan or type a valid barcode');
    }
    const other = get('SELECT name FROM items WHERE barcode=? AND id!=?', code, it.id);
    if (other) fail(`That barcode already belongs to ${other.name}`);
    run('UPDATE items SET barcode=? WHERE id=?', code, it.id);
    audit(req, 'barcode ' + code, 'item', it.id);
    return { barcode: code };
  }));

  // ================= customers (pharmacy accounts and loyalty) =================
  app.get('/api/customers', wrap(req => {
    const q = String(req.query.q || '').trim();
    const rows = q ? all('SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? ORDER BY name LIMIT 30', `%${q}%`, `%${q}%`) : all('SELECT * FROM customers ORDER BY id DESC LIMIT 100');
    return rows.map(c => {
      const b = all("SELECT id FROM bills WHERE customer_id=?", c.id);
      const owed = b.map(x => billTotals(x.id).balance).reduce((a, x) => a + Math.max(0, x), 0);
      const spent = get("SELECT COALESCE(SUM(p.amount),0) a FROM payments p JOIN bills b ON b.id=p.bill_id WHERE b.customer_id=?", c.id).a;
      return { ...c, owed, spent, visits: b.length };
    });
  }));
  app.post('/api/customers', wrap(req => {
    const { name, phone, credit_limit, notes } = req.body;
    if (!name?.trim() || !phone) fail('Customer name and phone are required');
    const ph = String(phone).replace(/\s/g, '');
    if (!H.PHONE.test(ph)) fail('Enter a valid Kenyan phone number');
    if (get('SELECT id FROM customers WHERE phone=?', ph)) fail('A customer with that phone already exists');
    if (Number(credit_limit) > 0 && !['admin', 'superadmin'].includes(req.user.role)) fail('Only an administrator can give a customer credit. Save the customer without a limit and ask them.', 403);
    const id = run('INSERT INTO customers(name,phone,credit_limit,notes,created_at) VALUES(?,?,?,?,?)', name.trim(), ph, Number(credit_limit) || 0, notes, now()).lastInsertRowid;
    return get('SELECT * FROM customers WHERE id=?', id);
  }));
  app.put('/api/customers/:id', adminOnly, wrap(req => {
    const c = get('SELECT * FROM customers WHERE id=?', req.params.id);
    if (!c) fail('Customer not found. It may have been removed; refresh the page.', 404);
    run('UPDATE customers SET name=?, credit_limit=?, notes=? WHERE id=?', req.body.name ?? c.name, Number(req.body.credit_limit ?? c.credit_limit), req.body.notes ?? c.notes, c.id);
    return { ok: true };
  }));

  // customer account: statement and paying off what they owe (oldest bills first)
  app.get('/api/customers/:id/statement', wrap(req => {
    const c = get('SELECT * FROM customers WHERE id=?', req.params.id);
    if (!c) fail('Customer not found', 404);
    const bills = all("SELECT * FROM bills WHERE customer_id=? AND status IN ('paid','credit','open') ORDER BY created_at", c.id);
    const rows = [];
    for (const b of bills) {
      const t = billTotals(b.id);
      rows.push({ at: b.closed_at || b.created_at, kind: 'bill', ref: b.receipt_no || ('Bill ' + b.id), amount: t.total, bill_id: b.id });
      for (const p of all('SELECT * FROM payments WHERE bill_id=? ORDER BY created_at', b.id)) rows.push({ at: p.created_at, kind: 'payment', ref: [p.method === 'mpesa' ? 'M-Pesa' : p.method, p.reference].filter(Boolean).join(' '), amount: -p.amount, by: p.by_user });
    }
    rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    let bal = 0; for (const r of rows) { bal += r.amount; r.balance = Math.round(bal * 100) / 100; }
    const open = bills.map(b => ({ id: b.id, ref: b.receipt_no || 'Bill ' + b.id, at: b.closed_at || b.created_at, balance: billTotals(b.id).balance })).filter(b => b.balance > 0.01);
    return { customer: c, rows, owed: open.reduce((a, b) => a + b.balance, 0), open, facility: cfg().facility_name };
  }));
  app.post('/api/customers/:id/pay', wrap(req => {
    const c = get('SELECT * FROM customers WHERE id=?', req.params.id);
    if (!c) fail('Customer not found', 404);
    const { method = 'cash', reference } = req.body; let left = Number(req.body.amount);
    if (!(left > 0)) fail('Enter the amount paid');
    if (method === 'mpesa' && !reference) fail('Enter the M-Pesa code');
    const open = all("SELECT * FROM bills WHERE customer_id=? ORDER BY created_at", c.id).map(b => ({ b, bal: billTotals(b.id).balance })).filter(x => x.bal > 0.01);
    const owed = open.reduce((a, x) => a + x.bal, 0);
    if (!open.length) fail(`${c.name} owes nothing`);
    if (left > owed + 0.01) fail(`${c.name} owes ${Math.round(owed).toLocaleString('en-KE')}. Take only that amount.`);
    return tx(() => {
      const paid = [];
      for (const { b, bal } of open) {
        if (left <= 0) break;
        const take = Math.min(left, bal);
        run('INSERT INTO payments(bill_id,method,amount_c,reference,by_user,created_at,shift_id) VALUES(?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?)', b.id, method, take, reference, userOf(req), now(), openShift(req)?.id ?? null);
        if (billTotals(b.id).balance <= 0.01) run("UPDATE bills SET status='paid' WHERE id=?", b.id);
        paid.push({ ref: b.receipt_no || 'Bill ' + b.id, amount: take }); left -= take;
      }
      audit(req, 'account payment ' + Math.round(Number(req.body.amount)), 'customer', c.id);
      return { paid, remaining: Math.max(0, Math.round((owed - Number(req.body.amount)) * 100) / 100) };
    });
  }));

  // ================= purchase orders =================
  const poView = po => {
    const lines = all('SELECT l.*, i.name, i.pack_size, i.pack_name, i.unit, i.code, i.barcode FROM po_lines l JOIN items i ON i.id=l.item_id WHERE l.po_id=? ORDER BY i.name', po.id)
      .map(l => ({ ...l, stock: stockOf(l.item_id), stock_text: fmtQty(l, stockOf(l.item_id)), received_text: fmtQty(l, l.received), total: Math.round(l.packs * l.pack_cost) }));
    return { ...po, lines, total: lines.reduce((a, l) => a + l.total, 0) };
  };
  app.get('/api/purchase-orders', wrap(() => all('SELECT * FROM purchase_orders ORDER BY id DESC LIMIT 100').map(poView)));
  app.get('/api/purchase-orders/:id', wrap(req => { const po = get('SELECT * FROM purchase_orders WHERE id=?', req.params.id); if (!po) fail('Order not found', 404); return poView(po); }));
  app.get('/api/purchase-orders-suggest', wrap(() => itemsWithStock().filter(i => i.reorder_level > 0 && i.stock <= i.reorder_level).map(i => {
    const target = i.reorder_level * 2;
    const packs = Math.max(1, Math.ceil((target - i.stock) / (i.pack_size || 1)));
    const last = get('SELECT supplier FROM batches WHERE item_id=? AND supplier IS NOT NULL ORDER BY id DESC LIMIT 1', i.id);
    return { item_id: i.id, name: i.name, stock_text: fmtQty(i, i.stock), reorder_text: fmtQty(i, i.reorder_level), packs, pack_name: i.pack_name, pack_size: i.pack_size, pack_cost: Math.round((i.cost || 0) * (i.pack_size || 1)), supplier: last?.supplier || null };
  })));
  app.post('/api/purchase-orders', wrap(req => {
    const { supplier, lines = [], notes, expected } = req.body;
    if (!supplier?.trim()) fail('Choose the supplier');
    const ok = lines.filter(l => l.item_id && Number(l.packs) > 0);
    if (!ok.length) fail('Add at least one item with a quantity');
    let id;
    tx(() => {
      if (!get('SELECT id FROM suppliers WHERE name=?', supplier.trim())) run('INSERT INTO suppliers(name) VALUES(?)', supplier.trim());
      id = run("INSERT INTO purchase_orders(supplier,status,notes,expected,created_by,created_at) VALUES(?,'draft',?,?,?,?)", supplier.trim(), notes, expected, userOf(req), now()).lastInsertRowid;
      run('UPDATE purchase_orders SET po_no=? WHERE id=?', 'PO' + pad(id, 5), id);
      for (const l of ok) run('INSERT INTO po_lines(po_id,item_id,packs,pack_cost) VALUES(?,?,?,?)', id, l.item_id, Number(l.packs), Number(l.pack_cost) || 0);
    });
    return poView(get('SELECT * FROM purchase_orders WHERE id=?', id));
  }));
  app.post('/api/purchase-orders/:id/status', wrap(req => {
    const po = get('SELECT * FROM purchase_orders WHERE id=?', req.params.id);
    if (!po) fail('Purchase order not found. It may have been removed; refresh the page.', 404);
    const st = req.body.status;
    if (!['sent', 'cancelled'].includes(st)) fail('Unknown status');
    if (po.status === 'received') fail('This order is already received');
    run('UPDATE purchase_orders SET status=?, sent_at=COALESCE(sent_at, ?) WHERE id=?', st, st === 'sent' ? now() : null, po.id);
    return poView(get('SELECT * FROM purchase_orders WHERE id=?', po.id));
  }));
  // receive against the order: each line gets packs, batch number and expiry
  app.post('/api/purchase-orders/:id/receive', wrap(req => {
    const po = get('SELECT * FROM purchase_orders WHERE id=?', req.params.id);
    if (!po || ['received', 'cancelled'].includes(po.status)) fail('This order cannot be received');
    const got = (req.body.lines || []).filter(l => Number(l.packs) > 0 || Number(l.loose) > 0);
    if (!got.length) fail('Enter what arrived');
    tx(() => {
      for (const l of got) {
        const pl = get('SELECT l.*, i.pack_size, i.name FROM po_lines l JOIN items i ON i.id=l.item_id WHERE l.id=? AND l.po_id=?', l.line_id, po.id);
        if (!pl) fail('Line not on this order');
        if (!l.expiry) fail(`Expiry date is required for ${pl.name}`);
        if (l.expiry <= today()) fail(`${pl.name}: that batch has already expired`);
        const qty = (Number(l.packs) || 0) * pl.pack_size + (Number(l.loose) || 0);
        const cost = Number(l.pack_cost || pl.pack_cost) / pl.pack_size;
        const b = run('INSERT INTO batches(item_id,batch_no,expiry,qty,cost,supplier,received_at,po_id) VALUES(?,?,?,?,?,?,?,?)',
          pl.item_id, l.batch_no || 'B' + Date.now().toString().slice(-6), l.expiry, qty, cost, po.supplier, now(), po.id).lastInsertRowid;
        run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', pl.item_id, b, qty, 'receive', `${po.po_no} ${po.supplier}${req.body.invoice ? ' inv ' + req.body.invoice : ''}`, userOf(req), now());
        run('UPDATE po_lines SET received=received+? WHERE id=?', qty, pl.id);
        if (cost > 0) run('UPDATE items SET cost=? WHERE id=?', cost, pl.item_id);
      }
      // the delivery becomes a supplier invoice, so what is owed to suppliers is always known
      const value = got.reduce((a, l) => { const pl = get('SELECT l.*, i.pack_size FROM po_lines l JOIN items i ON i.id=l.item_id WHERE l.id=?', l.line_id); return a + ((Number(l.packs) || 0) + (Number(l.loose) || 0) / pl.pack_size) * Number(l.pack_cost || pl.pack_cost); }, 0);
      if (value > 0) {
        const sup = get('SELECT * FROM suppliers WHERE name=?', po.supplier) || {};
        const due = D.addDays(now(), Number(req.body.terms_days ?? sup.terms_days ?? 30)).slice(0, 10);
        const inv = run('INSERT INTO supplier_invoices(supplier,invoice_no,po_id,date,due_date,amount_c,notes,created_by,created_at) VALUES(?,?,?,?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?)', po.supplier, req.body.invoice || po.po_no, po.id, today(), due, Math.round(value * 100) / 100, 'Delivery against ' + po.po_no, userOf(req), now()).lastInsertRowid;
        if (req.body.paid_now) run('INSERT INTO supplier_payments(supplier,invoice_id,amount_c,method,reference,date,by_user,created_at) VALUES(?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?,?)', po.supplier, inv, Math.round(value * 100) / 100, req.body.paid_method || 'cash', req.body.paid_ref || '', today(), userOf(req), now());
      }
      const open = all('SELECT l.*, i.pack_size FROM po_lines l JOIN items i ON i.id=l.item_id WHERE l.po_id=?', po.id).some(l => l.received < l.packs * l.pack_size);
      run('UPDATE purchase_orders SET status=?, closed_at=? WHERE id=?', open ? 'partial' : 'received', open ? null : now(), po.id);
    });
    audit(req, 'receive ' + po.po_no, 'purchase_order', po.id);
    const markup = Number(cfg().default_markup ?? 33);
    const under = got.map(l => get('SELECT i.* FROM po_lines l JOIN items i ON i.id=l.item_id WHERE l.id=?', l.line_id)).filter(it => { const sell = it.pack_size > 1 && !it.sell_loose ? it.pack_price / it.pack_size : it.price; return it.cost > 0 && (sell - it.cost) / it.cost * 100 < markup - 8; }).length;
    return { ...poView(get('SELECT * FROM purchase_orders WHERE id=?', po.id)), price_review: under };
  }));

  // ================= stock transfers between branches of one organisation =================
  const branchName = id => R.get('SELECT name FROM branches WHERE id=?', id)?.name;
  const tView = t => ({ ...t, lines: JSON.parse(t.lines), from_name: branchName(t.from_branch), to_name: branchName(t.to_branch) });
  app.get('/api/transfers', wrap(req => R.all('SELECT * FROM transfers WHERE from_branch=? OR to_branch=? ORDER BY id DESC LIMIT 100', req.branch.id, req.branch.id).map(tView)));
  app.post('/api/transfers', wrap(req => {
    const { to_branch, lines = [], notes } = req.body;
    const dest = R.get('SELECT * FROM branches WHERE id=?', Number(to_branch));
    if (!dest || dest.org_id !== req.branch.org_id || dest.id === req.branch.id) fail('Choose another branch of this organisation');
    const ok = lines.filter(l => Number(l.qty) > 0);
    if (!ok.length) fail('Add the items to send');
    const out = [];
    tx(() => {
      for (const l of ok) {
        const it = get('SELECT * FROM items WHERE id=?', l.item_id);
        const units = l.mode === 'pack' ? Number(l.qty) * it.pack_size : Number(l.qty);
        const before = all('SELECT id, batch_no, expiry, cost, qty FROM batches WHERE item_id=? AND qty>0 AND expiry>=? ORDER BY expiry, id', it.id, today());
        deduct(it.id, units, 'transfer-out', 'TRF to ' + dest.name, userOf(req));
        const batches = [];
        for (const b of before) { const now2 = get('SELECT qty FROM batches WHERE id=?', b.id).qty; const taken = b.qty - now2; if (taken > 0) batches.push({ batch_no: b.batch_no, expiry: b.expiry, cost: b.cost, qty: taken }); }
        out.push({ code: it.code, name: it.name, units, qty_text: fmtQty(it, units), batches });
      }
    });
    const id = R.run("INSERT INTO transfers(org_id,from_branch,to_branch,status,lines,notes,created_by,created_at) VALUES(?,?,?,'in_transit',?,?,?,?)",
      req.branch.org_id, req.branch.id, dest.id, JSON.stringify(out), notes, userOf(req), now()).lastInsertRowid;
    audit(req, `transfer TRF${id} to ${dest.name}`, 'transfer', id);
    return tView(R.get('SELECT * FROM transfers WHERE id=?', id));
  }));
  app.post('/api/transfers/:id/receive', wrap(req => {
    const t = R.get('SELECT * FROM transfers WHERE id=?', req.params.id);
    if (!t || t.to_branch !== req.branch.id) fail('This transfer is not addressed to this branch');
    if (t.status !== 'in_transit') fail('Already received');
    tx(() => {
      for (const l of JSON.parse(t.lines)) {
        let it = get('SELECT * FROM items WHERE code=?', l.code) || get('SELECT * FROM items WHERE name=?', l.name);
        if (!it) fail(`${l.name} is not in this branch's item list. Add it first, then receive.`);
        for (const b of l.batches) {
          const bid = run('INSERT INTO batches(item_id,batch_no,expiry,qty,cost,supplier,received_at) VALUES(?,?,?,?,?,?,?)', it.id, b.batch_no, b.expiry, b.qty, b.cost, 'Transfer from ' + branchName(t.from_branch), now()).lastInsertRowid;
          run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', it.id, bid, b.qty, 'transfer-in', 'TRF' + t.id + ' from ' + branchName(t.from_branch), userOf(req), now());
        }
      }
    });
    R.run("UPDATE transfers SET status='received', received_by=?, received_at=? WHERE id=?", userOf(req), now(), t.id);
    return tView(R.get('SELECT * FROM transfers WHERE id=?', t.id));
  }));
  app.post('/api/transfers/:id/cancel', wrap(req => {
    const t = R.get('SELECT * FROM transfers WHERE id=?', req.params.id);
    if (!t || t.from_branch !== req.branch.id || t.status !== 'in_transit') fail('Only the sending branch can cancel a transfer still in transit');
    tx(() => {
      for (const l of JSON.parse(t.lines)) {
        const it = get('SELECT * FROM items WHERE code=?', l.code) || get('SELECT * FROM items WHERE name=?', l.name);
        for (const b of l.batches) {
          const bid = run('INSERT INTO batches(item_id,batch_no,expiry,qty,cost,supplier,received_at) VALUES(?,?,?,?,?,?,?)', it.id, b.batch_no, b.expiry, b.qty, b.cost, 'Cancelled transfer', now()).lastInsertRowid;
          run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', it.id, bid, b.qty, 'transfer-cancel', 'TRF' + t.id, userOf(req), now());
        }
      }
    });
    R.run("UPDATE transfers SET status='cancelled', received_by=?, received_at=? WHERE id=?", userOf(req), now(), t.id);
    return { ok: true };
  }));

  // ================= expenses =================
  const EXP_CATS = ['Rent', 'Salaries and wages', 'Electricity and water', 'Internet and phone', 'Transport and delivery', 'Cleaning and supplies', 'Repairs and maintenance', 'Licences and fees', 'Marketing', 'Bank and M-Pesa charges', 'Other'];
  app.get('/api/expenses', wrap(req => {
    const from = req.query.from || D.addDays(now(), -30), to = req.query.to || today();
    return { categories: EXP_CATS, rows: all('SELECT * FROM expenses WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC', from, to) };
  }));
  app.post('/api/expenses', wrap(req => {
    const { date, category, description, amount, method, reference } = req.body;
    if (!(Number(amount) > 0)) fail('Enter the amount');
    if (!category) fail('Choose a category');
    const shift = method === 'cash' ? openShift(req) : null;
    const id = run('INSERT INTO expenses(date,category,description,amount_c,method,reference,shift_id,by_user,created_at) VALUES(?,?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?,?)',
      date || today(), category, description, Number(amount), method || 'cash', reference, shift?.id ?? null, userOf(req), now()).lastInsertRowid;
    audit(req, `expense KES ${amount} ${category}`, 'expense', id);
    return get('SELECT * FROM expenses WHERE id=?', id);
  }));
  app.delete('/api/expenses/:id', adminOnly, wrap(req => { run('DELETE FROM expenses WHERE id=?', req.params.id); audit(req, 'expense deleted', 'expense', Number(req.params.id)); return { ok: true }; }));

  // ================= profit and loss =================
  app.get('/api/reports/profit', adminOnly, wrap(req => {
    const from = req.query.from || D.addDays(now(), -29), to = req.query.to || today();
    const range = [from, to + 'T23:59:59'];
    const sales = get("SELECT COALESCE(SUM(amount),0) a FROM bill_lines WHERE amount>0 AND kind NOT IN ('discount','refund') AND created_at BETWEEN ? AND ?", ...range).a;
    const discounts = -get("SELECT COALESCE(SUM(amount),0) a FROM bill_lines WHERE kind='discount' AND created_at BETWEEN ? AND ?", ...range).a;
    const refunds = -get("SELECT COALESCE(SUM(amount),0) a FROM bill_lines WHERE kind='refund' AND created_at BETWEEN ? AND ?", ...range).a;
    const cogsRows = all(`SELECT i.id, i.name, i.grp, SUM(-m.qty) units, SUM(-m.qty * COALESCE(b.cost, i.cost, 0)) cost FROM stock_moves m JOIN items i ON i.id=m.item_id LEFT JOIN batches b ON b.id=m.batch_id
      WHERE m.type IN ('sale','dispense','consumable','return') AND m.created_at BETWEEN ? AND ? GROUP BY i.id`, ...range);
    const cogs = cogsRows.reduce((a, r) => a + r.cost, 0);
    const lossRows = all(`SELECT m.type, SUM(-m.qty * COALESCE(b.cost, i.cost, 0)) cost FROM stock_moves m JOIN items i ON i.id=m.item_id LEFT JOIN batches b ON b.id=m.batch_id
      WHERE m.type IN ('adjust','dispose') AND m.qty<0 AND m.created_at BETWEEN ? AND ? GROUP BY m.type`, ...range);
    const shrinkage = lossRows.reduce((a, r) => a + r.cost, 0);
    const exp = all('SELECT category, SUM(amount) amount FROM expenses WHERE date BETWEEN ? AND ? GROUP BY category ORDER BY amount DESC', from, to);
    const expenses = exp.reduce((a, r) => a + r.amount, 0);
    const itemSales = all(`SELECT l.ref_id id, SUM(l.amount) revenue FROM bill_lines l WHERE l.ref_table='items' AND l.amount>0 AND l.created_at BETWEEN ? AND ? GROUP BY l.ref_id`, ...range);
    const byItem = {};
    for (const r of cogsRows) byItem[r.id] = { id: r.id, name: r.name, grp: r.grp, units: r.units, cost: r.cost, revenue: 0 };
    for (const r of itemSales) (byItem[r.id] ||= { id: r.id, name: get('SELECT name FROM items WHERE id=?', r.id)?.name, units: 0, cost: 0, revenue: 0 }).revenue += r.revenue;
    // dispensed prescriptions are billed per visit; add their revenue by item
    for (const r of all(`SELECT p.item_id id, SUM(l.amount) revenue FROM bill_lines l JOIN prescriptions p ON p.id=l.ref_id WHERE l.ref_table='prescriptions' AND l.created_at BETWEEN ? AND ? GROUP BY p.item_id`, ...range))
      (byItem[r.id] ||= { id: r.id, name: get('SELECT name FROM items WHERE id=?', r.id)?.name, units: 0, cost: 0, revenue: 0 }).revenue += r.revenue;
    const items = Object.values(byItem).filter(r => r.revenue > 0).map(r => ({ ...r, profit: r.revenue - r.cost, margin: r.revenue ? Math.round((r.revenue - r.cost) / r.revenue * 100) : 0 })).sort((a, b) => b.profit - a.profit);
    const netSales = sales - discounts - refunds;
    const gross = netSales - cogs;
    const dead = itemsWithStock().filter(i => i.stock > 0 && !get("SELECT 1 FROM stock_moves WHERE item_id=? AND type IN ('sale','dispense') AND created_at>=? LIMIT 1", i.id, D.addDays(now(), -90)))
      .map(i => ({ id: i.id, name: i.name, stock_text: fmtQty(i, i.stock), value: Math.round(i.stock * (i.cost || 0)) })).sort((a, b) => b.value - a.value).slice(0, 25);
    const bySource = all("SELECT kind, SUM(amount) amount FROM bill_lines WHERE amount>0 AND kind NOT IN ('discount','refund') AND created_at BETWEEN ? AND ? GROUP BY kind ORDER BY amount DESC", ...range);
    return { from, to, sales, discounts, refunds, netSales, cogs, gross, grossMargin: netSales ? Math.round(gross / netSales * 100) : 0, shrinkage, expenses, expenseByCat: exp,
      net: gross - expenses - shrinkage, items: items.slice(0, 40), worst: [...items].sort((a, b) => a.margin - b.margin).slice(0, 10), dead, bySource };
  }));

  // ================= cashier and item sales report =================
  app.get('/api/reports/sales', wrap(req => {
    const from = req.query.from || today(), to = req.query.to || today();
    const range = [from, to + 'T23:59:59'];
    return {
      from, to,
      byCashier: all('SELECT by_user, method, SUM(amount) amount, COUNT(*) n FROM payments WHERE created_at BETWEEN ? AND ? GROUP BY by_user, method ORDER BY by_user', ...range),
      byHour: all("SELECT substr(created_at,12,2) hour, SUM(amount) amount, COUNT(DISTINCT bill_id) n FROM payments WHERE amount>0 AND created_at BETWEEN ? AND ? GROUP BY hour ORDER BY hour", ...range),
      items: all("SELECT description, SUM(qty) qty, SUM(amount) amount FROM bill_lines WHERE kind='drug' AND amount>0 AND created_at BETWEEN ? AND ? GROUP BY description ORDER BY amount DESC LIMIT 60", ...range),
      refunds: all('SELECT r.*, b.receipt_no FROM refunds r JOIN bills b ON b.id=r.bill_id WHERE r.created_at BETWEEN ? AND ? ORDER BY r.id DESC', ...range),
      shifts: all('SELECT * FROM shifts WHERE opened_at BETWEEN ? AND ? ORDER BY id DESC', ...range).map(shiftSummary),
      receipts: get("SELECT COUNT(*) n FROM bills WHERE status='paid' AND closed_at BETWEEN ? AND ?", ...range).n,
    };
  }));

  // ---------- stock take: print a count sheet, enter what is on the shelf, post the differences ----------
  const countView = id => {
    const sc = get('SELECT * FROM stock_counts WHERE id=?', id);
    if (!sc) fail('Stock count not found', 404);
    const lines = all(`SELECT l.*, i.name, i.code, i.unit, i.pack_size, i.pack_name, i.location, i.shop_cat, b.batch_no, b.expiry
      FROM stock_count_lines l JOIN items i ON i.id=l.item_id LEFT JOIN batches b ON b.id=l.batch_id WHERE l.count_id=? ORDER BY i.name, b.expiry`, sc.id)
      .map(l => ({ ...l, expected_text: fmtQty(l, l.expected), counted_text: l.counted == null ? '' : fmtQty(l, l.counted), diff: l.counted == null ? null : l.counted - l.expected }));
    const done = lines.filter(l => l.counted != null);
    const val = done.reduce((s, l) => s + (l.counted - l.expected) * (l.cost || 0), 0);
    return { ...sc, lines, counted: done.length, total: lines.length, short_lines: done.filter(l => l.counted < l.expected).length, over_lines: done.filter(l => l.counted > l.expected).length, value_diff: Math.round(val) };
  };
  app.get('/api/stock-counts', wrap(() => all('SELECT * FROM stock_counts ORDER BY id DESC LIMIT 50').map(sc => {
    const t = get('SELECT COUNT(*) n, SUM(CASE WHEN counted IS NOT NULL THEN 1 ELSE 0 END) c, SUM(CASE WHEN counted IS NOT NULL THEN (counted-expected)*COALESCE(cost,0) ELSE 0 END) v FROM stock_count_lines WHERE count_id=?', sc.id);
    return { ...sc, total: t.n, counted: t.c || 0, value_diff: Math.round(t.v || 0) };
  })));
  app.get('/api/stock-counts/:id', wrap(req => countView(req.params.id)));
  app.post('/api/stock-counts', wrap(req => {
    const { category, location, note } = req.body;
    if (get("SELECT id FROM stock_counts WHERE status='open'")) fail('Finish or cancel the open stock count first');
    let items = all("SELECT * FROM items WHERE active=1 AND category!='service'");
    if (category) items = items.filter(i => i.shop_cat === category || i.category === category);
    if (location) items = items.filter(i => (i.location || '').toLowerCase() === String(location).toLowerCase());
    return tx(() => {
      const n = (get('SELECT COUNT(*) n FROM stock_counts').n || 0) + 1;
      const id = run('INSERT INTO stock_counts(count_no,scope,status,note,created_by,created_at) VALUES(?,?,?,?,?,?)', 'SC' + pad(n, 4), [category, location].filter(Boolean).join(' · ') || 'Whole store', 'open', note, userOf(req), now()).lastInsertRowid;
      for (const it of items) {
        const bs = all('SELECT * FROM batches WHERE item_id=? AND qty>0 AND expiry>=? ORDER BY expiry', it.id, today());
        if (!bs.length) run('INSERT INTO stock_count_lines(count_id,item_id,batch_id,expected,cost) VALUES(?,?,?,?,?)', id, it.id, null, 0, it.cost);
        for (const b of bs) run('INSERT INTO stock_count_lines(count_id,item_id,batch_id,expected,cost) VALUES(?,?,?,?,?)', id, it.id, b.id, b.qty, b.cost ?? it.cost);
      }
      audit(req, 'stock count started', 'SC' + pad(n, 4));
      return countView(id);
    });
  }));
  app.post('/api/stock-counts/:id/lines', wrap(req => {
    const sc = get('SELECT * FROM stock_counts WHERE id=?', req.params.id);
    if (!sc || sc.status !== 'open') fail('This count is not open');
    for (const l of req.body.lines || []) {
      const v = l.counted === '' || l.counted == null ? null : Number(l.counted);
      if (v != null && (Number.isNaN(v) || v < 0)) fail('Counts must be zero or more');
      run('UPDATE stock_count_lines SET counted=? WHERE id=? AND count_id=?', v, l.id, sc.id);
    }
    return countView(sc.id);
  }));
  app.post('/api/stock-counts/:id/post', adminOnly, wrap(req => {
    const v = countView(req.params.id);
    if (v.status !== 'open') fail('This count is already closed');
    if (!v.counted) fail('Enter at least one counted quantity');
    return tx(() => {
      for (const l of v.lines) {
        if (l.counted == null || l.counted === l.expected) continue;
        const diff = l.counted - l.expected;
        let batchId = l.batch_id;
        // apply the difference, not the count itself, so sales made while the count was open are not undone
        if (batchId) run('UPDATE batches SET qty=MAX(0, qty+?) WHERE id=?', diff, batchId);
        else {
          // stock found that the system did not have: book it as a new batch at current cost, expiry unknown (one year)
          const exp = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
          batchId = run('INSERT INTO batches(item_id,batch_no,expiry,qty,cost,supplier,received_at) VALUES(?,?,?,?,?,?,?)', l.item_id, 'COUNT-' + v.count_no, exp, l.counted, l.cost, 'Stock count', now()).lastInsertRowid;
        }
        run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', l.item_id, batchId, diff, 'adjust', 'Stock count ' + v.count_no, userOf(req), now());
      }
      run("UPDATE stock_counts SET status='posted', posted_by=?, posted_at=? WHERE id=?", userOf(req), now(), v.id);
      audit(req, 'stock count posted', `${v.count_no}: ${v.short_lines} short, ${v.over_lines} over, value ${v.value_diff}`);
      return countView(v.id);
    });
  }));
  app.post('/api/stock-counts/:id/cancel', adminOnly, wrap(req => {
    run("UPDATE stock_counts SET status='cancelled', posted_by=?, posted_at=? WHERE id=? AND status='open'", userOf(req), now(), req.params.id);
    return { ok: true };
  }));

  // ---------- the owner's end-of-day summary (also shared on WhatsApp) ----------
  app.get('/api/reports/daily', adminOnly, wrap(req => {
    const day = req.query.date || today();
    const range = [day, day + 'T23:59:59'];
    const pay = all('SELECT method, SUM(amount) amount FROM payments WHERE created_at BETWEEN ? AND ? GROUP BY method ORDER BY amount DESC', ...range);
    const collected = pay.reduce((a, r) => a + r.amount, 0);
    const receipts = get("SELECT COUNT(*) n FROM bills WHERE status IN ('paid','credit') AND closed_at BETWEEN ? AND ?", ...range).n;
    const sales = get("SELECT COALESCE(SUM(amount),0) a FROM bill_lines WHERE kind NOT IN ('refund') AND created_at BETWEEN ? AND ?", ...range).a;
    const refunds = -get("SELECT COALESCE(SUM(amount),0) a FROM bill_lines WHERE kind='refund' AND created_at BETWEEN ? AND ?", ...range).a;
    const cogs = get(`SELECT COALESCE(SUM(-m.qty * COALESCE(b.cost, i.cost, 0)),0) c FROM stock_moves m JOIN items i ON i.id=m.item_id LEFT JOIN batches b ON b.id=m.batch_id
      WHERE m.type IN ('sale','dispense','consumable','return') AND m.created_at BETWEEN ? AND ?`, ...range).c;
    const expenses = get('SELECT COALESCE(SUM(amount),0) a FROM expenses WHERE date=?', day).a;
    const shifts = all('SELECT * FROM shifts WHERE closed_at BETWEEN ? AND ? ORDER BY id', ...range).map(x => ({ user: x.user, variance: x.variance, notes: x.notes }));
    const open = all("SELECT user, opened_at FROM shifts WHERE status='open'");
    const top = all("SELECT description, SUM(qty) qty, SUM(amount) amount FROM bill_lines WHERE amount>0 AND kind NOT IN ('discount','refund') AND created_at BETWEEN ? AND ? GROUP BY description ORDER BY amount DESC LIMIT 5", ...range);
    const items = itemsWithStock();
    const low = items.filter(i => i.stock <= i.reorder_level && i.category !== 'reagent' && i.category !== 'service');
    const out = low.filter(i => i.stock <= 0);
    const soon = all('SELECT b.qty, b.expiry, b.cost, i.name, i.unit, i.pack_size, i.pack_name FROM batches b JOIN items i ON i.id=b.item_id WHERE b.qty>0 AND b.expiry>=? AND b.expiry<=? ORDER BY b.expiry', today(), D.addDays(now(), 60));
    const soonValue = soon.reduce((a, b) => a + b.qty * (b.cost || 0), 0);
    const supDue = all('SELECT * FROM supplier_invoices WHERE due_date<=?', D.addDays(now(), 7).slice(0, 10)).reduce((a, i) => a + Math.max(0, i.amount - get('SELECT COALESCE(SUM(amount),0) a FROM supplier_payments WHERE invoice_id=?', i.id).a), 0);
    const facility = cfg().facility_name || 'MediCore';
    const gross = sales - refunds - cogs;
    const K = n => 'KES ' + Math.round(n).toLocaleString('en-KE');
    const lines = [
      `*${facility}: ${new Date(day + 'T12:00:00').toLocaleDateString('en-KE', { weekday: 'long', day: 'numeric', month: 'long' })}*`,
      `Collected: ${K(collected)} from ${receipts} receipt${receipts === 1 ? '' : 's'}` + (pay.length ? ` (${pay.map(p => `${({ mpesa: 'M-Pesa', cash: 'cash', card: 'card', sha: 'SHA', insurance: 'insurance', credit: 'account' })[p.method] || p.method} ${K(p.amount)}`).join(', ')})` : ''),
      `Billed today: ${K(sales - refunds)} · gross profit ${K(gross)}` + (sales - refunds > 0 ? ` (${Math.round(gross / (sales - refunds) * 100)}%)` : ''),
      refunds ? `Refunds: ${K(refunds)}` : null,
      expenses ? `Expenses paid: ${K(expenses)}` : null,
      ...shifts.map(x => `Cash-up ${x.user}: ${x.variance === 0 ? 'balanced' : (x.variance > 0 ? 'over ' : 'short ') + K(Math.abs(x.variance))}${x.notes ? ` (${x.notes})` : ''}`),
      open.length ? `Shift still open: ${open.map(o => o.user).join(', ')}` : null,
      top.length ? `Top earners: ${top.slice(0, 3).map(t => t.description.replace(/ - .*$/, '').replace(/ \(.*\)$/, '')).join(', ')}` : null,
      `Out of stock: ${out.length} · Low: ${low.length - out.length}`,
      soon.length ? `Expiring in 60 days: ${soon.length} batch${soon.length === 1 ? '' : 'es'} worth ${K(soonValue)}` : null,
      supDue > 0 ? `Suppliers due in 7 days or overdue: ${K(supDue)}` : null,
      '_Sent from Pentarch MediCore_',
    ].filter(Boolean);
    return { day, collected, receipts, pay, sales, refunds, cogs, gross, expenses, shifts, open, top, low: low.slice(0, 15).map(i => ({ name: i.name, stock_text: fmtQty(i, i.stock), out: i.stock <= 0 })), low_count: low.length, out_count: out.length,
      expiring: soon.slice(0, 15).map(b => ({ name: b.name, expiry: b.expiry, qty_text: fmtQty(b, b.qty), value: Math.round(b.qty * (b.cost || 0)) })), expiring_count: soon.length, expiring_value: Math.round(soonValue),
      text: lines.join('\n'), owner_whatsapp: cfg().owner_whatsapp || '' };
  }));

  // ---------- expired, damaged and recalled stock: write-off with a disposal register ----------
  const REASONS = ['Expired', 'Damaged', 'Recalled by manufacturer or PPB', 'Returned to supplier', 'Other'];
  app.get('/api/disposals/candidates', wrap(() => {
    const soon = D.addDays(now(), 60).slice(0, 10);
    return all(`SELECT b.*, i.name, i.code, i.unit, i.pack_size, i.pack_name, i.controlled FROM batches b JOIN items i ON i.id=b.item_id WHERE b.qty>0 AND b.expiry<=? ORDER BY b.expiry`, soon)
      .map(b => ({ ...b, expired: b.expiry < today(), qty_text: fmtQty(b, b.qty), value: Math.round(b.qty * (b.cost || 0)) }));
  }));
  app.get('/api/disposals', wrap(req => {
    const rows = all(`SELECT d.*, i.name, i.unit, i.pack_size, i.pack_name, i.controlled FROM disposals d JOIN items i ON i.id=d.item_id ORDER BY d.id DESC LIMIT 500`)
      .map(d => ({ ...d, qty_text: fmtQty(d, d.qty), value: Math.round(d.qty * (d.cost || 0)) }));
    return { rows, reasons: REASONS };
  }));
  app.post('/api/disposals', wrap(req => {
    if (!['admin', 'superadmin', 'pharmacist'].includes(req.user.role)) fail('Only a pharmacist or administrator can write off stock');
    const { lines = [], reason, method, witness, note } = req.body;
    if (!REASONS.includes(reason)) fail('Choose why the stock is being written off');
    if (!method?.trim()) fail('Say how it will be disposed of or returned');
    if (!witness?.trim()) fail('Name a witness. Disposal must be witnessed.');
    const todo = lines.filter(l => Number(l.qty) > 0);
    if (!todo.length) fail('Choose at least one batch and quantity');
    return tx(() => {
      const n = (get('SELECT COUNT(DISTINCT disp_no) n FROM disposals').n || 0) + 1, no = 'DSP' + pad(n, 4);
      let value = 0;
      for (const l of todo) {
        const b = get('SELECT * FROM batches WHERE id=?', l.batch_id); if (!b) fail('Batch not found');
        const q = Math.min(Number(l.qty), b.qty);
        if (!(q > 0)) continue;
        run('UPDATE batches SET qty=qty-? WHERE id=?', q, b.id);
        run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', b.item_id, b.id, -q, 'dispose', `${no} ${reason}`, userOf(req), now());
        run('INSERT INTO disposals(disp_no,item_id,batch_id,batch_no,expiry,qty,cost,reason,method,witness,note,by_user,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
          no, b.item_id, b.id, b.batch_no, b.expiry, q, b.cost, reason, method.trim(), witness.trim(), note, userOf(req), now());
        value += q * (b.cost || 0);
      }
      audit(req, `stock written off ${no}: ${reason}, value ${Math.round(value)}`, 'disposal', n);
      return { disp_no: no, lines: todo.length, value: Math.round(value) };
    });
  }));

  // ---------- supplier accounts: invoices from deliveries, payments, what is owed and when ----------
  const invBal = inv => inv.amount - get('SELECT COALESCE(SUM(amount),0) a FROM supplier_payments WHERE invoice_id=?', inv.id).a;
  app.get('/api/supplier-accounts', stockLead, wrap(() => {
    const names = [...new Set([...all('SELECT name FROM suppliers').map(r => r.name), ...all('SELECT DISTINCT supplier FROM supplier_invoices').map(r => r.supplier)])].filter(Boolean);
    const t = today();
    const rows = names.map(n => {
      const invs = all('SELECT * FROM supplier_invoices WHERE supplier=?', n).map(i => ({ ...i, balance: invBal(i) }));
      const open = invs.filter(i => i.balance > 0.5);
      const sup = get('SELECT * FROM suppliers WHERE name=?', n) || { name: n };
      return { ...sup, name: n, invoiced: invs.reduce((a, i) => a + i.amount, 0), paid: get('SELECT COALESCE(SUM(amount),0) a FROM supplier_payments WHERE supplier=?', n).a,
        owed: open.reduce((a, i) => a + i.balance, 0), overdue: open.filter(i => i.due_date < t).reduce((a, i) => a + i.balance, 0),
        next_due: open.map(i => i.due_date).sort()[0] || null, open_invoices: open.length };
    }).sort((a, b) => b.owed - a.owed);
    return { rows, owed: rows.reduce((a, r) => a + r.owed, 0), overdue: rows.reduce((a, r) => a + r.overdue, 0), due_week: all('SELECT * FROM supplier_invoices WHERE due_date<=?', D.addDays(now(), 7).slice(0, 10)).reduce((a, i) => a + Math.max(0, invBal(i)), 0) };
  }));
  app.get('/api/supplier-accounts/statement', stockLead, wrap(req => {
    const n = String(req.query.supplier || '');
    const rows = [
      ...all('SELECT * FROM supplier_invoices WHERE supplier=?', n).map(i => ({ at: i.date, kind: 'invoice', ref: i.invoice_no, due: i.due_date, amount: i.amount, id: i.id, balance_open: invBal(i) })),
      ...all('SELECT * FROM supplier_payments WHERE supplier=?', n).map(p => ({ at: p.date, kind: 'payment', ref: [p.method === 'mpesa' ? 'M-Pesa' : p.method, p.reference].filter(Boolean).join(' '), amount: -p.amount, by: p.by_user })),
    ].sort((a, b) => String(a.at).localeCompare(String(b.at)) || (a.kind === 'invoice' ? -1 : 1));
    let bal = 0; for (const r of rows) { bal += r.amount; r.balance = Math.round(bal * 100) / 100; }
    return { supplier: get('SELECT * FROM suppliers WHERE name=?', n) || { name: n }, rows, owed: Math.max(0, bal) };
  }));
  app.post('/api/supplier-invoices', adminOnly, wrap(req => {
    const { supplier, invoice_no, date, due_date, amount, notes } = req.body;
    if (!supplier?.trim()) fail('Choose the supplier'); if (!(Number(amount) > 0)) fail('Enter the invoice amount');
    if (!get('SELECT id FROM suppliers WHERE name=?', supplier.trim())) run('INSERT INTO suppliers(name) VALUES(?)', supplier.trim());
    run('INSERT INTO supplier_invoices(supplier,invoice_no,date,due_date,amount_c,notes,created_by,created_at) VALUES(?,?,?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?)', supplier.trim(), invoice_no, date || today(), due_date || D.addDays(now(), 30).slice(0, 10), Number(amount), notes, userOf(req), now());
    audit(req, `supplier invoice ${invoice_no || ''} ${supplier} ${amount}`, 'supplier', null);
    return { ok: true };
  }));
  app.post('/api/supplier-payments', adminOnly, wrap(req => {
    const { supplier, method = 'bank', reference } = req.body; let left = Number(req.body.amount);
    if (!(left > 0)) fail('Enter the amount paid');
    const open = all('SELECT * FROM supplier_invoices WHERE supplier=? ORDER BY due_date, id', supplier).map(i => ({ i, bal: invBal(i) })).filter(x => x.bal > 0.5);
    const owed = open.reduce((a, x) => a + x.bal, 0);
    if (left > owed + 0.5) fail(`You owe ${supplier} ${Math.round(owed).toLocaleString('en-KE')}. Pay only that amount.`);
    return tx(() => {
      for (const { i, bal } of open) { if (left <= 0) break; const take = Math.min(left, bal); run('INSERT INTO supplier_payments(supplier,invoice_id,amount_c,method,reference,date,by_user,created_at) VALUES(?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?,?)', supplier, i.id, take, method, reference, today(), userOf(req), now()); left -= take; }
      audit(req, `paid supplier ${supplier} ${req.body.amount}`, 'supplier', null);
      return { ok: true, remaining: Math.max(0, Math.round(owed - Number(req.body.amount))) };
    });
  }));
  app.put('/api/suppliers/:id', adminOnly, wrap(req => {
    const s0 = get('SELECT * FROM suppliers WHERE id=?', req.params.id); if (!s0) fail('Supplier not found');
    run('UPDATE suppliers SET phone=?, email=?, contact=?, terms_days=?, paybill=? WHERE id=?', req.body.phone ?? s0.phone, req.body.email ?? s0.email, req.body.contact ?? s0.contact, Number(req.body.terms_days ?? s0.terms_days ?? 30), req.body.paybill ?? s0.paybill, s0.id);
    return { ok: true };
  }));

  // ---------- pricing: keep every item at the facility's markup over its latest cost ----------
  const roundUp = (v, step) => Math.ceil(v / step) * step;
  const suggest = (it, markup) => {
    const unit = it.cost * (1 + markup / 100);
    const step = unit >= 1000 ? 50 : unit >= 100 ? 10 : unit >= 20 ? 5 : 1;
    const price = roundUp(unit, step);
    const pack = it.pack_size > 1 ? roundUp(it.cost * it.pack_size * (1 + markup / 100), it.cost * it.pack_size >= 1000 ? 50 : 10) : price;
    return { price, pack_price: pack };
  };
  app.get('/api/pricing/review', wrap(req => {
    const markup = Number(req.query.markup ?? cfg().default_markup ?? 33);
    const min = Number(req.query.min ?? Math.max(0, markup - 8));
    const rows = all("SELECT * FROM items WHERE active=1 AND cost>0 AND category NOT IN ('service') ORDER BY name").map(it => {
      const sell = it.pack_size > 1 && !it.sell_loose ? it.pack_price / it.pack_size : it.price;
      const margin = sell > 0 ? Math.round((sell - it.cost) / sell * 1000) / 10 : -100;
      const mk = it.cost > 0 ? Math.round((sell - it.cost) / it.cost * 1000) / 10 : 0;
      const sug = suggest(it, markup);
      return { id: it.id, name: it.name, code: it.code, unit: it.unit, pack_size: it.pack_size, pack_name: it.pack_name, sell_loose: it.sell_loose, cost: it.cost, pack_cost: it.cost * it.pack_size,
        price: it.price, pack_price: it.pack_price, margin, markup: mk, below: mk < min, loss: sell < it.cost, suggested: sug,
        last_change: get('SELECT created_at FROM price_changes WHERE item_id=? ORDER BY id DESC LIMIT 1', it.id)?.created_at || null };
    });
    return { markup, min, rows, below: rows.filter(r => r.below).length, loss: rows.filter(r => r.loss).length };
  }));
  app.post('/api/pricing/apply', adminOnly, wrap(req => {
    const list = (req.body.items || []).filter(x => Number(x.price) > 0);
    if (!list.length) fail('Choose at least one item');
    tx(() => {
      for (const x of list) {
        const it = get('SELECT * FROM items WHERE id=?', x.id); if (!it) continue;
        const np = Number(x.price), npp = Number(x.pack_price || it.pack_price);
        if (np === it.price && npp === it.pack_price) continue;
        run('UPDATE items SET price=?, pack_price=? WHERE id=?', np, npp, it.id);
        run('INSERT INTO price_changes(item_id,old_price,new_price,old_pack_price,new_pack_price,cost,reason,by_user,created_at) VALUES(?,?,?,?,?,?,?,?,?)', it.id, it.price, np, it.pack_price, npp, it.cost, req.body.reason || 'Markup review', userOf(req), now());
      }
    });
    audit(req, `prices updated for ${list.length} items`, 'pricing', null);
    return { ok: true, updated: list.length };
  }));
  app.get('/api/pricing/history', wrap(() => all('SELECT p.*, i.name FROM price_changes p JOIN items i ON i.id=p.item_id ORDER BY p.id DESC LIMIT 200')));

  // ---------- SHA and insurance claims: what is owed by payers, and its progress ----------
  const CLAIM_STATUS = ['pending', 'submitted', 'paid', 'part-paid', 'rejected'];
  app.get('/api/claims', wrap(req => {
    const t = Date.now();
    const rows = all(`SELECT p.id payment_id, p.method payer, p.amount, p.reference, p.created_at, p.bill_id, b.receipt_no, b.patient_id, b.customer_name,
        COALESCE(pt.first_name||' '||pt.last_name, b.customer_name) patient, pt.mrn, pt.sha_number, c.status, c.scheme, c.member_no, c.claim_no, c.submitted_at, c.paid_amount, c.paid_at, c.remittance, c.reason
      FROM payments p JOIN bills b ON b.id=p.bill_id LEFT JOIN patients pt ON pt.id=b.patient_id LEFT JOIN claims c ON c.payment_id=p.id
      WHERE p.method IN ('sha','insurance') AND p.amount>0 ORDER BY p.created_at DESC LIMIT 1000`)
      .map(r => {
        // what the clerk types on the SHA portal or insurer form, and what will get the claim rejected if missing
        const b = get('SELECT visit_id FROM bills WHERE id=?', r.bill_id);
        const n = b?.visit_id ? get("SELECT diagnosis, dx_code FROM notes WHERE visit_id=? AND COALESCE(diagnosis,'')!='' ORDER BY id DESC LIMIT 1", b.visit_id) : null;
        const member = r.member_no || r.sha_number || '';
        const problems = [];
        if (!member) problems.push(r.payer === 'sha' ? 'No SHA number' : 'No member number');
        if (b?.visit_id && !n) problems.push('No diagnosis');
        else if (n && !n.dx_code) problems.push('No ICD-10 code');
        return { ...r, status: r.status || 'pending', member_no: member, diagnosis: n?.diagnosis || null, dx_code: n?.dx_code || null, problems,
          age: Math.floor((t - new Date(r.created_at)) / 864e5), outstanding: ['paid', 'rejected'].includes(r.status) ? 0 : r.amount - (r.paid_amount || 0) };
      });
    const open = rows.filter(r => r.outstanding > 0);
    const band = (a, b) => open.filter(r => r.age >= a && r.age <= b).reduce((s, r) => s + r.outstanding, 0);
    return { rows, statuses: CLAIM_STATUS, outstanding: open.reduce((s, r) => s + r.outstanding, 0),
      ageing: { d30: band(0, 30), d60: band(31, 60), d90: band(61, 90), older: band(91, 1e6) },
      byPayer: ['sha', 'insurance'].map(p => ({ payer: p, outstanding: open.filter(r => r.payer === p).reduce((s, r) => s + r.outstanding, 0), count: open.filter(r => r.payer === p).length })),
      rejected: rows.filter(r => r.status === 'rejected').reduce((s, r) => s + r.amount, 0) };
  }));
  // a whole batch at once: the week's claims sent on the SHA portal, or one remittance that pays many claims
  app.post('/api/claims/batch', wrap(req => {
    const { payment_ids = [], action, claim_no, remittance, scheme } = req.body;
    const ids = [...new Set(payment_ids.map(Number).filter(Boolean))];
    if (!ids.length) fail('Tick the claims first');
    if (!['submitted', 'paid'].includes(action)) fail('Choose what to record for these claims');
    if (action === 'paid' && !String(remittance || '').trim()) fail('Enter the remittance or payment reference');
    let done = 0;
    tx(() => {
      for (const id of ids) {
        const p = get("SELECT * FROM payments WHERE id=? AND method IN ('sha','insurance')", id);
        if (!p) fail(`Claim ${id} not found`, 404);
        const ex = get('SELECT * FROM claims WHERE payment_id=?', p.id);
        const st = ex?.status || 'pending';
        if (action === 'submitted' && st !== 'pending') continue;
        if (action === 'paid' && !['submitted', 'part-paid'].includes(st)) continue;
        const pt = get('SELECT p.sha_number FROM bills b LEFT JOIN patients p ON p.id=b.patient_id WHERE b.id=?', p.bill_id);
        const v = action === 'submitted'
          ? { status: 'submitted', submitted_at: now(), claim_no: ex?.claim_no || (claim_no ? `${claim_no}` : null), paid: ex?.paid_amount ?? null, paid_at: ex?.paid_at ?? null, remittance: ex?.remittance ?? null }
          : { status: 'paid', submitted_at: ex?.submitted_at, claim_no: ex?.claim_no, paid: p.amount, paid_at: now(), remittance: String(remittance).trim() };
        if (ex) run('UPDATE claims SET status=?, scheme=COALESCE(?,scheme), claim_no=?, submitted_at=?, paid_amount_c=CAST(ROUND(?*100) AS INTEGER), paid_at=?, remittance=?, by_user=?, updated_at=? WHERE id=?',
          v.status, scheme || null, v.claim_no, v.submitted_at, v.paid, v.paid_at, v.remittance, userOf(req), now(), ex.id);
        else run('INSERT INTO claims(payment_id,status,scheme,member_no,claim_no,submitted_at,paid_amount_c,paid_at,remittance,by_user,updated_at) VALUES(?,?,?,?,?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?)',
          p.id, v.status, scheme || (p.method === 'sha' ? 'SHA' : null), pt?.sha_number || null, v.claim_no, v.submitted_at, v.paid, v.paid_at, v.remittance, userOf(req), now());
        done++;
      }
    });
    audit(req, `claims batch ${action}: ${done} of ${ids.length}${claim_no ? ' batch ' + claim_no : ''}${remittance ? ' remittance ' + remittance : ''}`, 'claims', null);
    return { ok: true, updated: done, skipped: ids.length - done };
  }));
  app.post('/api/claims/:paymentId', wrap(req => {
    const p = get("SELECT * FROM payments WHERE id=? AND method IN ('sha','insurance')", req.params.paymentId);
    if (!p) fail('Claim not found');
    const b = req.body;
    if (b.status && !CLAIM_STATUS.includes(b.status)) fail('Unknown status');
    if (b.status === 'rejected' && !b.reason?.trim()) fail('Record why the claim was rejected');
    if (['paid', 'part-paid'].includes(b.status) && !(Number(b.paid_amount) > 0)) fail('Enter the amount the payer paid');
    const ex = get('SELECT * FROM claims WHERE payment_id=?', p.id);
    const v = {
      status: b.status || ex?.status || 'pending', scheme: b.scheme ?? ex?.scheme, member_no: b.member_no ?? ex?.member_no, claim_no: b.claim_no ?? ex?.claim_no,
      submitted_at: b.status === 'submitted' && !ex?.submitted_at ? now() : ex?.submitted_at,
      paid_amount: b.paid_amount != null ? Number(b.paid_amount) : ex?.paid_amount, paid_at: ['paid', 'part-paid'].includes(b.status) ? now() : ex?.paid_at,
      remittance: b.remittance ?? ex?.remittance, reason: b.reason ?? ex?.reason,
    };
    if (ex) run('UPDATE claims SET status=?, scheme=?, member_no=?, claim_no=?, submitted_at=?, paid_amount_c=CAST(ROUND(?*100) AS INTEGER), paid_at=?, remittance=?, reason=?, by_user=?, updated_at=? WHERE id=?', v.status, v.scheme, v.member_no, v.claim_no, v.submitted_at, v.paid_amount, v.paid_at, v.remittance, v.reason, userOf(req), now(), ex.id);
    else run('INSERT INTO claims(payment_id,status,scheme,member_no,claim_no,submitted_at,paid_amount_c,paid_at,remittance,reason,by_user,updated_at) VALUES(?,?,?,?,?,?,CAST(ROUND(?*100) AS INTEGER),?,?,?,?,?)', p.id, v.status, v.scheme, v.member_no, v.claim_no, v.submitted_at, v.paid_amount, v.paid_at, v.remittance, v.reason, userOf(req), now());
    audit(req, `claim ${p.id} ${v.status}`, 'payment', p.id);
    return { ok: true };
  }));

  // ---------- opening stock import: the shop's own list (CSV from Excel) matched to the catalogue ----------
  const normDate = v => {
    v = String(v || '').trim(); let m;
    if ((m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    if ((m = v.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/))) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
    if ((m = v.match(/^(\d{1,2})[\/.-](\d{4})$/))) { const d = new Date(Date.UTC(+m[2], +m[1], 0)); return d.toISOString().slice(0, 10); } // month/year: last day of that month
    return null;
  };
  const num = v => { const n = Number(String(v ?? '').replace(/[, ]|KES|ksh/gi, '')); return Number.isFinite(n) ? n : NaN; };
  app.post('/api/stock/import', wrap(req => {
    if (!['admin', 'superadmin', 'pharmacist'].includes(req.user.role)) fail('Only a pharmacist or administrator can import stock');
    const rows = (req.body.rows || []).slice(0, 5000), apply = !!req.body.apply, create = !!req.body.create_missing;
    if (!rows.length) fail('The file has no rows');
    const items = all('SELECT * FROM items WHERE active=1');
    const byCode = new Map(items.map(i => [String(i.code).toLowerCase(), i])), byBar = new Map(items.filter(i => i.barcode).map(i => [String(i.barcode), i]));
    const byName = new Map(items.map(i => [i.name.toLowerCase().trim(), i]));
    const find = r => {
      if (r.code && byCode.get(String(r.code).toLowerCase().trim())) return byCode.get(String(r.code).toLowerCase().trim());
      if (r.barcode && byBar.get(String(r.barcode).trim())) return byBar.get(String(r.barcode).trim());
      const n = String(r.name || '').toLowerCase().trim(); if (!n) return null;
      if (byName.get(n)) return byName.get(n);
      const words = n.split(/[^a-z0-9.\/]+/).filter(w => w.length > 1);
      const hits = items.filter(i => words.every(w => i.name.toLowerCase().includes(w)));
      return hits.length === 1 ? { ...hits[0], _guess: true } : null;
    };
    const t = today();
    const out = rows.map((r, i) => {
      const line = i + 2, it = find(r);
      const qty = (num(r.packs) > 0 && it ? num(r.packs) * it.pack_size : 0) + (num(r.qty) > 0 ? num(r.qty) : 0);
      const expiry = normDate(r.expiry);
      const res = { line, name: r.name || r.code, item_id: it?.id || null, item: it?.name || null, qty, qty_text: it ? fmtQty(it, qty) : String(qty), expiry, batch: r.batch || '', status: 'ok', note: '' };
      if (!it && !create) return { ...res, status: 'missing', note: 'Not in the catalogue. Tick "add missing items" or fix the name.' };
      if (!it && !(num(r.price) > 0 || num(r.pack_price) > 0)) return { ...res, status: 'error', note: 'New item needs a selling price' };
      if (!(qty > 0)) return { ...res, status: 'error', note: 'Quantity missing' };
      if (!expiry) return { ...res, status: 'error', note: 'Expiry date missing or unreadable (use 2027-03-31 or 31/03/2027)' };
      if (expiry <= t) return { ...res, status: 'error', note: 'Already expired. Write it off instead of importing.' };
      return { ...res, status: it ? 'ok' : 'new', note: it?._guess ? 'Matched by similar name: check it is right' : '' };
    });
    const good = out.filter(o => o.status === 'ok' || o.status === 'new');
    if (apply) tx(() => {
      for (const o of good) {
        const r = rows[o.line - 2];
        let it = o.item_id && get('SELECT * FROM items WHERE id=?', o.item_id);
        if (!it) {
          const pack = Math.max(1, num(r.pack_size) || 1), packPrice = num(r.pack_price) || num(r.price) * pack, unitPrice = num(r.price) || packPrice / pack;
          const id = run(`INSERT INTO items(code,name,form,category,grp,shop_cat,unit,pack_size,pack_name,price,pack_price,cost,reorder_level,web,sell_loose,barcode) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
            r.code || 'I' + Date.now().toString().slice(-5) + o.line, String(r.name).trim(), 'tablet', 'drug', 'Other', 'Prescription medicines', r.unit || (pack > 1 ? 'tab' : 'pc'), pack, pack > 1 ? 'box' : (r.unit || 'pc'),
            unitPrice, packPrice, num(r.cost) || unitPrice * 0.7, pack * 2, pack > 1 ? 1 : 0, r.barcode || null).lastInsertRowid;
          it = get('SELECT * FROM items WHERE id=?', id); o.item_id = id; o.item = it.name;
        }
        const cost = num(r.cost) > 0 ? num(r.cost) : num(r.pack_cost) > 0 ? num(r.pack_cost) / it.pack_size : it.cost;
        const bid = run('INSERT INTO batches(item_id,batch_no,expiry,qty,cost,supplier,received_at) VALUES(?,?,?,?,?,?,?)', it.id, o.batch || 'OPEN' + o.line, o.expiry, o.qty, cost, 'Opening stock', now()).lastInsertRowid;
        run('INSERT INTO stock_moves(item_id,batch_id,qty,type,ref,by_user,created_at) VALUES(?,?,?,?,?,?,?)', it.id, bid, o.qty, 'receive', 'Opening stock import', userOf(req), now());
        const upd = [];
        if (num(r.cost) > 0 || num(r.pack_cost) > 0) upd.push(['cost', cost]);
        if (num(r.price) > 0 && o.status === 'ok') upd.push(['price', num(r.price)]);
        if (num(r.pack_price) > 0 && o.status === 'ok') upd.push(['pack_price', num(r.pack_price)]);
        if (r.barcode && !it.barcode) upd.push(['barcode', String(r.barcode)]);
        for (const [k, v] of upd) run(`UPDATE items SET ${k}=? WHERE id=?`, v, it.id);
      }
      audit(req, `opening stock import: ${good.length} lines`, 'stock', null);
    });
    return { rows: out, ok: out.filter(o => o.status === 'ok').length, new: out.filter(o => o.status === 'new').length, missing: out.filter(o => o.status === 'missing').length, errors: out.filter(o => o.status === 'error').length, applied: apply ? good.length : 0,
      value: Math.round(good.reduce((a, o) => { const r = rows[o.line - 2]; const it = o.item_id && get('SELECT cost, pack_size FROM items WHERE id=?', o.item_id); return a + o.qty * (num(r.cost) > 0 ? num(r.cost) : num(r.pack_cost) > 0 && it ? num(r.pack_cost) / it.pack_size : it?.cost || 0); }, 0)) };
  }));

  // ---------- the owner's to-do list: everything that needs a decision today, each with where to act ----------
  app.get('/api/todo', stockLead, wrap(req => {
    const t = today(), items = [];
    const K = n => 'KES ' + Math.round(n).toLocaleString('en-KE');
    const push = (level, title, detail, href, tab) => items.push({ level, title, detail, href, tab });
    const openShifts = all("SELECT * FROM shifts WHERE status='open' AND opened_at<?", t);
    if (openShifts.length) push('bad', `${openShifts.length} shift${openShifts.length > 1 ? 's' : ''} left open from an earlier day`, openShifts.map(x => x.user).join(', ') + ': close and count the cash', '#/billing', 'shifts');
    const expired = get("SELECT COUNT(*) n, COALESCE(SUM(qty*COALESCE(cost,0)),0) v FROM batches WHERE qty>0 AND expiry<?", t);
    if (expired.n) push('bad', `${expired.n} expired batch${expired.n > 1 ? 'es' : ''} still on the shelf`, `${K(expired.v)} at cost: take off the shelf and write off`, '#/pharmacy', 'disposal');
    const supOver = all('SELECT * FROM supplier_invoices WHERE due_date<?', t).map(i => i.amount - get('SELECT COALESCE(SUM(amount),0) a FROM supplier_payments WHERE invoice_id=?', i.id).a).filter(x => x > 0.5);
    if (supOver.length) push('warn', `${K(supOver.reduce((a, x) => a + x, 0))} overdue to suppliers`, `${supOver.length} invoice${supOver.length > 1 ? 's' : ''} past the due date`, '#/pharmacy', 'suppliers');
    const claimsToSubmit = get("SELECT COUNT(*) n, COALESCE(SUM(p.amount),0) v FROM payments p LEFT JOIN claims c ON c.payment_id=p.id WHERE p.method IN ('sha','insurance') AND p.amount>0 AND (c.status IS NULL OR c.status='pending')");
    if (claimsToSubmit.n) push('warn', `${claimsToSubmit.n} SHA / insurance claim${claimsToSubmit.n > 1 ? 's' : ''} to submit`, `${K(claimsToSubmit.v)} waiting to be claimed`, '#/billing', 'claims');
    const oldClaims = get("SELECT COUNT(*) n FROM payments p JOIN claims c ON c.payment_id=p.id WHERE c.status='submitted' AND p.created_at<?", D.addDays(now(), -30));
    if (oldClaims.n) push('warn', `${oldClaims.n} claim${oldClaims.n > 1 ? 's' : ''} submitted over 30 days ago and unpaid`, 'Follow up with the payer', '#/billing', 'claims');
    const debt = all("SELECT b.id FROM bills b WHERE b.status='credit' AND b.customer_id IS NOT NULL").map(b => billTotals(b.id).balance).filter(x => x > 0.5);
    if (debt.length) push('info', `${K(debt.reduce((a, x) => a + x, 0))} owed by account customers`, `${debt.length} unpaid account purchase${debt.length > 1 ? 's' : ''}`, '#/billing', 'customers');
    const soon = get("SELECT COUNT(*) n, COALESCE(SUM(qty*COALESCE(cost,0)),0) v FROM batches WHERE qty>0 AND expiry>=? AND expiry<=?", t, D.addDays(now(), 60).slice(0, 10));
    if (soon.n) push('info', `${soon.n} batch${soon.n > 1 ? 'es' : ''} expire within 60 days`, `${K(soon.v)} at cost: sell first, or return to supplier`, '#/pharmacy', 'disposal');
    const low = itemsWithStock().filter(i => i.stock <= i.reorder_level && i.category !== 'reagent' && i.category !== 'service');
    if (low.length) push('info', `${low.length} item${low.length > 1 ? 's' : ''} at or below reorder level`, low.slice(0, 3).map(i => i.name).join(', ') + (low.length > 3 ? '…' : ''), '#/pharmacy', 'po');
    const priced = all("SELECT * FROM items WHERE active=1 AND cost>0 AND category NOT IN ('service')").map(it => { const sell = it.pack_size > 1 && !it.sell_loose ? it.pack_price / it.pack_size : it.price; return { name: it.name, loss: sell < it.cost, mk: (sell - it.cost) / it.cost * 100 }; });
    const target = Number(cfg().default_markup ?? 33), lossN = priced.filter(x => x.loss), belowN = priced.filter(x => !x.loss && x.mk < target - 8);
    if (lossN.length) push('bad', `${lossN.length} item${lossN.length > 1 ? 's' : ''} selling below cost`, lossN.slice(0, 2).map(x => x.name).join(', ') + ': review prices', '#/pharmacy', 'prices');
    else if (belowN.length) push('info', `${belowN.length} item${belowN.length > 1 ? 's' : ''} below your target markup`, 'Review prices after the last deliveries', '#/pharmacy', 'prices');
    const count = get("SELECT MAX(posted_at) d FROM stock_counts WHERE status='posted'").d;
    if (!count || count < D.addDays(now(), -30)) push('info', count ? 'No stock count in the last 30 days' : 'No stock count yet', 'Count one category this week', '#/pharmacy', 'count');
    // clinical items, for clinics and hospitals
    const toValidate = get("SELECT COUNT(*) n FROM lab_orders WHERE status='resulted'").n;
    if (toValidate) push('warn', `${toValidate} lab result${toValidate > 1 ? 's' : ''} waiting validation`, 'A second person checks before results are released', '#/lab', 'validate');
    const waits = all("SELECT created_at FROM visits WHERE status IN ('waiting_triage','waiting_doctor') AND created_at>=?", t).filter(v => Date.now() - new Date(v.created_at) > 60 * 60e3);
    if (waits.length) push('bad', `${waits.length} patient${waits.length > 1 ? 's' : ''} waiting over an hour`, 'Check the queue and call them in', '#/queue');
    const noObs = all("SELECT a.id, a.visit_id FROM admissions a WHERE a.status='admitted'").filter(a => { const v = get('SELECT MAX(created_at) d FROM vitals WHERE visit_id=?', a.visit_id).d; return !v || Date.now() - new Date(v) > 8 * 3600e3; });
    if (noObs.length) push('warn', `${noObs.length} admitted patient${noObs.length > 1 ? 's' : ''} without observations for 8 hours`, 'Record temperature, pulse, breathing and BP on the ward', '#/wards');
    const order = { bad: 0, warn: 1, info: 2 };
    // the pharmacist sees the stock side of the list; the owner sees everything
    const mine = req.user.role === 'pharmacist' ? items.filter(i => i.href === '#/pharmacy') : items;
    return mine.sort((a, b) => order[a.level] - order[b.level]);
  }));
};
