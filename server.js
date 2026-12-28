// Zelvira Store - standalone server version (no build step, minimal deps)
// DB: Postgres via DATABASE_URL (pg), else local SQLite file (node:sqlite).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 10000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const SESSION_SECRET_OK = SESSION_SECRET.length >= 32;
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- storage layer (key/value collections, JSON documents) ----------
let store = { products: [], orders: [], customers: [], tickets: [], settings: null, seq: 1000 };
let persist = async () => {};
let dbMode = 'memory';
let pgPool = null;

async function initDb() {
  if (process.env.STORE_MODE === 'memory') { dbMode = 'memory'; return; }
  if (process.env.DATABASE_URL) {
    try {
      const { Pool } = require('pg');
      const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: true } });
      pgPool = pool;
      await pool.query('CREATE TABLE IF NOT EXISTS zelvira_kv (id INT PRIMARY KEY, data JSONB NOT NULL)');
      const r = await pool.query('SELECT data FROM zelvira_kv WHERE id=1');
      if (r.rows[0]) store = Object.assign(store, r.rows[0].data);
      persist = async () => {
        await pool.query('INSERT INTO zelvira_kv (id,data) VALUES (1,$1) ON CONFLICT (id) DO UPDATE SET data=$1', [JSON.stringify(store)]);
      };
      dbMode = 'postgres';
      console.log('Database: Postgres');
      return;
    } catch (e) { console.error('Postgres failed, falling back to SQLite:', e.message); }
  }
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(__dirname, 'zelvira.db'));
    db.exec('CREATE TABLE IF NOT EXISTS kv (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
    const row = db.prepare('SELECT data FROM kv WHERE id=1').get();
    if (row) store = Object.assign(store, JSON.parse(row.data));
    const stmt = db.prepare('INSERT INTO kv (id,data) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET data=?');
    persist = async () => { const s = JSON.stringify(store); stmt.run(s, s); };
    dbMode = 'sqlite';
    console.log('Database: local SQLite file (set DATABASE_URL for permanent hosting)');
  } catch (e) {
    console.error('SQLite unavailable, using memory only:', e.message);
  }
}

async function refreshStore() {
  if (!pgPool) return;
  const r = await pgPool.query('SELECT data FROM zelvira_kv WHERE id=1');
  if (r.rows[0]) store = Object.assign({ products: [], orders: [], customers: [], tickets: [], settings: null, seq: 1000 }, r.rows[0].data);
  seed();
}

