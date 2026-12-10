/**
 * Seat state, as plain functions over one JSON object (kept in a single Durable Object).
 *
 * state = {
 *   seats: { [seatId]: { holdId, status: 'held' | 'sold' } },     // only occupied seats
 *   holds: { [holdId]: { seat, ticket, ipHash, ref, createdAt, expiresAt, status, payClicks, payClickedAt?, endedAt?, confirmedAt?, paidSession? } },
 *   payments: { [stripeSessionId]: { at, ticket, amount, currency, name, email, holdId, seat, how } },
 * }
 * The service never calls Stripe. "Pay" opens the ticket's own Stripe Payment Link with the hold's
 * `ref` added as client_reference_id; when Stripe reports the finished checkout (webhook), the seat
 * is sold. Organisers can still confirm a seat by hand.
 * A hold's status is 'held' (unpaid), 'sold', 'released' (given up) or 'expired'.
 */
const DAY = 24 * 60 * 60 * 1000;

export function emptyState() {
  return { seats: {}, holds: {}, payments: {} };
}

export function seatIds(L) {
  const out = [];
  for (let r = 0; r < L.rows; r++) for (let c = 1; c <= L.cols; c++) out.push(String.fromCharCode(65 + r) + c);
  return out;
}

export const isVip = (id, L) => L.vipRows.includes(id[0]);
export const validSeat = (id, L) => typeof id === 'string' && seatIds(L).includes(id);

/** Lapses holds past their time and forgets old ended ones. Returns true if anything changed. */
export function sweep(st, now) {
  let changed = false;
  for (const [id, h] of Object.entries(st.holds)) {
    if (h.status === 'held' && h.expiresAt <= now) {
      h.status = 'expired';
      h.endedAt = h.expiresAt;
      if (st.seats[h.seat]?.holdId === id) delete st.seats[h.seat];
      changed = true;
    }
    if ((h.status === 'expired' || h.status === 'released') && now - h.endedAt > 7 * DAY) {
      delete st.holds[id];
      changed = true;
    }
  }
  return changed;
}

/** What everyone may see: which seats are free, held or sold. No personal data. */
export function publicView(st, L, T, holdMs) {
  const seats = seatIds(L).map((id) => {
    const taken = st.seats[id];
    const h = taken && st.holds[taken.holdId];
    // Seats the organisers hold back from sale show as "reserved", like a guest's hold; never as sold.
    const seat = { id, vip: isVip(id, L), state: h?.ticket === 'reserved' ? 'held' : (taken?.status ?? 'free') };
    if (h?.name && !h.hideName) seat.name = h.name; // only names the guest (or an organiser) chose to show
    if (h?.ticket === 'speaker') seat.speaker = true;
    return seat;
  });
  const held = seats.filter((s) => s.state === 'held').length;
  const sold = seats.filter((s) => s.state === 'sold').length;
  return {
    layout: L,
    seats,
    counts: { total: seats.length, held, sold, free: seats.length - held - sold },
    vip: { available: !!T.vip?.url, price: T.vip?.price ?? 0 },
    holdHours: holdMs / 3600000,
  };
}

/**
 * The Stripe Payment Link of the chosen ticket, with the hold's reference added as
 * client_reference_id, so Stripe's webhook can tell which seat was paid for.
 */
export function payUrl(h, T) {
  const url = h.status === 'held' ? (T[h.ticket]?.url ?? null) : null;
  if (!url || !h.ref) return url;
  return `${url}${url.includes('?') ? '&' : '?'}client_reference_id=${encodeURIComponent(h.ref)}`;
}

/** Which ticket a Stripe checkout was for, from the amount paid (in cents). */
export function ticketForAmount(amount, T) {
  return Object.keys(T).find((k) => T[k].url !== undefined && Math.round(T[k].price * 100) === amount) ?? null;
}

/**
 * Stripe reports a finished checkout. The seat is found by the reference the Pay button sent
 * (client_reference_id); without one (a ticket bought without choosing a seat, whose link opened
 * unchanged), by the only open auto-assigned hold for that ticket. Every payment is recorded for
 * the organisers, matched or not; the same checkout reported twice is recorded once.
 */
