// Tests for the seating service (node --test worker/test/*.test.mjs). Runs the real API on an in-memory store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/api.js';
import { hmacHex } from '../src/util.js';

const ORIGIN = 'https://christmas.ll.land';
const env = { ALLOWED_ORIGINS: ORIGIN, ADMIN_TOKEN: 'admin-token-0123456789', VIP_PAYMENT_URL: 'https://buy.stripe.com/test_vip', STRIPE_WEBHOOK_SECRET: 'whsec_test_secret' };
const H = 3600 * 1000;
const T0 = Date.UTC(2026, 11, 9, 12);
const AUTH = { Authorization: `Bearer ${env.ADMIN_TOKEN}` };
const GENERAL = 'https://buy.stripe.com/14A28q5fgdOb0B07d6a3u0a';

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
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: res.status === 204 ? null : type.includes('json') ? await res.json() : await res.text() };
  };
}

test('public map: 48 seats, second row VIP, all free', async () => {
  const call = api(store());
  const r = await call('GET', '/seats');
  assert.equal(r.status, 200);
  assert.equal(r.data.seats.length, 48);
  assert.deepEqual(r.data.seats.filter((s) => s.vip).map((s) => s.id), ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8']);
  assert.deepEqual(r.data.counts, { total: 48, held: 0, sold: 0, free: 48 });
  assert.deepEqual(r.data.vip, { available: true, price: 200 });
  assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
});

test('hold → everyone sees the seat as held; "Pay" is the plain, unchanged ticket link', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'C4', ticket: 'general' } });
  assert.equal(h.status, 201);
  assert.equal(h.data.status, 'held');
  assert.equal(h.data.ticket, 'general');
  assert.equal(h.data.expiresAt, T0 + 24 * H);
  assert.match(h.data.payUrl, new RegExp(`^${GENERAL}\\?client_reference_id=[0-9a-f]{32}$`));
  assert.equal(h.data.payUrl.includes(h.data.holdId), false, 'Stripe gets a reference, not the hold secret');
  const map = await call('GET', '/seats', { ip: '9.9.9.9' });
  assert.equal(map.data.seats.find((s) => s.id === 'C4').state, 'held');
  assert.equal(map.data.counts.held, 1);
  assert.equal(JSON.stringify(map.data).includes(h.data.holdId), false, 'public map does not leak hold ids');
  const again = await call('POST', '/holds', { body: { seat: 'C4', ticket: 'citizen' }, ip: '2.2.2.2' });
  assert.deepEqual([again.status, again.data.error], [409, 'seat_taken']);
});

test('give up frees the seat', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'D2', ticket: 'eresident' } });
  const d = await call('DELETE', `/holds/${h.data.holdId}`);
  assert.equal(d.data.status, 'released');
  assert.equal(d.data.payUrl, null);
  assert.equal((await call('GET', '/seats')).data.counts.held, 0);
});

test('hold lapses after 24 hours unless confirmed', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'D1', ticket: 'citizen' } });
  assert.equal((await call('GET', `/holds/${h.data.holdId}`, { now: T0 + 24 * H - 1 })).data.status, 'held');
  assert.equal((await call('GET', `/holds/${h.data.holdId}`, { now: T0 + 24 * H })).data.status, 'expired');
  assert.equal((await call('GET', '/seats', { now: T0 + 24 * H })).data.seats.find((s) => s.id === 'D1').state, 'free');
});

test('VIP rules: row B needs the VIP ticket, and only when a VIP link exists', async () => {
  const call = api(store());
  assert.equal((await call('POST', '/holds', { body: { seat: 'B1', ticket: 'general' } })).data.error, 'vip_seat');
  assert.equal((await call('POST', '/holds', { body: { seat: 'C1', ticket: 'vip' } })).data.error, 'not_vip_seat');
  const ok = await call('POST', '/holds', { body: { seat: 'B1', ticket: 'vip' } });
  assert.match(ok.data.payUrl, /^https:\/\/buy\.stripe\.com\/test_vip\?client_reference_id=/);
  const noVip = api(store(), { ...env, VIP_PAYMENT_URL: '' });
  assert.equal((await noVip('GET', '/seats')).data.vip.available, false);
  assert.equal((await noVip('POST', '/holds', { body: { seat: 'B2', ticket: 'vip' } })).data.error, 'vip_unavailable');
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
  for (const seat of ['D1', 'D2', 'D3']) assert.equal((await call('POST', '/holds', { body: { seat, ticket: 'general' } })).status, 201);
  const fourth = await call('POST', '/holds', { body: { seat: 'D4', ticket: 'general' } });
  assert.deepEqual([fourth.status, fourth.data.error], [429, 'too_many_holds']);
  assert.equal((await call('POST', '/holds', { body: { seat: 'D4', ticket: 'general' }, ip: '5.5.5.5' })).status, 201);
});

