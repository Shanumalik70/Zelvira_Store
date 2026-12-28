process.env.STORE_MODE = 'memory';
process.env.SESSION_SECRET = 'test-session-secret-with-more-than-32-characters';
process.env.ADMIN_PASSWORD = 'test-admin-password';
process.env.RAZORPAY_KEY_ID = 'rzp_test_12345678';
process.env.RAZORPAY_KEY_SECRET = 'test-razorpay-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { api, initDb, seed, getStore, _test } = require('../server.js');

async function call(method, path, body = {}, headers = {}) {
  const req = { method, headers: { 'x-forwarded-for': '127.0.0.1', ...headers }, _body: body };
  const res = { _capture: true };
  await api(req, res, new URL('https://example.test' + path));
  return { status: res._capture.statusCode, body: JSON.parse(res._capture.body) };
}

test.before(async () => { await initDb(); seed(); });
test.beforeEach(() => _test.rateBuckets.clear());

test('public settings do not expose operational details', async () => {
  const store = getStore();
  store.settings.shiprocketEmail = 'ops@example.com';
  store.settings.pickupAddress = 'Private pickup address';
  store.settings.pickupPhone = '9999999999';
  const r = await call('GET', '/api/store');
  assert.equal(r.status, 200);
  assert.equal('shiprocketEmail' in r.body.settings, false);
  assert.equal('pickupAddress' in r.body.settings, false);
  assert.equal('pickupPhone' in r.body.settings, false);
});

test('admin data requires authentication', async () => {
  const r = await call('GET', '/api/admin/data');
  assert.equal(r.status, 401);
});

test('checkout aggregates duplicate lines before stock check', async () => {
  const store = getStore();
  const product = store.products[0];
  product.stock = 1;
  const customer = { name: 'Test User', phone: '9876543210', email: '', address: 'Test address', city: 'Moradabad', state: 'Uttar Pradesh', pincode: '244001' };
  const r = await call('POST', '/api/checkout', {
    paymentMethod: 'cod', customer,
    items: [
      { productId: product.id, size: product.sizes[0], qty: 1 },
      { productId: product.id, size: product.sizes[0], qty: 1 },
    ],
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /out of stock/i);
  product.stock = 50;
});

test('COD checkout returns summary only and tracking requires phone', async () => {
  const store = getStore();
  const product = store.products[0];
  const customer = { name: 'Test User', phone: '9876543210', email: '', address: 'Test address', city: 'Moradabad', state: 'Uttar Pradesh', pincode: '244001' };
  const r = await call('POST', '/api/checkout', {
    paymentMethod: 'cod', customer,
    items: [{ productId: product.id, size: product.sizes[0], qty: 1 }],
  });
  assert.equal(r.status, 200);
  assert.equal('customer' in r.body.order, false);
  assert.match(r.body.order.code, /^ZV[0-9A-F]{12}$/);
  const noPhone = await call('GET', '/api/track?code=' + r.body.order.code);
  assert.equal(noPhone.status, 404);
  const withPhone = await call('GET', '/api/track?code=' + r.body.order.code + '&phone=9876543210');
  assert.equal(withPhone.status, 200);
});

test('Razorpay verification is bound to order and cannot replay payment', async () => {
  const store = getStore();
  const base = {
    items: [], customer: { name: 'Test', phone: '9876543210', address: 'A', city: 'C', state: 'S', pincode: '244001' },
    subtotal: 100, discount: 0, delivery: 0, paymentMethod: 'razorpay', paymentStatus: 'pending',
    status: 'new', createdAt: Date.now(), awb: '', courier: '', labelUrl: '', stockDeducted: true,
  };
  store.orders.push(
    { ...base, id: 9001, code: 'ZVTESTA', total: 100, razorpayOrderId: 'order_A' },
    { ...base, id: 9002, code: 'ZVTESTB', total: 1000, razorpayOrderId: 'order_B' },
    { ...base, id: 9003, code: 'ZVTESTC', total: 100, razorpayOrderId: 'order_C' },
  );
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ id: 'pay_1', order_id: 'order_A', amount: 10000, currency: 'INR', status: 'captured' }),
  });
  const sign = (orderId, paymentId) => crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(orderId + '|' + paymentId).digest('hex');
  try {
    const wrongOrder = await call('POST', '/api/razorpay/verify', {
      orderCode: 'ZVTESTB', razorpay_order_id: 'order_A', razorpay_payment_id: 'pay_1',
      razorpay_signature: sign('order_A', 'pay_1'),
    });
    assert.equal(wrongOrder.status, 400);

    const correct = await call('POST', '/api/razorpay/verify', {
      orderCode: 'ZVTESTA', razorpay_order_id: 'order_A', razorpay_payment_id: 'pay_1',
      razorpay_signature: sign('order_A', 'pay_1'),
    });
    assert.equal(correct.status, 200);
    assert.equal(correct.body.order.paymentStatus, 'paid');

    const replay = await call('POST', '/api/razorpay/verify', {
      orderCode: 'ZVTESTC', razorpay_order_id: 'order_C', razorpay_payment_id: 'pay_1',
      razorpay_signature: sign('order_C', 'pay_1'),
    });
    assert.equal(replay.status, 400);
  } finally {
    global.fetch = originalFetch;
  }
});

test('admin login is rate limited', async () => {
  let last;
  for (let i = 0; i < 6; i++) last = await call('POST', '/api/admin/login', { password: 'wrong' });
  assert.equal(last.status, 429);
});