export function stripePaid(st, { sessionId, ref, amount, currency, name, email, created }, T, now) {
  st.payments ??= {};
  if (!sessionId) return fail(400, 'bad_event');
  if (st.payments[sessionId]) return { status: 200, payment: st.payments[sessionId] };
  const ticket = ticketForAmount(amount, T);
  let id = null;
  let how = null;
  if (ref) {
    id = Object.keys(st.holds).find((k) => st.holds[k].ref === ref) ?? null;
    how = id ? 'reference' : null;
  }
  if (!id && ticket) {
    const open = Object.keys(st.holds).filter((k) => {
      const h = st.holds[k];
      return h.status === 'held' && h.auto && h.ticket === ticket && !h.paidSession;
    });
    if (open.length === 1) [id, how] = [open[0], 'only open auto-assigned hold for this ticket'];
  }
  let seat = null;
  const h = id && st.holds[id];
  if (h) {
    const owner = st.seats[h.seat];
    if (h.status === 'held' || h.status === 'sold' || !owner) {
      // a lapsed or given-up hold gets its chair back if no one has taken it since
      st.seats[h.seat] = { holdId: id, status: 'sold' };
      Object.assign(h, { status: 'sold', confirmedAt: h.confirmedAt ?? now, paidSession: sessionId });
      seat = h.seat;
    } else {
      how = 'seat taken meanwhile — give this guest another seat';
    }
  }
  const p = { at: (created ?? Math.floor(now / 1000)) * 1000, ticket, amount, currency: currency ?? null, name: cleanName(name), email: typeof email === 'string' ? email.slice(0, 120) : null, holdId: h ? id : null, seat, how };
  st.payments[sessionId] = p;
  return { status: 200, payment: p };
}

/** What the person holding a reservation sees about it. */
export function holdView(id, h, T) {
  return { holdId: id, seat: h.seat, ticket: h.ticket, status: h.status, expiresAt: h.expiresAt, payUrl: payUrl(h, T), auto: !!h.auto, name: h.name ?? null };
}

const fail = (status, error) => ({ status, error });

/** A name shown on the public seat plan: optional, plain text, at most 40 characters. */
export function cleanName(v) {
  if (typeof v !== 'string') return null;
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return t || null;
}

/** A random free chair outside the VIP rows, or null when none is left. `rand` returns [0, 1). */
export function randomFreeSeat(st, L, rand = Math.random) {
  const free = seatIds(L).filter((id) => !isVip(id, L) && !st.seats[id]);
  return free.length ? free[Math.floor(rand() * free.length)] : null;
}

/**
 * Reserve a chair. With `auto`, the person bought a ticket without choosing a chair: a random
 * free one (not VIP) is reserved for them, and the "Pay" click is recorded at once.
 */
export function hold(st, { seat, ticket, ipHash, holdId, ref = null, auto = false, name = null }, L, T, now, holdMs, maxPerIp, rand) {
  if (auto) {
    if (ticket === 'vip') return fail(400, 'not_vip_seat');
    seat = randomFreeSeat(st, L, rand);
    if (!seat) return fail(409, 'no_free_seat');
  }
  if (!validSeat(seat, L)) return fail(400, 'invalid_seat');
  if (!T[ticket]) return fail(400, 'invalid_ticket');
  const vip = isVip(seat, L);
  if (vip && ticket !== 'vip') return fail(400, 'vip_seat');
  if (!vip && ticket === 'vip') return fail(400, 'not_vip_seat');
  if (!T[ticket].url) return fail(409, 'vip_unavailable');
  if (T[ticket].until && now > T[ticket].until) return fail(410, 'ticket_closed');
  if (st.seats[seat]) return fail(409, 'seat_taken');
  const active = Object.values(st.holds).filter((h) => h.status === 'held' && h.ipHash === ipHash).length;
  if (active >= maxPerIp) return fail(429, 'too_many_holds');
  const h = { seat, ticket, ipHash, createdAt: now, expiresAt: now + holdMs, status: 'held', payClicks: auto ? 1 : 0, auto, name: cleanName(name), ...(ref && { ref }) };
  if (auto) h.payClickedAt = now;
  st.holds[holdId] = h;
  st.seats[seat] = { holdId, status: 'held' };
  return { status: 201, hold: holdView(holdId, h, T) };
}