const SIZES_BRA = ['32B','32C','34B','34C','34D','36B','36C','36D','38B','38C','38D','40C','40D'];
const SIZES_STD = ['S','M','L','XL','XXL'];
const SEED = [
  ['Everyday Padded Bra — Pack of 2 (White & Beige)','Bras',799,1599,'bra','Soft padded cups with a smooth finish that sits invisibly under everyday outfits. Adjustable straps and a secure hook-and-eye closure. Pack of two essential colours.','#f3e9e2'],
  ['Lace Padded Bra — Beige','Bras',699,1399,'bra','Delicate floral lace over lightly padded cups for gentle shaping and all-day comfort.','#e8d5c4'],
  ['Lace Underwire Bra — Blue','Bras',749,1499,'bra','Supportive underwire with elegant floral lace cups. Structured fit that lifts and shapes.','#c9d4e8'],
  ['Seamless Sports Bra — Black','Bras',599,1199,'bra','Wire-free seamless support for workouts, yoga and everyday active comfort.','#d9d3d6'],
  ['Lace Hipster Panty — Beige','Panties',349,699,'std','Soft lace hipster with a comfortable mid-rise fit and cotton-lined gusset.','#ecdcc9'],
  ['Cotton Briefs — Pack of 6','Panties',699,1399,'std','Breathable cotton-rich briefs for everyday comfort, value pack of six assorted colours.','#f0e2ea'],
  ['Cotton Hipster Panties — Pack of 5','Panties',599,1199,'std','Mid-rise cotton hipsters with a smooth, no-dig waistband. Pack of five soft pastel shades.','#e6ecdf'],
  ['Lace Lingerie Set — Beige','Lingerie Sets',1199,2399,'bra','A coordinated lace bra and matching panty set in soft beige with delicate lace detailing.','#ead9c8'],
  ['Satin Night Suit — Mauve','Nightwear',1299,2599,'std','Two-piece satin night suit with a collared button-down top and relaxed full-length bottoms.','#e3d3e0'],
  ['Satin Robe — Blush Pink','Nightwear',999,1999,'std','A flowing satin robe with a tie waist and relaxed sleeves, for slow mornings and evenings.','#f6dde0'],
];
function defaultSettings() {
  return {
    storeName: 'Zelvira Store',
    announcement: 'GRAND SALE LIVE — up to 50% OFF + extra 10% with code SHANU10',
    promoCode: 'SHANU10', promoPercent: 10, deliveryCharge: 79, freeAbove: 999,
    codEnabled: true, razorpayEnabled: true, razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
    facebookUrl: '', whatsappNumber: '', supportEmail: '',
    instagramUrl: 'https://www.instagram.com/zelvira_store',
    shiprocketEmail: process.env.SHIPROCKET_EMAIL || '', pickupLocation: process.env.SHIPROCKET_PICKUP_LOCATION || 'Primary',
    pickupName: 'Zelvira Store', pickupAddress: '', pickupPhone: '', pickupCity: 'Moradabad', pickupState: 'Uttar Pradesh', pickupPincode: '244001',
  };
}
function seed() {
  if (!store.settings) store.settings = defaultSettings();
  // Hide leftover payment-test products from customers after deployment.
  for (const prod of store.products || []) {
    if (Number(prod.price) === 1 && /test/i.test(String(prod.name || ''))) prod.visible = false;
  }
  if (!store.products.length) {
    store.products = SEED.map((p, i) => ({
      id: i + 1, name: p[0], category: p[1], price: p[2], mrp: p[3],
      sizes: p[4] === 'bra' ? SIZES_BRA : SIZES_STD, description: p[5], color: p[6],
      imageUrl: '', stock: 50, visible: true, weightGrams: 200,
    }));
  }
}

// ---------- helpers ----------
const json = (res, code, obj) => { if (res._capture) { res._capture = { statusCode: code, body: JSON.stringify(obj) }; return; } res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise(resolve => {
  let b = ''; let done = false;
  const finish = value => { if (!done) { done = true; resolve(value); } };
  req.on('data', c => { b += c; if (b.length > 100000) { req.destroy(); finish({}); } });
  req.on('end', () => { try { finish(b ? JSON.parse(b) : {}); } catch { finish({}); } });
  req.on('error', () => finish({}));
});
const safeEqual = (a, b) => {
  const aa = Buffer.from(String(a || '')); const bb = Buffer.from(String(b || ''));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
};
const cleanText = (value, max = 200) => String(value ?? '').trim().slice(0, max);
const digitsOnly = value => String(value ?? '').replace(/\D/g, '');
const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || ''));
const validHttpUrl = value => {
  if (!value) return true;
  try { const u = new URL(String(value)); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; }
};
const rateBuckets = new Map();
function clientIp(req) {
  const h = req.headers || {};
  return String(h['x-nf-client-connection-ip'] || h['x-forwarded-for'] || h['client-ip'] || 'unknown').split(',')[0].trim();
}
function rateLimit(req, bucket, limit, windowMs) {
  const key = bucket + ':' + clientIp(req);
  const now = Date.now();
  const arr = (rateBuckets.get(key) || []).filter(t => now - t < windowMs);
  if (arr.length >= limit) { rateBuckets.set(key, arr); return false; }
  arr.push(now); rateBuckets.set(key, arr); return true;
}
const orderSummary = o => ({ code: o.code, total: o.total, paymentMethod: o.paymentMethod, paymentStatus: o.paymentStatus, status: o.status });
const sign = payload => {
  if (!SESSION_SECRET_OK) throw new Error('SESSION_SECRET is not configured securely.');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
};
const verify = token => {
  if (!SESSION_SECRET_OK || !token || !token.includes('.')) return null;
  const parts = String(token).split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expect = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  if (!safeEqual(sig, expect)) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.exp > Date.now() ? p : null; } catch { return null; }
};
const hashPw = pw => { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); };
const checkPw = (pw, stored) => { const [salt, h] = String(stored).split(':'); return !!h && safeEqual(crypto.scryptSync(String(pw || ''), salt, 32).toString('hex'), h); };
const auth = req => verify((req.headers.authorization || '').replace('Bearer ', ''));
const isAdmin = req => { const a = auth(req); return a && a.role === 'admin'; };
const configuredFlags = () => ({
  razorpayConfigured: !!((store.settings.razorpayKeyId || process.env.RAZORPAY_KEY_ID) && process.env.RAZORPAY_KEY_SECRET),
  shiprocketConfigured: !!((store.settings.shiprocketEmail || process.env.SHIPROCKET_EMAIL) && process.env.SHIPROCKET_PASSWORD),
});
const publicSettings = () => {
  const s = store.settings;
  return {
    storeName: s.storeName, announcement: s.announcement,
    promoCode: s.promoCode, promoPercent: s.promoPercent,
    deliveryCharge: s.deliveryCharge, freeAbove: s.freeAbove,
    codEnabled: s.codEnabled, razorpayEnabled: s.razorpayEnabled,
    razorpayKeyId: s.razorpayKeyId || process.env.RAZORPAY_KEY_ID || '',
    facebookUrl: s.facebookUrl, whatsappNumber: s.whatsappNumber,
    supportEmail: s.supportEmail, instagramUrl: s.instagramUrl,
    ...configuredFlags(),
  };
};
const adminSettings = () => ({ ...store.settings, ...configuredFlags() });

