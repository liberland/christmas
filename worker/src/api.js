/**
 * HTTP API of the seating service.
 *
 *   GET    /seats               public seat map (free / held / sold)
 *   POST   /holds               { seat, ticket } → hold a seat for 24 h; returns holdId + payUrl
 *                                { ticket, auto: true } → ticket bought without a seat: a random free one is held
 *   GET    /holds/:holdId       state of one hold (the holdId is the secret that proves ownership)
 *   DELETE /holds/:holdId       give the seat up
 *   POST   /holds/:holdId/pay   the person clicked "Pay" (recorded)
 *   GET    /admin               organisers' page (in the browser)
 *   GET    /admin/data          organisers (Bearer ADMIN_TOKEN): every hold, ticket chosen, Pay clicks
 *   POST   /admin/confirm       organisers: { seat } → payment seen, seat sold
 *   POST   /admin/assign        organisers: { seat, name, ticket?: 'speaker' | 'guest' | 'reserved', showName? } → give a free seat
 *                                to someone (showName: false keeps the name for organisers only), or hold it back
 *                                from sale ('reserved'; any name stays private)
 *   POST   /admin/release       organisers: { seat } → free it
 *   POST   /stripe/webhook      Stripe (signed with STRIPE_WEBHOOK_SECRET): checkout.session.completed → seat sold
 *
 * `storage` is anything with async get(key) / put(key, value): the Durable Object's storage
 * in production, a Map in tests. Every await that is not a storage call happens before the
 * state is read, so concurrent requests cannot interleave inside a read-modify-write.
 */
import { HOLD_MS, LAYOUT, MAX_HOLDS_PER_IP, TICKETS } from './config.js';
import { ADMIN_PAGE } from './admin-page.js';
import * as S from './seating.js';
import { hmacHex, sameText, sha256 } from './util.js';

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
  return !!token && token.length >= 16 && sameText(got, `Bearer ${token}`);
}

/** Checks Stripe's signature header (t=…,v1=…) over the raw body; at most 5 minutes old. */
export async function verifyStripe(raw, header, secret, now) {
  if (!secret || !header) return false;
  const parts = header.split(',').map((x) => x.split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !sigs.length || Math.abs(now / 1000 - t) > 300) return false;
  const want = await hmacHex(secret, `${t}.${raw}`);
  return sigs.some((s) => sameText(s, want));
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
    const ref = crypto.randomUUID().replace(/-/g, ''); // sent to Stripe instead of the holdId, which is the owner's secret
    const st = await load(storage);
    S.sweep(st, now);
    const r = S.hold(st, { seat: body.seat, ticket: body.ticket, ipHash, holdId, ref, auto: body.auto === true, name: body.name }, LAYOUT, T, now, HOLD_MS, MAX_HOLDS_PER_IP, env.RANDOM);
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

  const pm = path.match(/^\/holds\/([A-Za-z0-9-]{10,80})\/pay$/);
  if (pm && m === 'POST') {
    const st = await load(storage);
    S.sweep(st, now);
    const r = S.payClicked(st, pm[1], now);
    await storage.put(KEY, st);
    return r.error ? out({ error: r.error }, r.status) : out({ ok: true });
  }

  if (path === '/admin' && m === 'GET') {
    return new Response(ADMIN_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'" } });
  }

  if (path === '/admin/data' && m === 'GET') {
    if (!isAdmin(request, env)) return json({ error: 'forbidden' }, 403);
    const st = await load(storage);
    if (S.sweep(st, now)) await storage.put(KEY, st);
    return json(S.adminView(st, LAYOUT, T), 200);
  }

  if (path === '/admin/confirm' && m === 'POST') {
    if (!isAdmin(request, env)) return json({ error: 'forbidden' }, 403);
    const body = await readJson(request);
    const st = await load(storage);
    S.sweep(st, now);
    const r = S.adminConfirm(st, body?.seat, body?.holdId, now);
    await storage.put(KEY, st);
    return json(r.error ? { error: r.error } : { confirmed: body.seat }, r.status);
  }

  if (path === '/admin/assign' && m === 'POST') {
    if (!isAdmin(request, env)) return json({ error: 'forbidden' }, 403);
    const body = await readJson(request);
    const holdId = crypto.randomUUID();
    const st = await load(storage);
    S.sweep(st, now);
    const r = S.adminAssign(st, { seat: body?.seat, name: body?.name, ticket: body?.ticket, holdId, showName: body?.showName !== false }, LAYOUT, now);
    if (!r.error) await storage.put(KEY, st);
    return json(r.error ? { error: r.error } : { assigned: body.seat }, r.status);
  }

  if (path === '/admin/release' && m === 'POST') {
    if (!isAdmin(request, env)) return json({ error: 'forbidden' }, 403);
    const body = await readJson(request);
    const st = await load(storage);
    const r = S.adminRelease(st, body?.seat, now);
    if (!r.error) await storage.put(KEY, st);
    return json(r.error ? { error: r.error } : { released: body.seat }, r.status);
  }

  if (path === '/stripe/webhook' && m === 'POST') {
    if (!env.STRIPE_WEBHOOK_SECRET) return json({ error: 'not_configured' }, 503);
    const raw = await request.text();
    if (!(await verifyStripe(raw, request.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET, now))) return json({ error: 'bad_signature' }, 400);
    let ev;
    try {
      ev = JSON.parse(raw);
    } catch {
      return json({ error: 'bad_request' }, 400);
    }
    const o = ev?.data?.object;
    const done = ev?.type === 'checkout.session.completed' || ev?.type === 'checkout.session.async_payment_succeeded';
    if (!done || !o || !['paid', 'no_payment_required'].includes(o.payment_status)) return json({ ignored: true }, 200);
    const st = await load(storage);
    S.sweep(st, now);
    const r = S.stripePaid(st, { sessionId: o.id, ref: o.client_reference_id, amount: o.amount_total, currency: o.currency, name: o.customer_details?.name, email: o.customer_details?.email, created: o.created }, T, now);
    await storage.put(KEY, st);
    return json(r.error ? { error: r.error } : { seat: r.payment.seat }, r.status);
  }

  return out({ error: 'not_found' }, 404);
}
