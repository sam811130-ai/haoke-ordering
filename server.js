// 皓客食桌 QR 點餐系統 — zero-dependency Node.js (>=18)
// Run: node server.js   (PORT env, default 3000)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DIR = __dirname;
const DATA_FILE = path.join(DIR, 'data.json');
const SEED_FILE = path.join(DIR, 'menu-seed.json');
const INDEX_FILE = fs.existsSync(path.join(DIR, 'public', 'index.html'))
  ? path.join(DIR, 'public', 'index.html')
  : path.join(DIR, 'index.html');

let db;
function load() {
  if (fs.existsSync(DATA_FILE)) {
    db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } else {
    const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
    db = { menu: seed, orders: [], seq: 0, settings: {}, tables: {} };
    save();
  }
}
function save() {
  fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(db, null, 1));
  fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
}
load();
if (!db.tables) db.tables = {};
function tableOpen(n) { return !db.tables[n] || db.tables[n].open !== false; }

// ---- PIN / sessions ----
const sessions = new Map(); // token -> {role, exp}
const attempts = new Map(); // role -> {count, lockedUntil}
function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}
function setPin(role, pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  db.settings[role + 'Pin'] = { salt, hash: hashPin(pin, salt) };
  save();
}
function checkPin(role, pin) {
  const rec = db.settings[role + 'Pin'];
  if (!rec) return false;
  const a = Buffer.from(hashPin(pin, rec.salt), 'hex');
  const b = Buffer.from(rec.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function login(role, pin) {
  const now = Date.now();
  const att = attempts.get(role) || { count: 0, lockedUntil: 0 };
  if (att.lockedUntil > now) return { error: 'locked', retryAfter: Math.ceil((att.lockedUntil - now) / 1000) };
  if (!checkPin(role, pin)) {
    att.count++;
    if (att.count >= 5) { att.lockedUntil = now + 5 * 60 * 1000; att.count = 0; }
    attempts.set(role, att);
    return { error: 'bad_pin' };
  }
  attempts.delete(role);
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { role, exp: now + 12 * 3600 * 1000 });
  return { token, role };
}
function auth(req, roles) {
  const s = sessions.get(req.headers['x-token'] || '');
  if (!s || s.exp < Date.now() || !roles.includes(s.role)) return null;
  return s;
}

// ---- helpers ----
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}
function orderTotal(o) {
  return o.items.reduce((s, i) => s + (i.price || 0) * i.qty, 0);
}
function orderStatus(o) {
  if (o.cancelled) return 'cancelled';
  if (o.items.every((i) => i.status === 'done')) return 'done';
  if (o.items.some((i) => i.status === 'cooking' || i.status === 'done')) return 'cooking';
  return 'pending';
}
function publicOrder(o) {
  return { ...o, status: orderStatus(o), total: orderTotal(o) };
}
function todayStats() {
  const today = new Date().toDateString();
  const todays = db.orders.filter((o) => !o.cancelled && new Date(o.createdAt).toDateString() === today);
  return {
    revenue: todays.filter((o) => o.paid).reduce((s, o) => s + orderTotal(o), 0),
    orderCount: todays.length,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/' || p === '/index.html' || p === '/staff' || p === '/staff/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(INDEX_FILE));
    }
    if (p === '/api/config') {
      return send(res, 200, {
        counterPinSet: !!db.settings.counterPin,
        kitchenPinSet: !!db.settings.kitchenPin,
      });
    }
    if (p === '/api/menu') return send(res, 200, db.menu);

    if (p === '/api/guest/state') {
      const table = Number(url.searchParams.get('table'));
      if (!(table >= 1 && table <= 6)) return send(res, 400, { error: 'bad_table' });
      const orders = db.orders.filter((o) => o.table === table && !o.paid && !o.cancelled).map(publicOrder);
      return send(res, 200, { orders, open: tableOpen(table), total: orders.reduce((s, o) => s + o.total, 0) });
    }

    if (p === '/api/order' && req.method === 'POST') {
      const b = await readBody(req);
      const table = Number(b.table);
      if (!(table >= 1 && table <= 6)) return send(res, 400, { error: 'bad_table' });
      if (!tableOpen(table)) return send(res, 403, { error: 'table_closed' });
      if (!Array.isArray(b.items) || !b.items.length) return send(res, 400, { error: 'empty' });
      const items = [];
      for (const it of b.items) {
        const m = db.menu.items.find((x) => x.id === it.id);
        if (!m || !m.available) return send(res, 400, { error: 'unavailable', id: it.id });
        const qty = Math.max(1, Math.min(99, Number(it.qty) || 1));
        items.push({
          id: m.id, zh: m.zh, en: m.en, th: m.th, price: m.marketPrice ? null : m.price,
          marketPrice: !!m.marketPrice, qty, note: String(it.note || '').slice(0, 100), status: 'pending',
        });
      }
      const order = { id: ++db.seq, table, items, createdAt: Date.now(), paid: false, cancelled: false };
      db.orders.push(order);
      save();
      return send(res, 200, { order: publicOrder(order) });
    }

    if (p === '/api/auth/setup' && req.method === 'POST') {
      const b = await readBody(req);
      if (db.settings.counterPin) return send(res, 400, { error: 'already_set' });
      if (!/^\d{4,8}$/.test(String(b.pin || ''))) return send(res, 400, { error: 'pin_format' });
      setPin('counter', b.pin);
      return send(res, 200, login('counter', b.pin));
    }
    if (p === '/api/auth/login' && req.method === 'POST') {
      const b = await readBody(req);
      if (!['counter', 'kitchen'].includes(b.role)) return send(res, 400, { error: 'bad_role' });
      const r = login(b.role, b.pin);
      return send(res, r.error ? 401 : 200, r);
    }

    // ---- staff (kitchen + counter) ----
    if (p === '/api/staff/state') {
      if (!auth(req, ['counter', 'kitchen'])) return send(res, 401, { error: 'unauthorized' });
      const active = db.orders.filter((o) => !o.paid && !o.cancelled).map(publicOrder);
      const today = new Date().toDateString();
      const todayOrders = db.orders.filter((o) => new Date(o.createdAt).toDateString() === today).map(publicOrder);
      return send(res, 200, { orders: active, stats: todayStats(), menu: db.menu, tables: Object.fromEntries([1,2,3,4,5,6].map(n=>[n,tableOpen(n)])), todayOrders });
    }
    if (p === '/api/kitchen/item' && req.method === 'POST') {
      if (!auth(req, ['counter', 'kitchen'])) return send(res, 401, { error: 'unauthorized' });
      const b = await readBody(req);
      const o = db.orders.find((x) => x.id === b.orderId);
      if (!o || !o.items[b.itemIndex]) return send(res, 404, { error: 'not_found' });
      if (!['pending', 'cooking', 'done'].includes(b.status)) return send(res, 400, { error: 'bad_status' });
      o.items[b.itemIndex].status = b.status;
      save();
      return send(res, 200, { order: publicOrder(o) });
    }
    if (p === '/api/kitchen/order' && req.method === 'POST') {
      if (!auth(req, ['counter', 'kitchen'])) return send(res, 401, { error: 'unauthorized' });
      const b = await readBody(req);
      const o = db.orders.find((x) => x.id === b.orderId);
      if (!o) return send(res, 404, { error: 'not_found' });
      if (!['pending', 'cooking', 'done'].includes(b.status)) return send(res, 400, { error: 'bad_status' });
      o.items.forEach((i) => { i.status = b.status; });
      save();
      return send(res, 200, { order: publicOrder(o) });
    }

    // ---- counter only ----
    const counterOnly = ['/api/counter/checkout', '/api/counter/cancel', '/api/counter/qty',
      '/api/counter/menu', '/api/counter/kitchen-pin', '/api/counter/counter-pin', '/api/counter/open-table'];
    if (counterOnly.includes(p) && req.method === 'POST') {
      if (!auth(req, ['counter'])) return send(res, 401, { error: 'unauthorized' });
      const b = await readBody(req);
      if (p === '/api/counter/checkout') {
        const table = Number(b.table);
        let total = 0;
        db.orders.forEach((o) => {
          if (o.table === table && !o.paid && !o.cancelled) { o.paid = true; o.paidAt = Date.now(); total += orderTotal(o); }
        });
        db.tables[table] = { open: false };
        save();
        return send(res, 200, { ok: true, total });
      }
      if (p === '/api/counter/open-table') {
        const table = Number(b.table);
        if (!(table >= 1 && table <= 6)) return send(res, 400, { error: 'bad_table' });
        db.tables[table] = { open: true };
        save();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/counter/cancel') {
        const o = db.orders.find((x) => x.id === b.orderId);
        if (!o) return send(res, 404, { error: 'not_found' });
        o.cancelled = true; save();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/counter/qty') {
        const o = db.orders.find((x) => x.id === b.orderId);
        if (!o || !o.items[b.itemIndex]) return send(res, 404, { error: 'not_found' });
        o.items[b.itemIndex].qty = Math.max(0, Math.min(99, Number(b.qty) || 0));
        if (o.items[b.itemIndex].qty === 0) o.items.splice(b.itemIndex, 1);
        save();
        return send(res, 200, { order: publicOrder(o) });
      }
      if (p === '/api/counter/kitchen-pin' || p === '/api/counter/counter-pin') {
        if (!/^\d{4,8}$/.test(String(b.pin || ''))) return send(res, 400, { error: 'pin_format' });
        setPin(p.includes('kitchen') ? 'kitchen' : 'counter', b.pin);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/counter/menu') {
        const m = db.menu;
        if (b.action === 'upsert_item') {
          const it = b.item || {};
          const clean = {
            id: it.id || 'm' + Date.now().toString(36),
            category: String(it.category || m.categories[0].id),
            zh: String(it.zh || ''), en: String(it.en || ''), th: String(it.th || ''),
            price: it.marketPrice ? null : (Number(it.price) || 0),
            marketPrice: !!it.marketPrice, recommended: !!it.recommended,
            spicy: !!it.spicy, available: it.available !== false, note: String(it.note || ''),
          };
          const i = m.items.findIndex((x) => x.id === clean.id);
          if (i >= 0) m.items[i] = clean; else m.items.push(clean);
        } else if (b.action === 'delete_item') {
          m.items = m.items.filter((x) => x.id !== b.id);
        } else if (b.action === 'upsert_category') {
          const c = b.category || {};
          const clean = { id: c.id || 'c' + Date.now().toString(36), zh: String(c.zh || ''), en: String(c.en || ''), th: String(c.th || '') };
          const i = m.categories.findIndex((x) => x.id === clean.id);
          if (i >= 0) m.categories[i] = clean; else m.categories.push(clean);
        } else if (b.action === 'delete_category') {
          if (m.items.some((x) => x.category === b.id)) return send(res, 400, { error: 'category_not_empty' });
          m.categories = m.categories.filter((x) => x.id !== b.id);
        } else if (b.action === 'move_item') {
          const i = m.items.findIndex((x) => x.id === b.id);
          const j = i + (b.dir === 'up' ? -1 : 1);
          if (i >= 0 && j >= 0 && j < m.items.length) [m.items[i], m.items[j]] = [m.items[j], m.items[i]];
        } else return send(res, 400, { error: 'bad_action' });
        save();
        return send(res, 200, { menu: m });
      }
    }

    send(res, 404, { error: 'not_found' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'server_error' });
  }
});

server.listen(PORT, () => console.log(`皓客食桌點餐系統 listening on :${PORT}`));
