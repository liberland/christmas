/**
 * HTTP API of the seating service.
 *
 *   GET    /seats               public seat map (free / held / sold)
 *   POST   /holds               { seat, ticket } → hold a seat for 24 h; returns holdId + payUrl
 *   GET    /holds/:holdId       state of one hold (the holdId is the secret that proves ownership)
 *   DELETE /holds/:holdId       give the seat up
 *   POST   /stripe/webhook      Stripe: checkout.session.completed → seat confirmed
 *   GET    /admin               organisers (Bearer ADMIN_TOKEN): who has which seat, conflicts
 *   POST   /admin/release       organisers: { seat } → free it (e.g. after a refund)
 *
 * `storage` is anything with async get(key) / put(key, value): the Durable Object's storage
 * in production, a Map in tests. Every await that is not a storage call happens before the
 * state is read, so concurrent requests cannot interleave inside a read-modify-write.
 */
import { CURRENCY, HOLD_MS, LAYOUT, MAX_HOLDS_PER_IP, TICKETS } from './config.js';
import * as S from './seating.js';
import { sha256, verifyStripeSignature } from './stripe.js';

const KEY = 'state';

function ticketsFor(env) {
  return { ...TICKETS, vip: { ...TICKETS.vip, url: env.VIP_PAYMENT_URL || TICKETS.vip.url } };
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!origin || !(allowed.includes(origin) || allowed.includes('*'))) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

const json = (data, status, extra) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });

async function load(storage) {
  return (await storage.get(KEY)) ?? S.emptyState();
}

function isAdmin(request, env) {
  const token = env.ADMIN_TOKEN;
  const got = request.headers.get('Authorization') || '';
  return !!token && token.length >= 16 && got === `Bearer ${token}`;
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function handle(request, env, storage, now = Date.now()) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const m = request.method;
  const cors = corsHeaders(request, env);
  const out = (data, status = 200) => json(data, status, cors);
  const T = ticketsFor(env);

  if (m === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  if (path === '/seats' && m === 'GET') {
    const st = await load(storage);
    if (S.sweep(st, now)) await storage.put(KEY, st);
    return out(S.publicView(st, LAYOUT, T, HOLD_MS));
  }

  if (path === '/holds' && m === 'POST') {
    const body = await readJson(request);
    if (!body) return out({ error: 'bad_request' }, 400);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const ipHash = await sha256(`${env.IP_SALT || 'gala'}:${ip}`);
    const holdId = crypto.randomUUID();
    const st = await load(storage);
    S.sweep(st, now);
    const r = S.hold(st, { seat: body.seat, ticket: body.ticket, ipHash, holdId }, LAYOUT, T, now, HOLD_MS, MAX_HOLDS_PER_IP);
    await storage.put(KEY, st);
    return r.error ? out({ error: r.error }, r.status) : out(r.hold, 201);
  }

  const hm = path.match(/^\/holds\/([A-Za-z0-9-]{10,80})$/);
  if (hm && (m === 'GET' || m === 'DELETE')) {
    const id = hm[1];
    const st = await load(storage);
    let changed = S.sweep(st, now);
    if (m === 'DELETE') {
      const r = S.release(st, id, now);
      if (r.error) {
        if (changed) await storage.put(KEY, st);
        return out({ error: r.error }, r.status);
      }
      changed = true;
    }
    if (changed) await storage.put(KEY, st);
    const h = st.holds[id];
    return h ? out(S.holdView(id, h, T)) : out({ error: 'unknown_hold' }, 404);
  }

  if (path === '/stripe/webhook' && m === 'POST') {
    const payload = await request.text();
    const ok = await verifyStripeSignature(payload, request.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET, now);
    if (!ok) return json({ error: 'bad_signature' }, 400);
    let evt;
    try {
      evt = JSON.parse(payload);
    } catch {
      return json({ error: 'bad_request' }, 400);
    }
    const s = evt?.data?.object;
    const paidTypes = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'];
    if (paidTypes.includes(evt.type) && s?.client_reference_id && ['paid', 'no_payment_required'].includes(s.payment_status)) {
      const st = await load(storage);
      const r = S.confirm(
        st,
        { holdId: s.client_reference_id, amount: s.amount_total ?? 0, currency: s.currency, sessionId: s.id, email: s.customer_details?.email ?? null },
        T,
        CURRENCY,
        now,
      );
      await storage.put(KEY, st);
      return json({ received: true, seat: r.ok ? 'confirmed' : r.reason }, 200);
    }
    return json({ received: true }, 200);
  }

  if (path === '/admin' && m === 'GET') {
    if (!isAdmin(request, env)) return json({ error: 'forbidden' }, 403);
    const st = await load(storage);
    if (S.sweep(st, now)) await storage.put(KEY, st);
    return json(S.adminView(st, LAYOUT), 200);
  }

  if (path === '/admin/release' && m === 'POST') {
    if (!isAdmin(request, env)) return json({ error: 'forbidden' }, 403);
    const body = await readJson(request);
    const st = await load(storage);
    const r = S.adminRelease(st, body?.seat, now);
    if (!r.error) await storage.put(KEY, st);
    return json(r.error ? { error: r.error } : { released: body.seat }, r.status);
  }

  return out({ error: 'not_found' }, 404);
}
