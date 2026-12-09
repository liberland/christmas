// Tests for the seating service (node --test worker/test). Runs the real API on an in-memory store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/api.js';
import { signStripePayload } from '../src/stripe.js';

const ORIGIN = 'https://christmas.ll.land';
const env = {
  ALLOWED_ORIGINS: ORIGIN,
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  ADMIN_TOKEN: 'admin-token-0123456789',
  VIP_PAYMENT_URL: 'https://buy.stripe.com/test_vip',
};
const H = 3600 * 1000;

function store() {
  const m = new Map();
  return { get: async (k) => structuredClone(m.get(k)), put: async (k, v) => void m.set(k, structuredClone(v)) };
}

function api(storage, e = env) {
  return async (method, path, { body, ip = '1.1.1.1', now = T0, headers = {} } = {}) => {
    const req = new Request(`https://seats.test${path}`, {
      method,
      headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip, 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const res = await handle(req, e, storage, now);
    return { status: res.status, headers: res.headers, data: res.status === 204 ? null : await res.json() };
  };
}

const T0 = Date.UTC(2026, 11, 9, 12);

async function webhook(call, session, { now = T0, secret = env.STRIPE_WEBHOOK_SECRET, type = 'checkout.session.completed' } = {}) {
  const payload = JSON.stringify({ type, data: { object: { id: 'cs_test_1', currency: 'usd', payment_status: 'paid', customer_details: { email: 'guest@example.com' }, ...session } } });
  const sig = await signStripePayload(payload, secret, Math.floor(now / 1000));
  return call('POST', '/stripe/webhook', { body: payload, now, headers: { 'Stripe-Signature': sig } });
}

test('public map: 48 seats, front row VIP, all free', async () => {
  const call = api(store());
  const r = await call('GET', '/seats');
  assert.equal(r.status, 200);
  assert.equal(r.data.seats.length, 48);
  assert.deepEqual(r.data.seats.filter((s) => s.vip).map((s) => s.id), ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8']);
  assert.deepEqual(r.data.counts, { total: 48, held: 0, sold: 0, free: 48 });
  assert.deepEqual(r.data.vip, { available: true, price: 200 });
  assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
});

test('hold → seat shows as held to everyone; pay link carries the hold id', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'C4', ticket: 'general' } });
  assert.equal(h.status, 201);
  assert.equal(h.data.status, 'held');
  assert.equal(h.data.expiresAt, T0 + 24 * H);
  assert.equal(h.data.payUrl, `https://buy.stripe.com/14A28q5fgdOb0B07d6a3u0a?client_reference_id=${h.data.holdId}`);
  const map = await call('GET', '/seats', { ip: '9.9.9.9' });
  assert.equal(map.data.seats.find((s) => s.id === 'C4').state, 'held');
  assert.equal(map.data.counts.held, 1);
  assert.equal(JSON.stringify(map.data).includes(h.data.holdId), false, 'public map does not leak hold ids');
  const again = await call('POST', '/holds', { body: { seat: 'C4', ticket: 'citizen' }, ip: '2.2.2.2' });
  assert.deepEqual([again.status, again.data.error], [409, 'seat_taken']);
});

test('give up frees the seat', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'B2', ticket: 'eresident' } });
  const d = await call('DELETE', `/holds/${h.data.holdId}`);
  assert.equal(d.data.status, 'released');
  assert.equal(d.data.payUrl, null);
  assert.equal((await call('GET', '/seats')).data.counts.held, 0);
});

test('hold lapses after 24 hours', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'D1', ticket: 'citizen' } });
  const before = await call('GET', `/holds/${h.data.holdId}`, { now: T0 + 24 * H - 1 });
  assert.equal(before.data.status, 'held');
  const after = await call('GET', `/holds/${h.data.holdId}`, { now: T0 + 24 * H });
  assert.equal(after.data.status, 'expired');
  const map = await call('GET', '/seats', { now: T0 + 24 * H });
  assert.equal(map.data.seats.find((s) => s.id === 'D1').state, 'free');
});

test('VIP rules: front row needs the VIP ticket, and only when a VIP link exists', async () => {
  const call = api(store());
  assert.equal((await call('POST', '/holds', { body: { seat: 'A1', ticket: 'general' } })).data.error, 'vip_seat');
  assert.equal((await call('POST', '/holds', { body: { seat: 'B1', ticket: 'vip' } })).data.error, 'not_vip_seat');
  const ok = await call('POST', '/holds', { body: { seat: 'A1', ticket: 'vip' } });
  assert.equal(ok.status, 201);
  assert.match(ok.data.payUrl, /^https:\/\/buy\.stripe\.com\/test_vip\?client_reference_id=/);
  const noVip = api(store(), { ...env, VIP_PAYMENT_URL: '' });
  assert.equal((await noVip('GET', '/seats')).data.vip.available, false);
  assert.equal((await noVip('POST', '/holds', { body: { seat: 'A2', ticket: 'vip' } })).data.error, 'vip_unavailable');
});

test('bad input is refused', async () => {
  const call = api(store());
  assert.equal((await call('POST', '/holds', { body: { seat: 'Z9', ticket: 'general' } })).data.error, 'invalid_seat');
  assert.equal((await call('POST', '/holds', { body: { seat: 'B1', ticket: 'free-for-all' } })).data.error, 'invalid_ticket');
  assert.equal((await call('POST', '/holds', { body: 'not json' })).status, 400);
  assert.equal((await call('GET', '/holds/does-not-exist-123')).status, 404);
});