test('the service remembers the ticket chosen and the "Pay" click; organiser confirms → sold', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'C4', ticket: 'eresident' } });
  assert.equal((await call('POST', `/holds/${h.data.holdId}/pay`, { now: T0 + 60000 })).status, 200);
  let admin = await call('GET', '/admin/data', { headers: AUTH });
  const row = admin.data.holds[0];
  assert.deepEqual([row.seat, row.ticket, row.price, row.status, row.payClicks, row.payClickedAt], ['C4', 'eresident', 50, 'held', 1, new Date(T0 + 60000).toISOString()]);
  assert.equal((await call('POST', '/admin/confirm', { body: { seat: 'C4' }, headers: AUTH })).status, 200);
  assert.equal((await call('GET', `/holds/${h.data.holdId}`)).data.status, 'sold');
  assert.equal((await call('GET', '/seats')).data.seats.find((s) => s.id === 'C4').state, 'sold');
  assert.equal((await call('DELETE', `/holds/${h.data.holdId}`)).data.error, 'already_paid');
  assert.equal((await call('GET', '/seats', { now: T0 + 72 * H })).data.counts.sold, 1, 'sold seats never lapse');
  admin = await call('GET', '/admin/data', { headers: AUTH });
  assert.deepEqual(admin.data.counts, { held: 0, sold: 1, total: 48 });
});

test('organiser can confirm a lapsed hold if the seat is still free, not if someone took it', async () => {
  const call = api(store());
  const a = await call('POST', '/holds', { body: { seat: 'E1', ticket: 'general' } });
  const late = T0 + 25 * H;
  assert.equal((await call('POST', '/admin/confirm', { body: { seat: 'E1', holdId: a.data.holdId }, headers: AUTH, now: late })).status, 200);
  const b = await call('POST', '/holds', { body: { seat: 'E2', ticket: 'general' } });
  await call('POST', '/holds', { body: { seat: 'E2', ticket: 'general' }, ip: '7.7.7.7', now: late });
  const r = await call('POST', '/admin/confirm', { body: { seat: 'E2', holdId: b.data.holdId }, headers: AUTH, now: late });
  assert.deepEqual([r.status, r.data.error], [409, 'seat_taken']);
});

test('organiser can free a seat', async () => {
  const call = api(store());
  await call('POST', '/holds', { body: { seat: 'D5', ticket: 'general' } });
  await call('POST', '/admin/confirm', { body: { seat: 'D5' }, headers: AUTH });
  assert.equal((await call('POST', '/admin/release', { body: { seat: 'D5' }, headers: AUTH })).status, 200);
  assert.equal((await call('GET', '/seats')).data.counts.sold, 0);
});

test('admin needs the token; the admin page itself is public HTML without data', async () => {
  const call = api(store());
  assert.equal((await call('GET', '/admin/data')).status, 403);
  assert.equal((await call('GET', '/admin/data', { headers: { Authorization: 'Bearer wrong-token-000000000' } })).status, 403);
  assert.equal((await call('POST', '/admin/confirm', { body: { seat: 'B1' } })).status, 403);
  assert.equal((await api(store(), { ...env, ADMIN_TOKEN: 'short' })('GET', '/admin/data', { headers: { Authorization: 'Bearer short' } })).status, 403, 'too-short tokens are never accepted');
  const page = await call('GET', '/admin');
  assert.equal(page.status, 200);
  assert.match(page.data, /seat reservations/);
});

test('Pay opens the ticket\'s own Stripe link; only a reference is added to it', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { seat: 'F1', ticket: 'citizen' } });
  assert.match(h.data.payUrl, /^https:\/\/buy\.stripe\.com\/28EcN47no4dB1F4692a3u0b\?client_reference_id=/);
});