// ---------- Razorpay ----------
async function razorpayCreateOrder(amountPaise, receipt) {
  const keyId = store.settings.razorpayKeyId || process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !secret) return null;
  const r = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(keyId + ':' + secret).toString('base64') },
    body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt }),
  });
  if (!r.ok) throw new Error('Online payment could not be started. Please try again or choose Cash on Delivery.');
  return r.json();
}
function razorpayVerify(orderId, paymentId, signature) {
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret) return false;
  const expect = crypto.createHmac('sha256', secret).update(orderId + '|' + paymentId).digest('hex');
  return safeEqual(expect, signature);
}
async function razorpayFetchPayment(paymentId) {
  const keyId = store.settings.razorpayKeyId || process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !secret) return null;
  const r = await fetch('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId), {
    headers: { Authorization: 'Basic ' + Buffer.from(keyId + ':' + secret).toString('base64') },
  });
  if (!r.ok) return null;
  return r.json();
}

// ---------- Shiprocket ----------
let srToken = null, srTokenAt = 0;
async function shiprocketToken() {
  const email = store.settings.shiprocketEmail || process.env.SHIPROCKET_EMAIL;
  const password = process.env.SHIPROCKET_PASSWORD;
  if (!email || !password) return null;
  if (srToken && Date.now() - srTokenAt < 9 * 24 * 3600 * 1000) return srToken; // token valid ~10 days
  const r = await fetch('https://apiv2.shiprocket.in/v1/external/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error('Shiprocket login failed');
  const d = await r.json();
  srToken = d.token; srTokenAt = Date.now();
  return srToken;
}
async function shiprocketForward(order) {
  const token = await shiprocketToken();
  if (!token) return { configured: false };
  const s = store.settings;
  const [first, ...rest] = order.customer.name.split(' ');
  const payload = {
    order_id: order.code, order_date: new Date(order.createdAt).toISOString().slice(0, 19).replace('T', ' '),
    pickup_location: s.pickupLocation || 'Primary',
    billing_customer_name: first || order.customer.name, billing_last_name: rest.join(' ') || '.',
    billing_address: order.customer.address, billing_city: order.customer.city,
    billing_pincode: order.customer.pincode, billing_state: order.customer.state,
    billing_country: 'India', billing_email: order.customer.email || 'customer@zelvira.store',
    billing_phone: order.customer.phone, shipping_is_billing: true,
    order_items: order.items.map(i => ({ name: i.name + ' (' + i.size + ')', sku: 'ZV' + i.productId, units: i.qty, selling_price: i.price })),
    payment_method: order.paymentMethod === 'cod' ? 'COD' : 'Prepaid',
    sub_total: order.subtotal - order.discount, shipping_charges: order.delivery || 0, total_discount: order.discount || 0,
    length: 25, breadth: 20, height: 5, weight: 0.3,
  };
  const r = await fetch('https://apiv2.shiprocket.in/v1/external/orders/create/adhoc', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(payload),
  });
  const d = await r.json();
  if (!r.ok || !d.shipment_id) throw new Error('Shiprocket order could not be created. Check Shiprocket setup and try again.');
  // Assign cheapest courier (no courier_id = Shiprocket picks recommended/cheapest available)
  const awbRes = await fetch('https://apiv2.shiprocket.in/v1/external/courier/assign/awb', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ shipment_id: d.shipment_id }),
  });
  const awb = await awbRes.json().catch(() => ({}));
  let labelUrl = '';
  try {
    const lr = await fetch('https://apiv2.shiprocket.in/v1/external/courier/generate/label', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ shipment_id: [d.shipment_id] }),
    });
    const ld = await lr.json();
    labelUrl = ld.label_url || '';
  } catch {}
  return {
    configured: true, shiprocketOrderId: d.order_id, shipmentId: d.shipment_id,
    awb: (awb.response && awb.response.data && awb.response.data.awb_code) || '',
    courier: (awb.response && awb.response.data && awb.response.data.courier_name) || '',
    labelUrl,
  };
}