test('at most 3 unpaid holds per IP address', async () => {
  const call = api(store());
  for (const seat of ['B1', 'B2', 'B3']) assert.equal((await call('POST', '/holds', { body: { seat, ticket: 'general' } })).status, 201);
  const fourth = await call('POST', '/holds', { body: { seat: 'B4', ticket: 'general' } });
  assert.deepEqual([fourth.status, fourth.data.error], [429, 'too_many_holds']);
  assert.equal((await call('POST', '/holds', { body: { seat: 'B4', ticket: 'general' }, ip: '5.5.5.5' })).status, 201);
});

test('Stripe payment confirms the seat; admin sees the buyer', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'C4', ticket: 'general' } });
  const w = await webhook(call, { client_reference_id: h.data.holdId, amount_total: 10000 });
  assert.deepEqual([w.status, w.data.seat], [200, 'confirmed']);
  assert.equal((await call('GET', `/holds/${h.data.holdId}`)).data.status, 'sold');
  assert.equal((await call('GET', '/seats')).data.seats.find((s) => s.id === 'C4').state, 'sold');
  assert.equal((await call('DELETE', `/holds/${h.data.holdId}`)).data.error, 'already_paid');
  // sold seats never lapse
  assert.equal((await call('GET', '/seats', { now: T0 + 72 * H })).data.counts.sold, 1);
  // Stripe retries are harmless
  assert.equal((await webhook(call, { client_reference_id: h.data.holdId, amount_total: 10000 })).status, 200);
  const admin = await call('GET', '/admin', { headers: { Authorization: `Bearer ${env.ADMIN_TOKEN}` } });
  assert.deepEqual(admin.data.seats.map((s) => [s.seat, s.status, s.ticket, s.email, s.stripeSession]), [['C4', 'sold', 'general', 'guest@example.com', 'cs_test_1']]);
  assert.equal((await call('GET', '/admin')).status, 403);
});

test('free citizen ticket confirms with no_payment_required', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'F8', ticket: 'citizen' } });
  const w = await webhook(call, { client_reference_id: h.data.holdId, amount_total: 0, payment_status: 'no_payment_required' });
  assert.equal(w.data.seat, 'confirmed');
});

test('paying less than the ticket costs does not confirm (e.g. VIP hold paid via the free link)', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'A3', ticket: 'vip' } });
  const w = await webhook(call, { client_reference_id: h.data.holdId, amount_total: 0, payment_status: 'no_payment_required' });
  assert.equal(w.data.seat, 'amount_mismatch');
  assert.equal((await call('GET', `/holds/${h.data.holdId}`)).data.status, 'held');
  const admin = await call('GET', '/admin', { headers: { Authorization: `Bearer ${env.ADMIN_TOKEN}` } });
  assert.equal(admin.data.conflicts[0].reason, 'amount_mismatch');
});

test('late payment: seat confirmed if still free, conflict if someone else took it', async () => {
  const call = api(store());
  const a = await call('POST', '/holds', { body: { seat: 'E1', ticket: 'general' } });
  const late = T0 + 25 * H;
  assert.equal((await webhook(call, { client_reference_id: a.data.holdId, amount_total: 10000 }, { now: late })).data.seat, 'confirmed');
  const b = await call('POST', '/holds', { body: { seat: 'E2', ticket: 'general' } });
  await call('POST', '/holds', { body: { seat: 'E2', ticket: 'general' }, ip: '7.7.7.7', now: late });
  assert.equal((await webhook(call, { client_reference_id: b.data.holdId, amount_total: 10000 }, { now: late })).data.seat, 'seat_lost');
});

test('webhook with a wrong or stale signature is rejected', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'C1', ticket: 'general' } });
  assert.equal((await webhook(call, { client_reference_id: h.data.holdId, amount_total: 10000 }, { secret: 'whsec_wrong' })).status, 400);
  const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: { client_reference_id: h.data.holdId } } });
  const old = await signStripePayload(payload, env.STRIPE_WEBHOOK_SECRET, Math.floor(T0 / 1000) - 600);
  assert.equal((await call('POST', '/stripe/webhook', { body: payload, headers: { 'Stripe-Signature': old } })).status, 400);
  assert.equal((await call('GET', `/holds/${h.data.holdId}`)).data.status, 'held');
});

test('admin can free a seat (e.g. after a refund)', async () => {
  const call = api(store());
  const auth = { Authorization: `Bearer ${env.ADMIN_TOKEN}` };
  const h = await call('POST', '/holds', { body: { seat: 'D5', ticket: 'general' } });
  await webhook(call, { client_reference_id: h.data.holdId, amount_total: 10000 });
  assert.equal((await call('POST', '/admin/release', { body: { seat: 'D5' }, headers: auth })).status, 200);
  assert.equal((await call('GET', '/seats')).data.counts.sold, 0);
});

test('CORS: unknown origins get no allow-origin header', async () => {
  const call = api(store());
  const r = await call('GET', '/seats', { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  const pre = await call('OPTIONS', '/holds');
  assert.equal(pre.status, 204);
});