test('CORS: unknown origins get no allow-origin header', async () => {
  const call = api(store());
  const r = await call('GET', '/seats', { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  assert.equal((await call('OPTIONS', '/holds')).status, 204);
});

test('ticket bought without a seat: a random free non-VIP seat is reserved, marked auto, Pay recorded', async () => {
  const call = api(store());
  const h = await call('POST', '/holds', { body: { ticket: 'general', auto: true } });
  assert.equal(h.status, 201);
  assert.equal(h.data.auto, true);
  assert.equal(h.data.ticket, 'general');
  assert.match(h.data.seat, /^[ACDEF][1-8]$/, 'never the VIP row');
  const row = (await call('GET', '/admin/data', { headers: AUTH })).data.holds[0];
  assert.deepEqual([row.auto, row.payClicks, row.status], [true, 1, 'held']);
  assert.equal((await call('POST', '/holds', { body: { ticket: 'vip', auto: true } })).data.error, 'not_vip_seat');
});

test('auto seats are random among the free ones and stop when none is left', async () => {
  let i = 0;
  const seq = [0.99, 0, 0.5];
  const call = api(store(), { ...env, RANDOM: () => seq[i++ % seq.length] });
  assert.equal((await call('POST', '/holds', { body: { ticket: 'citizen', auto: true } })).data.seat, 'F8');
  assert.equal((await call('POST', '/holds', { body: { ticket: 'citizen', auto: true }, ip: '2.2.2.2' })).data.seat, 'A1');
  // fill every remaining non-VIP seat
  let n = 0;
  for (const r of ['A', 'C', 'D', 'E', 'F']) for (let c = 1; c <= 8; c++) {
    const res = await call('POST', '/holds', { body: { seat: r + c, ticket: 'general' }, ip: `ip-${n++}` });
    assert.ok(res.status === 201 || res.data.error === 'seat_taken');
  }
  const none = await call('POST', '/holds', { body: { ticket: 'general', auto: true }, ip: 'last' });
  assert.deepEqual([none.status, none.data.error], [409, 'no_free_seat']);
});

test('optional name: shown on the public plan only when the guest gives one; cleaned and capped', async () => {
  const call = api(store());
  await call('POST', '/holds', { body: { seat: 'C1', ticket: 'general', name: '  Jana   <b>N.</b>\n ' } });
  await call('POST', '/holds', { body: { seat: 'C2', ticket: 'general' }, ip: '2.2.2.2' });
  await call('POST', '/holds', { body: { seat: 'C3', ticket: 'general', name: 'x'.repeat(100) }, ip: '3.3.3.3' });
  const seats = (await call('GET', '/seats')).data.seats;
  const by = (id) => seats.find((s) => s.id === id);
  assert.equal(by('C1').name, 'Jana bN./b');
  assert.equal('name' in by('C2'), false);
  assert.equal(by('C3').name.length, 40);
  assert.equal('name' in by('C4'), false, 'free seats carry no name');
});

test('organiser assigns seats by name (speakers): sold, public name, never lapses; only free seats', async () => {
  const call = api(store());
  const r = await call('POST', '/admin/assign', { body: { seat: 'A1', name: 'Vít Jedlička', ticket: 'speaker' }, headers: AUTH });
  assert.equal(r.status, 200);
  const a1 = (await call('GET', '/seats', { now: T0 + 72 * H })).data.seats.find((s) => s.id === 'A1');
  assert.deepEqual(a1, { id: 'A1', vip: false, state: 'sold', name: 'Vít Jedlička', speaker: true });
  assert.equal((await call('POST', '/admin/assign', { body: { seat: 'A1', name: 'Someone' }, headers: AUTH })).data.error, 'seat_taken');
  assert.equal((await call('POST', '/admin/assign', { body: { seat: 'A2', name: '   ' }, headers: AUTH })).data.error, 'name_required');
  assert.equal((await call('POST', '/admin/assign', { body: { seat: 'A2', name: 'X' } })).status, 403);
  const row = (await call('GET', '/admin/data', { headers: AUTH })).data.holds[0];
  assert.deepEqual([row.seat, row.name, row.ticket, row.assigned, row.status], ['A1', 'Vít Jedlička', 'speaker', true, 'sold']);
});

test('citizen and e-resident prices end after Monday 14 December (Prague); general and VIP stay on sale', async () => {
  const call = api(store());
  const end = Date.parse('2026-12-14T23:59:59+01:00');
  assert.equal((await call('POST', '/holds', { body: { seat: 'C1', ticket: 'citizen' }, now: end })).status, 201);
  const late = end + 1000;
  for (const ticket of ['citizen', 'eresident']) {
    const r = await call('POST', '/holds', { body: { seat: 'C2', ticket }, now: late, ip: '3.3.3.3' });
    assert.deepEqual([r.status, r.data.error], [410, 'ticket_closed'], ticket);
    const a = await call('POST', '/holds', { body: { ticket, auto: true }, now: late, ip: '3.3.3.3' });
    assert.deepEqual([a.status, a.data.error], [410, 'ticket_closed'], `${ticket} without a seat`);
  }
  assert.equal((await call('POST', '/holds', { body: { seat: 'C2', ticket: 'general' }, now: late, ip: '3.3.3.3' })).status, 201);
  assert.equal((await call('POST', '/holds', { body: { seat: 'B6', ticket: 'vip' }, now: late, ip: '3.3.3.3' })).status, 201);
});

test('organisers can hold seats back from sale: shown as reserved (never sold), no name, freed by release', async () => {
  const call = api(store());
  assert.equal((await call('POST', '/admin/assign', { body: { seat: 'D4', ticket: 'reserved' }, headers: AUTH })).status, 200);
  const map = (await call('GET', '/seats', { now: T0 + 72 * H })).data;
  assert.deepEqual(map.seats.find((s) => s.id === 'D4'), { id: 'D4', vip: false, state: 'held' });
  assert.deepEqual(map.counts, { total: 48, held: 1, sold: 0, free: 47 });
  assert.equal((await call('POST', '/holds', { body: { seat: 'D4', ticket: 'general' } })).data.error, 'seat_taken');
  const ignored = await call('POST', '/admin/assign', { body: { seat: 'D5', ticket: 'reserved', name: 'Made-up Guest' }, headers: AUTH });
  assert.equal(ignored.status, 200);
  assert.equal((await call('GET', '/seats')).data.seats.find((s) => s.id === 'D5').name, undefined, 'held-back seats never carry a name');
  const d5 = (await call('GET', '/admin/data', { headers: AUTH })).data.holds.find((h) => h.seat === 'D5');
  assert.equal(d5.name, 'Made-up Guest', 'organisers still see who a held-back seat is for');
  assert.equal((await call('POST', '/admin/release', { body: { seat: 'D4' }, headers: AUTH })).status, 200);
  assert.equal((await call('GET', '/seats')).data.seats.find((s) => s.id === 'D4').state, 'free');
});

test('a guest seated by the organisers can stay anonymous on the public plan (showName: false)', async () => {
  const call = api(store());
  assert.equal((await call('POST', '/admin/assign', { body: { seat: 'C3', name: 'Private Guest', ticket: 'guest', showName: false }, headers: AUTH })).status, 200);
  assert.deepEqual((await call('GET', '/seats')).data.seats.find((s) => s.id === 'C3'), { id: 'C3', vip: false, state: 'sold' });
  assert.equal((await call('GET', '/admin/data', { headers: AUTH })).data.holds[0].name, 'Private Guest');
});

async function stripeEvent(call, object, { now = T0, signedAt = now, secret = env.STRIPE_WEBHOOK_SECRET, type = 'checkout.session.completed' } = {}) {
  const raw = JSON.stringify({ id: 'evt_' + object.id, type, data: { object } });
  const t = Math.floor(signedAt / 1000);
  const sig = await hmacHex(secret, `${t}.${raw}`);
  return call('POST', '/stripe/webhook', { body: raw, now, headers: { 'Stripe-Signature': `t=${t},v1=${sig}` } });
}
const session = (id, extra) => ({ id, object: 'checkout.session', payment_status: 'paid', currency: 'usd', created: T0 / 1000, customer_details: { name: 'Jana Nováková', email: 'jana@example.com' }, ...extra });

test('Stripe webhook: the paid checkout sells the seat its Pay button pointed to; recorded once for the organisers', async () => {
  const call = api(store());
  const h = (await call('POST', '/holds', { body: { seat: 'C4', ticket: 'general' } })).data;
  const ref = new URL(h.payUrl).searchParams.get('client_reference_id');
  const r = await stripeEvent(call, session('cs_1', { client_reference_id: ref, amount_total: 10000 }), { now: T0 + H });
  assert.deepEqual([r.status, r.data.seat], [200, 'C4']);
  assert.equal((await call('GET', `/holds/${h.holdId}`)).data.status, 'sold');
  assert.equal((await call('GET', '/seats', { now: T0 + 48 * H })).data.seats.find((s) => s.id === 'C4').state, 'sold', 'never lapses');
  await stripeEvent(call, session('cs_1', { client_reference_id: ref, amount_total: 10000 }), { now: T0 + H });
  const admin = (await call('GET', '/admin/data', { headers: AUTH })).data;
  assert.equal(admin.payments.length, 1);
  assert.deepEqual([admin.payments[0].seat, admin.payments[0].ticket, admin.payments[0].email, admin.payments[0].name], ['C4', 'general', 'jana@example.com', 'Jana Nováková']);
  assert.equal(admin.holds[0].paidViaStripe, true);
  assert.equal((await call('GET', '/seats')).data.seats.find((s) => s.id === 'C4').name, undefined, 'the payer\'s name is never public');
});

test('Stripe webhook: a lapsed hold gets its chair back if still free; a bought-without-seat ticket matches its only open auto hold', async () => {
  const call = api(store());
  const h = (await call('POST', '/holds', { body: { seat: 'D2', ticket: 'eresident' } })).data;
  const ref = new URL(h.payUrl).searchParams.get('client_reference_id');
  const late = T0 + 30 * H;
  assert.deepEqual((await stripeEvent(call, session('cs_2', { client_reference_id: ref, amount_total: 5000 }), { now: late })).data, { seat: 'D2' });
  const auto = (await call('POST', '/holds', { body: { ticket: 'citizen', auto: true }, ip: '4.4.4.4', now: late })).data;
  assert.deepEqual((await stripeEvent(call, session('cs_3', { amount_total: 0, payment_status: 'no_payment_required' }), { now: late })).data, { seat: auto.seat });
  // two open auto holds for the same ticket: no guessing, listed for the organisers instead
  await call('POST', '/holds', { body: { ticket: 'general', auto: true }, ip: '5.5.5.5', now: late });
  await call('POST', '/holds', { body: { ticket: 'general', auto: true }, ip: '6.6.6.6', now: late });
  assert.deepEqual((await stripeEvent(call, session('cs_4', { amount_total: 10000 }), { now: late })).data, { seat: null });
  const p = (await call('GET', '/admin/data', { headers: AUTH, now: late })).data.payments.find((x) => x.sessionId === 'cs_4');
  assert.deepEqual([p.seat, p.ticket, p.holdId], [null, 'general', null]);
});

test('Stripe webhook: wrong or stale signature, unpaid sessions and other events change nothing', async () => {
  const call = api(store());
  const h = (await call('POST', '/holds', { body: { seat: 'E5', ticket: 'general' } })).data;
  const ref = new URL(h.payUrl).searchParams.get('client_reference_id');
  const paid = session('cs_5', { client_reference_id: ref, amount_total: 10000 });
  assert.equal((await stripeEvent(call, paid, { secret: 'whsec_wrong' })).status, 400);
  assert.equal((await stripeEvent(call, paid, { signedAt: T0 - 10 * 60 * 1000 })).status, 400, 'replayed after 5 minutes');
  assert.equal((await call('POST', '/stripe/webhook', { body: JSON.stringify({ type: 'checkout.session.completed', data: { object: paid } }) })).status, 400, 'no signature');
  assert.deepEqual((await stripeEvent(call, { ...paid, payment_status: 'unpaid' })).data, { ignored: true });
  assert.deepEqual((await stripeEvent(call, paid, { type: 'payment_intent.created' })).data, { ignored: true });
  assert.equal((await call('GET', `/holds/${h.holdId}`)).data.status, 'held');
  const off = api(store(), { ...env, STRIPE_WEBHOOK_SECRET: '' });
  assert.equal((await off('POST', '/stripe/webhook', { body: '{}' })).status, 503);
});