// Stock decreases only on a confirmed order: COD order placed, or prepaid payment verified.
function deductStock(order){
  if(order.stockDeducted) return;
  for(const l of order.items){ const prod=store.products.find(x=>x.id===l.productId); if(prod) prod.stock=Math.max(0,(prod.stock||0)-l.qty); }
  order.stockDeducted=true;
}
function restoreStock(order){
  if(!order.stockDeducted) return;
  for(const l of order.items){ const prod=store.products.find(x=>x.id===l.productId); if(prod) prod.stock=(prod.stock||0)+l.qty; }
  order.stockDeducted=false;
}

// ---------- API ----------
async function api(req, res, url) {
  await refreshStore();
  const p = url.pathname;
  const body = req._body !== undefined ? req._body : (req.method === 'POST' ? await readBody(req) : {});

  if (p === '/api/store' && req.method === 'GET')
    return json(res, 200, { products: store.products.filter(x => x.visible), settings: publicSettings(), dbMode });

  if (p === '/api/register' && req.method === 'POST') {
    if (!rateLimit(req, 'register', 5, 60 * 60 * 1000)) return json(res, 429, { error: 'Too many attempts. Please try again later.' });
    if (!SESSION_SECRET_OK) return json(res, 500, { error: 'Account service is not configured securely.' });
    const name = cleanText(body.name, 80); const email = cleanText(body.email, 160).toLowerCase();
    const phone = cleanText(body.phone, 20); const password = String(body.password || '');
    if (!name || !validEmail(email) || password.length < 8 || password.length > 128) return json(res, 400, { error: 'Enter your name, a valid email and a password of at least 8 characters.' });
    if (store.customers.find(c => c.email === email.toLowerCase())) return json(res, 400, { error: 'Account already exists. Please sign in.' });
    const c = { id: ++store.seq, name, email: email.toLowerCase(), phone: phone || '', passwordHash: hashPw(password), createdAt: Date.now() };
    store.customers.push(c); await persist();
    return json(res, 200, { token: sign({ role: 'customer', id: c.id, exp: Date.now() + 7 * 864e5 }), name: c.name, email: c.email });
  }
  if (p === '/api/login' && req.method === 'POST') {
    if (!rateLimit(req, 'customer-login', 10, 15 * 60 * 1000)) return json(res, 429, { error: 'Too many attempts. Please try again later.' });
    if (!SESSION_SECRET_OK) return json(res, 500, { error: 'Account service is not configured securely.' });
    const c = store.customers.find(x => x.email === String(body.email || '').toLowerCase());
    if (!c || !checkPw(body.password || '', c.passwordHash)) return json(res, 401, { error: 'Invalid email or password.' });
    return json(res, 200, { token: sign({ role: 'customer', id: c.id, exp: Date.now() + 7 * 864e5 }), name: c.name, email: c.email });
  }
  if (p === '/api/my-orders' && req.method === 'GET') {
    const a = auth(req);
    if (!a || a.role !== 'customer') return json(res, 401, { error: 'Please sign in.' });
    const c = store.customers.find(x => x.id === a.id);
    return json(res, 200, { orders: store.orders.filter(o => c && o.customer.email === c.email) });
  }
  if (p === '/api/track' && req.method === 'GET') {
    if (!rateLimit(req, 'track', 60, 60 * 60 * 1000)) return json(res, 429, { error: 'Too many attempts. Please try again later.' });
    const code = cleanText(url.searchParams.get('code'), 40);
    const phone = digitsOnly(url.searchParams.get('phone')).slice(-10);
    const o = store.orders.find(x => x.code === code);
    if (!o || !phone || digitsOnly(o.customer && o.customer.phone).slice(-10) !== phone) return json(res, 404, { error: 'Order not found. Check the order code and phone number.' });
    return json(res, 200, { code: o.code, status: o.status, awb: o.awb || '', courier: o.courier || '', total: o.total, createdAt: o.createdAt });
  }

  if (p === '/api/checkout' && req.method === 'POST') {
    if (!rateLimit(req, 'checkout', 20, 60 * 60 * 1000)) return json(res, 429, { error: 'Too many checkout attempts. Please try again later.' });
    const { items, paymentMethod, promoCode } = body;
    const rawCustomer = body.customer || {};
    const customer = {
      name: cleanText(rawCustomer.name, 80), phone: cleanText(rawCustomer.phone, 20),
      email: cleanText(rawCustomer.email, 160).toLowerCase(), address: cleanText(rawCustomer.address, 300),
      city: cleanText(rawCustomer.city, 80), state: cleanText(rawCustomer.state, 80),
      pincode: digitsOnly(rawCustomer.pincode),
    };
    if (!Array.isArray(items) || !items.length || items.length > 50) return json(res, 400, { error: 'Cart is empty or too large.' });
    if (!customer.name || digitsOnly(customer.phone).length < 10 || digitsOnly(customer.phone).length > 15 ||
        (customer.email && !validEmail(customer.email)) || !customer.address || !customer.city || !customer.state || customer.pincode.length !== 6)
      return json(res, 400, { error: 'Please fill a valid name, phone, address, city, state and 6-digit pincode.' });
    const s = store.settings;
    const aggregated = new Map();
    for (const it of items) {
      const productId = Number(it && it.productId);
      const qty = Number(it && it.qty);
      if (!Number.isInteger(productId) || !Number.isInteger(qty) || qty < 1 || qty > 10)
        return json(res, 400, { error: 'Cart quantity is invalid.' });
      const prod = store.products.find(x => x.id === productId && x.visible);
      if (!prod) return json(res, 400, { error: 'A product in your cart is unavailable.' });
      const size = cleanText(it.size || prod.sizes[0], 20);
      if (!prod.sizes.includes(size)) return json(res, 400, { error: 'Selected size is unavailable.' });
      const key = productId + '|' + size;
      const existing = aggregated.get(key);
      if (existing) existing.qty += qty;
      else aggregated.set(key, { productId: prod.id, name: prod.name, size, qty, price: prod.price });
    }
    const lines = [...aggregated.values()];
    const qtyByProduct = new Map();
    for (const line of lines) qtyByProduct.set(line.productId, (qtyByProduct.get(line.productId) || 0) + line.qty);
    for (const [productId, qty] of qtyByProduct) {
      const prod = store.products.find(x => x.id === productId);
      if ((prod.stock || 0) < qty) return json(res, 400, { error: prod.name + ' is out of stock.' });
    }
    const subtotal = lines.reduce((a, l) => a + l.price * l.qty, 0);
    const promoPercent = Math.min(90, Math.max(0, Number(s.promoPercent) || 0));
    const discount = promoCode && String(promoCode).toUpperCase() === String(s.promoCode || '').toUpperCase() ? Math.round(subtotal * promoPercent / 100) : 0;
    const freeAbove = Math.max(0, Number(s.freeAbove) || 0);
    const deliveryCharge = Math.max(0, Number(s.deliveryCharge) || 0);
    const delivery = (subtotal - discount >= freeAbove || lines.every(l => l.price === 1)) ? 0 : deliveryCharge;
    const total = subtotal - discount + delivery;
    const order = {
      id: ++store.seq, code: 'ZV' + crypto.randomBytes(6).toString('hex').toUpperCase(),
      items: lines, customer, subtotal, discount, delivery, total,
      paymentMethod: paymentMethod === 'razorpay' ? 'razorpay' : 'cod',
      paymentStatus: paymentMethod === 'razorpay' ? 'pending' : 'cod_pending',
      status: 'new', createdAt: Date.now(), awb: '', courier: '', labelUrl: '',
    };
    if (order.paymentMethod === 'razorpay') {
      try {
        const rz = await razorpayCreateOrder(total * 100, order.code);
        if (!rz) return json(res, 400, { error: 'Online payment is not active yet. Please choose Cash on Delivery.' });
        order.razorpayOrderId = rz.id;
        store.orders.push(order); await persist();
        return json(res, 200, { order: orderSummary(order), razorpay: { keyId: s.razorpayKeyId || process.env.RAZORPAY_KEY_ID, orderId: rz.id, amount: total * 100 } });
      } catch (e) { return json(res, 502, { error: e.message }); }
    }
    deductStock(order);
    store.orders.push(order); await persist();
    return json(res, 200, { order: orderSummary(order) });
  }
  if (p === '/api/razorpay/verify' && req.method === 'POST') {
    if (!rateLimit(req, 'razorpay-verify', 30, 60 * 60 * 1000)) return json(res, 429, { error: 'Too many attempts. Please try again later.' });
    const orderCode = cleanText(body.orderCode, 40);
    const razorpay_order_id = cleanText(body.razorpay_order_id, 80);
    const razorpay_payment_id = cleanText(body.razorpay_payment_id, 80);
    const razorpay_signature = cleanText(body.razorpay_signature, 200);
    const o = store.orders.find(x => x.code === orderCode);
    if (!o) return json(res, 404, { error: 'Order not found.' });
    if (o.paymentStatus === 'paid' && o.razorpayPaymentId === razorpay_payment_id)
      return json(res, 200, { ok: true, order: orderSummary(o) });
    if (o.paymentMethod !== 'razorpay' || !o.razorpayOrderId || o.razorpayOrderId !== razorpay_order_id)
      return json(res, 400, { error: 'Payment does not belong to this order.' });
    if (store.orders.some(x => x.code !== o.code && x.razorpayPaymentId === razorpay_payment_id))
      return json(res, 400, { error: 'Payment has already been used for another order.' });
    if (!razorpayVerify(razorpay_order_id, razorpay_payment_id, razorpay_signature))
      return json(res, 400, { error: 'Payment verification failed.' });
    const payment = await razorpayFetchPayment(razorpay_payment_id);
    if (!payment || payment.order_id !== razorpay_order_id || payment.currency !== 'INR' ||
        Number(payment.amount) !== o.total * 100 || !['captured', 'authorized'].includes(payment.status))
      return json(res, 400, { error: 'Payment amount or status could not be verified.' });
    o.paymentStatus = 'paid'; o.razorpayPaymentId = razorpay_payment_id;
    deductStock(o);
    await persist();
    return json(res, 200, { ok: true, order: orderSummary(o) });
  }

  if (p === '/api/tickets' && req.method === 'POST') {
    if (!rateLimit(req, 'tickets', 5, 60 * 60 * 1000)) return json(res, 429, { error: 'Too many tickets. Please try again later.' });
    const name = cleanText(body.name, 80), email = cleanText(body.email, 160).toLowerCase(),
      phone = cleanText(body.phone, 20), orderCode = cleanText(body.orderCode, 40),
      type = cleanText(body.type, 40), message = cleanText(body.message, 2000);
    if (!name || !message || (email && !validEmail(email))) return json(res, 400, { error: 'Name, a valid email and message are required.' });
    const t = { id: ++store.seq, name, email: email || '', phone: phone || '', orderCode: orderCode || '', type: type || 'Exchange / Return', message, status: 'open', createdAt: Date.now() };
    store.tickets.push(t); await persist();
    return json(res, 200, { ok: true, ticket: t });
  }

  // ----- admin -----
  if (p === '/api/admin/login' && req.method === 'POST') {
    if (!rateLimit(req, 'admin-login', 5, 15 * 60 * 1000)) return json(res, 429, { error: 'Too many attempts. Please try again later.' });
    if (!ADMIN_PASSWORD || !SESSION_SECRET_OK) return json(res, 500, { error: 'Admin login is not configured securely on the server.' });
    if (!safeEqual(body.password, ADMIN_PASSWORD)) return json(res, 401, { error: 'Wrong password.' });
    const hours = body.remember === false ? 12 : 7 * 24;
    return json(res, 200, { token: sign({ role: 'admin', exp: Date.now() + hours * 3600 * 1000 }) });
  }
  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return json(res, 401, { error: 'Admin login required.' });
    if (p === '/api/admin/data' && req.method === 'GET')
      return json(res, 200, { products: store.products, orders: [...store.orders].reverse(), tickets: [...store.tickets].reverse(), customers: store.customers.map(c => ({ id: c.id, name: c.name, email: c.email, phone: c.phone })), settings: adminSettings(), dbMode });
    if (p === '/api/admin/settings' && req.method === 'POST') {
      const allowed = ['storeName','announcement','promoCode','promoPercent','deliveryCharge','freeAbove','codEnabled','razorpayEnabled','razorpayKeyId','facebookUrl','whatsappNumber','supportEmail','instagramUrl','shiprocketEmail','pickupLocation','pickupName','pickupAddress','pickupPhone','pickupCity','pickupState','pickupPincode'];
      for (const k of allowed) {
        if (!(k in body)) continue;
        let value = body[k];
        if (['promoPercent','deliveryCharge','freeAbove'].includes(k)) {
          value = Number(value);
          if (!Number.isFinite(value) || value < 0 || (k === 'promoPercent' && value > 90)) return json(res, 400, { error: 'Invalid numeric setting.' });
        } else if (['codEnabled','razorpayEnabled'].includes(k)) value = value === true;
        else {
          value = cleanText(value, k === 'pickupAddress' ? 300 : 200);
          if (['facebookUrl','instagramUrl'].includes(k) && !validHttpUrl(value)) return json(res, 400, { error: 'Invalid URL setting.' });
          if (['supportEmail','shiprocketEmail'].includes(k) && value && !validEmail(value)) return json(res, 400, { error: 'Invalid email setting.' });
        }
        store.settings[k] = value;
      }
      await persist();
      return json(res, 200, { ok: true, settings: adminSettings() });
    }
    if (p === '/api/admin/products' && req.method === 'POST') {
      const id = body.id ? Number(body.id) : null;
      const name = cleanText(body.name, 160), category = cleanText(body.category, 60),
        description = cleanText(body.description, 2000), imageUrl = cleanText(body.imageUrl, 500),
        sizeType = body.sizeType, visible = body.visible;
      const price = Number(body.price), mrp = Number(body.mrp || body.price), stock = body.stock === undefined ? undefined : Number(body.stock);
      if (!name || !Number.isFinite(price) || price <= 0 || !Number.isFinite(mrp) || mrp < price ||
          (stock !== undefined && (!Number.isInteger(stock) || stock < 0)) || !validHttpUrl(imageUrl))
        return json(res, 400, { error: 'Enter a valid product name, price, MRP, stock and image URL.' });
      if (id) {
        const prod = store.products.find(x => x.id === id);
        if (!prod) return json(res, 404, { error: 'Product not found.' });
        Object.assign(prod, { name, category: category || prod.category, price, mrp, description, imageUrl, stock: stock ?? prod.stock, visible: visible !== false });
      } else {
        store.products.push({ id: ++store.seq, name, category: category || 'Bras', price, mrp, description, imageUrl, color: '#f3e2e6', stock: stock ?? 50, visible: visible !== false, weightGrams: 200, sizes: sizeType === 'std' ? SIZES_STD : SIZES_BRA });
      }
      await persist();
      return json(res, 200, { ok: true, products: store.products });
    }
    if (p === '/api/admin/order-status' && req.method === 'POST') {
      const o = store.orders.find(x => x.code === body.code);
      if (!o) return json(res, 404, { error: 'Order not found.' });
      if (!['new','accepted','shipped','delivered','cancelled'].includes(body.status)) return json(res, 400, { error: 'Invalid order status.' });
      if (body.status === 'cancelled') restoreStock(o);
      o.status = body.status;
      await persist();
      return json(res, 200, { ok: true, order: o });
    }
    if (p === '/api/admin/download-label' && req.method === 'POST') {
      const o = store.orders.find(x => x.code === body.code);
      if (!o) return json(res, 404, { error: 'Order not found.' });
      if (o.status === 'new') o.status = 'accepted';
      if (o.shipmentId && !o.awb) {
        try {
          const token = await shiprocketToken();
          const awbRes = await fetch('https://apiv2.shiprocket.in/v1/external/courier/assign/awb', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ shipment_id: o.shipmentId }),
          });
          const awb = await awbRes.json().catch(() => ({}));
          o.awb = (awb.response && awb.response.data && awb.response.data.awb_code) || '';
          o.courier = (awb.response && awb.response.data && awb.response.data.courier_name) || o.courier;
          if (o.awb) {
            const lr = await fetch('https://apiv2.shiprocket.in/v1/external/courier/generate/label', {
              method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
              body: JSON.stringify({ shipment_id: [o.shipmentId] }),
            });
            const ld = await lr.json().catch(() => ({}));
            o.labelUrl = ld.label_url || o.labelUrl; o.labelNote = '';
          } else o.labelNote = 'Order is in Shiprocket. AWB pending — check Shiprocket wallet balance, then click Download Label again.';
        } catch (e) { o.labelNote = e.message; }
      }
      if (!o.shipmentId) {
        try {
          const r = await shiprocketForward(o);
          if (r.configured) {
            o.shiprocketOrderId = r.shiprocketOrderId; o.shipmentId = r.shipmentId;
            o.awb = r.awb; o.courier = r.courier; o.labelUrl = r.labelUrl; o.status = 'shipped'; o.labelNote = r.awb ? '' : 'Order sent to Shiprocket. AWB/label pending — check Shiprocket wallet balance, then click Download Label again.';
          } else {
            o.labelNote = 'Shiprocket is not configured yet. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD in Render Environment, then click Download Label again.';
          }
        } catch (e) { o.labelNote = e.message; }
      }
      await persist();
      return json(res, 200, { ok: true, order: o });
    }
    if (p === '/api/admin/ticket-status' && req.method === 'POST') {
      const t = store.tickets.find(x => x.id === body.id);
      if (t && ['open','closed'].includes(body.status)) t.status = body.status;
      await persist();
      return json(res, 200, { ok: true });
    }
  }
  return json(res, 404, { error: 'Not found.' });
}

// ---------- server ----------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };
async function main() {
  await initDb();
  seed();
  await persist();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      let file = url.pathname === '/' || url.pathname === '/admin' ? 'index.html' : url.pathname.slice(1);
      const fp = path.join(PUBLIC_DIR, file);
      if (!(fp === PUBLIC_DIR || fp.startsWith(PUBLIC_DIR + path.sep)) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')));
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
      res.end(fs.readFileSync(fp));
    } catch (e) {
      console.error(e);
      json(res, 500, { error: 'Server error.' });
    }
  });
  server.listen(PORT, () => console.log('Zelvira Store running on port ' + PORT + ' (db: ' + dbMode + ')'));
}
if (require.main === module) main();
module.exports = { api, initDb, seed, persist: () => persist(), getStore: () => store, _test: { publicSettings, adminSettings, razorpayVerify, sign, verify, rateBuckets } };