export function release(st, holdId, now) {
  const h = st.holds[holdId];
  if (!h) return fail(404, 'unknown_hold');
  if (h.status === 'sold') return fail(409, 'already_paid');
  if (h.status === 'held') {
    h.status = 'released';
    h.endedAt = now;
    if (st.seats[h.seat]?.holdId === holdId) delete st.seats[h.seat];
  }
  return { status: 200, hold: h };
}

/** The person clicked "Pay" (and went to the Stripe link of their ticket). Nothing is sent to Stripe. */
export function payClicked(st, holdId, now) {
  const h = st.holds[holdId];
  if (!h) return fail(404, 'unknown_hold');
  if (h.status === 'held') {
    h.payClicks = (h.payClicks ?? 0) + 1;
    h.payClickedAt = now;
  }
  return { status: 200 };
}

/** An organiser saw the payment: the seat is sold (held seats, or a lapsed hold whose seat is still free). */
export function adminConfirm(st, seat, holdId, now) {
  const owner = st.seats[seat];
  const id = holdId ?? owner?.holdId; // the reservation the organiser clicked, else whoever has the seat
  const h = id && st.holds[id];
  if (!h || h.seat !== seat) return fail(404, 'no_hold_for_seat');
  if (owner && owner.holdId !== id) return fail(409, 'seat_taken');
  st.seats[seat] = { holdId: id, status: 'sold' };
  Object.assign(h, { status: 'sold', confirmedAt: now });
  return { status: 200 };
}

/** An organiser gives a free seat to someone by name (e.g. a speaker): sold at once, never lapses. */
export function adminAssign(st, { seat, name, ticket = 'speaker', holdId, showName = true }, L, now) {
  if (!validSeat(seat, L)) return fail(400, 'invalid_seat');
  if (!['speaker', 'guest', 'reserved'].includes(ticket)) return fail(400, 'invalid_ticket');
  // "reserved": held back from sale by the organisers; its name (optional, e.g. a guest still to pay) is for the
  // organisers only. Free it again with adminRelease. A guest's name is public unless showName is false.
  const n = cleanName(name);
  if (!n && ticket !== 'reserved') return fail(400, 'name_required');
  if (st.seats[seat]) return fail(409, 'seat_taken');
  const hideName = !!n && (ticket === 'reserved' || showName === false);
  st.holds[holdId] = { seat, ticket, ...(n && { name: n }), ...(hideName && { hideName: true }), createdAt: now, expiresAt: now, status: 'sold', payClicks: 0, assigned: true, confirmedAt: now };
  st.seats[seat] = { holdId, status: 'sold' };
  return { status: 200 };
}

/** Free a seat by hand (organisers only), e.g. after a refund. */
export function adminRelease(st, seat, now) {
  const owner = st.seats[seat];
  if (!owner) return fail(404, 'seat_free');
  const h = st.holds[owner.holdId];
  if (h) Object.assign(h, { status: 'released', endedAt: now });
  delete st.seats[seat];
  return { status: 200 };
}

/** Everything, for the organisers: every hold (newest first) with the ticket chosen. */
export function adminView(st, L, T) {
  const iso = (t) => (t ? new Date(t).toISOString() : null);
  const holds = Object.entries(st.holds)
    .sort((a, b) => b[1].createdAt - a[1].createdAt)
    .map(([id, h]) => ({
      holdId: id,
      seat: h.seat,
      vip: isVip(h.seat, L),
      auto: !!h.auto,
      assigned: !!h.assigned,
      name: h.name ?? null,
      ticket: h.ticket,
      price: T[h.ticket]?.price ?? null,
      status: h.status,
      reservedAt: iso(h.createdAt),
      expiresAt: h.status === 'held' ? iso(h.expiresAt) : null,
      payClicks: h.payClicks ?? 0,
      payClickedAt: iso(h.payClickedAt),
      confirmedAt: iso(h.confirmedAt),
      paidViaStripe: !!h.paidSession,
    }));
  const payments = Object.entries(st.payments ?? {})
    .sort((a, b) => b[1].at - a[1].at)
    .map(([sessionId, p]) => ({ sessionId, ...p, at: iso(p.at), price: T[p.ticket]?.price ?? null }));
  const taken = Object.values(st.seats);
  return { payments, counts: { held: taken.filter((x) => x.status === 'held').length, sold: taken.filter((x) => x.status === 'sold').length, total: seatIds(L).length }, holds };
}
