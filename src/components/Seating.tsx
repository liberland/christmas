import { useCallback, useEffect, useState } from 'react';
import { event } from '../data/event';
import { LANG_TAG, LANG } from '../i18n/lang';
import { t } from '../i18n/ui';
import { discountNote, useDiscountOpen } from '../lib/discount';
import { autoHold, createHold, getHold, getSeats, notePayClick, releaseHold, saveHoldId, savedHoldId, SEATING_API, SeatingError, type Hold, type Seat, type SeatMap, type TicketKey } from '../lib/seating';

const s = t.seating;

/**
 * The three Stripe buttons, unchanged: they always open the ticket's link. With the seating
 * service on, `onBuy` also reserves a random free seat in the background (see TicketActions).
 */
type TicketLink = (typeof event.registration.ticketLinks)[number];

/** The ticket links still on sale: citizen and e-resident prices end at registration.discountUntil. */
function useTicketLinks() {
  const open = useDiscountOpen();
  return event.registration.ticketLinks.filter((tl) => open || !tl.discount);
}

function LinkLabel({ tl }: { tl: TicketLink }) {
  return (
    <span className="btn-stack">
      {tl.label}
      {tl.discount && <small className="btn-note">{discountNote}</small>}
    </span>
  );
}

function PlainTickets({ onBuy }: { onBuy?: (key: TicketKey) => void }) {
  const links = useTicketLinks();
  if (!links.length) return null;
  return (
    <div className="ticket-options">
      {links.map((tl) => (
        <a key={tl.url} href={tl.url} target="_blank" rel="noopener noreferrer" className="btn btn-gold" onClick={onBuy && (() => onBuy(tl.key))}>
          <LinkLabel tl={tl} />
        </a>
      ))}
    </div>
  );
}

function ticketLabel(key: TicketKey) {
  if (key === 'vip') return event.seating.vipLabel;
  return event.registration.ticketLinks.find((tl) => tl.key === key)?.label ?? key;
}

function errorText(e: unknown) {
  const code = e instanceof SeatingError ? e.message : 'generic';
  return s.errors[code] ?? s.errors.generic;
}

/** "Seat A1 · Vít Jedlička (speaker)" / "Seat C2 · Reserved". */
function who(seat: Seat) {
  const state = seat.speaker ? s.speaker : s.legend[seat.state];
  return seat.name ? s.takenBy(seat.id, seat.name, state) : s.seat(seat.id, state);
}

function SeatPlan({ map, selected, mine, onPick, disabled }: { map: SeatMap; selected: string | null; mine: string | null; onPick: (id: string) => void; disabled: boolean }) {
  const { rows, cols, aisleAfter } = map.layout;
  const [info, setInfo] = useState<string | null>(null);
  const infoSeat = map.seats.find((x) => x.id === info && x.state !== 'free');
  const byRow = Array.from({ length: rows }, (_, r) => map.seats.slice(r * cols, r * cols + cols));
  const taken = map.counts.held + map.counts.sold;
  return (
    <div className="seating">
      <p className="seating-title">{s.title}</p>
      <p className="seating-intro">{s.intro(map.holdHours)}</p>
      <div className="seatmap" role="group" aria-label={s.mapLabel} style={{ ['--left' as string]: aisleAfter, ['--right' as string]: cols - aisleAfter }}>
        <div className="seatmap-stage">{s.stage}</div>
        {byRow.map((row, r) => {
          const letter = String.fromCharCode(65 + r);
          return (
            <div className="seatmap-row" key={letter}>
              <span className="seatmap-letter" aria-hidden="true">{letter}</span>
              {row.map((seat, c) => {
                const isMine = seat.id === mine;
                const vipClosed = seat.vip && !map.vip.available;
                const taken = seat.state !== 'free';
                const state = isMine ? s.legend.mine : !taken ? (seat.vip ? (vipClosed ? s.vipSoon : s.legend.vip) : s.legend.free) : s.legend[seat.state];
                const label = taken && !isMine ? who(seat) : s.seat(seat.id, state);
                const cls = ['seat', `seat--${seat.state}`, seat.vip && 'seat--vip', seat.speaker && 'seat--speaker', seat.id === selected && 'is-selected', isMine && 'is-mine'].filter(Boolean).join(' ');
                return (
                  <span key={seat.id} className="seat-cell" style={{ gridColumn: c < aisleAfter ? c + 2 : c + 3 }}>
                    {taken ? (
                      // taken seats stay focusable and tappable, so phones can see who has them
                      <button
                        type="button"
                        className={cls}
                        aria-disabled="true"
                        aria-label={label}
                        title={label}
                        onMouseEnter={() => setInfo(seat.id)}
                        onFocus={() => setInfo(seat.id)}
                        onClick={() => setInfo(seat.id)}
                      />
                    ) : (
                      <button
                        type="button"
                        className={cls}
                        disabled={disabled || vipClosed}
                        aria-pressed={seat.id === selected}
                        aria-label={label}
                        title={label}
                        onMouseEnter={() => setInfo(null)}
                        onClick={() => onPick(seat.id)}
                      />
                    )}
                  </span>
                );
              })}
              <span className="seatmap-letter" aria-hidden="true" style={{ gridColumn: cols + 3 }}>{letter}</span>
            </div>
          );
        })}
      </div>
      <ul className="seat-legend">
        <li><i className="seat seat--free" />{s.legend.free}</li>
        <li><i className="seat seat--free seat--vip" />{s.legend.vip}{map.vip.available ? ` · ${event.seating.vipLabel.split('—').pop()?.trim()}` : ''}</li>
        <li><i className="seat seat--held" />{s.legend.held}</li>
        <li><i className="seat seat--sold" />{s.legend.sold}</li>
        {map.seats.some((x) => x.speaker) && (
          <li><i className="seat seat--sold seat--speaker" />{s.speaker}</li>
        )}
      </ul>
      <p className="seating-count" aria-live="polite">{s.taken(taken, map.counts.total)}</p>
      <p className="seat-info" aria-live="polite">{infoSeat ? who(infoSeat) : taken ? s.infoHint : ''}</p>
    </div>
  );
}

/**
 * Ticket area of the registration card. Without a seating service (or if it cannot be
 * reached) it shows the plain Stripe buttons. With one, people can pick a chair first:
 * the seat is held for 24 h, and the buttons change to "Pay" / "Give up reservation".
 */
export function TicketActions() {
  const [map, setMap] = useState<SeatMap | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [hold, setHold] = useState<Hold | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [name, setName] = useState('');
  const links = useTicketLinks();

  const refresh = useCallback(async () => {
    try {
      setMap(await getSeats());
    } catch {
      /* keep the last map; with none, the plain buttons stay */
    }
  }, []);

  useEffect(() => {
    if (!SEATING_API) return;
    refresh();
    const saved = savedHoldId();
    if (saved)
      getHold(saved)
        .then((h) => {
          if (h.status === 'held' || h.status === 'sold') setHold(h);
          else {
            saveHoldId(null);
            if (h.status === 'expired') setMessage(s.expired(h.seat));
          }
        })
        .catch((e) => e instanceof SeatingError && e.message === 'unknown_hold' && saveHoldId(null));
    const iv = window.setInterval(refresh, 30000);
    return () => window.clearInterval(iv);
  }, [refresh]);

  // While a hold is waiting for payment, check it now and then (and when the tab is focused again).
  const heldId = hold?.status === 'held' ? hold.holdId : null;
  useEffect(() => {
    if (!heldId) return;
    const check = async () => {
      try {
        const h = await getHold(heldId);
        if (h.status === 'held' || h.status === 'sold') setHold(h);
        else {
          saveHoldId(null);
          setHold(null);
          if (h.status === 'expired') setMessage(s.expired(h.seat));
        }
        if (h.status !== 'held') refresh();
      } catch {
        /* try again on the next tick */
      }
    };
    const iv = window.setInterval(check, 15000);
    window.addEventListener('focus', check);
    return () => {
      window.clearInterval(iv);
      window.removeEventListener('focus', check);
    };
  }, [heldId, refresh]);

  if (!map) return <PlainTickets />;

  const reserve = async (ticket: TicketKey) => {
    if (!selected) return;
    setBusy(true);
    setMessage(null);
    try {
      const h = await createHold(selected, ticket, name);
      saveHoldId(h.holdId);
      setHold(h);
      setSelected(null);
    } catch (e) {
      setMessage(errorText(e));
      setSelected(null);
    } finally {
      setBusy(false);
      refresh();
    }
  };

  // Bought without choosing a seat: the Stripe link opens as always; a random free seat is reserved behind the scenes.
  const buyWithoutSeat = (ticket: TicketKey) => {
    autoHold(ticket)
      .then((h) => {
        saveHoldId(h.holdId);
        setHold(h);
      })
      .catch(() => {
        /* no seat left, or the service is down: the ticket purchase itself is unaffected */
      })
      .finally(refresh);
  };

  const giveUp = async () => {
    if (!hold) return;
    setBusy(true);
    try {
      await releaseHold(hold.holdId);
      saveHoldId(null);
      setHold(null);
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const plan = <SeatPlan map={map} selected={selected} mine={hold?.seat ?? null} disabled={busy || !!hold} onPick={(id) => { setMessage(null); setSelected(id === selected ? null : id); }} />;

  if (hold?.status === 'sold') {
    return (
      <>
        {plan}
        <div className="seat-hold seat-hold--done" role="status">
          <p className="seat-hold-title">{s.confirmed(hold.seat)}</p>
          <p>{s.confirmedText}</p>
        </div>
        <button type="button" className="btn btn-ivory btn-sm reg-btn" onClick={() => { saveHoldId(null); setHold(null); }}>
          {s.another}
        </button>
      </>
    );
  }

  if (hold?.status === 'held') {
    const until = new Date(hold.expiresAt).toLocaleString(LANG_TAG[LANG], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return (
      <>
        {plan}
        <div className="seat-hold" role="status">
          <p className="seat-hold-title">{hold.auto ? s.assigned(hold.seat) : s.held(hold.seat)}</p>
          <p>{s.heldUntil(until)}</p>
        </div>
        <div className="ticket-options">
          {hold.payUrl && (
            <a className="btn btn-gold" href={hold.payUrl} target="_blank" rel="noopener noreferrer" onClick={() => notePayClick(hold.holdId)}>
              {s.pay}: {ticketLabel(hold.ticket)}
            </a>
          )}
          <button type="button" className="btn btn-ivory" onClick={giveUp} disabled={busy}>
            {s.giveUp}
          </button>
        </div>
        <p className="seating-note">{s.waiting}</p>
      </>
    );
  }

  const selectedSeat = map.seats.find((x) => x.id === selected);
  return (
    <>
      {plan}
      {message && <p className="seating-msg" role="alert">{message}</p>}
      {selectedSeat ? (
        <>
          <p className="seating-note">
            {selectedSeat.vip ? s.selectedVip(selectedSeat.id) : s.selected(selectedSeat.id)}{' '}
            <button type="button" className="link-btn" onClick={() => setSelected(null)}>
              {s.clear}
            </button>
          </p>
          <label className="seat-name">
            <span>{s.nameLabel}</span>
            <input type="text" value={name} maxLength={40} autoComplete="name" placeholder={s.namePlaceholder} onChange={(e) => setName(e.target.value)} />
            <small>{s.nameHint}</small>
          </label>
          <div className="ticket-options">
            {selectedSeat.vip ? (
              <button type="button" className="btn btn-gold" disabled={busy} onClick={() => reserve('vip')}>
                {busy ? s.holding : event.seating.vipLabel}
              </button>
            ) : (
              links.map((tl) => (
                <button key={tl.key} type="button" className="btn btn-gold" disabled={busy} onClick={() => reserve(tl.key)}>
                  {busy ? s.holding : <LinkLabel tl={tl} />}
                </button>
              ))
            )}
          </div>
        </>
      ) : (
        <>
          <p className="seating-note">{s.noSeat}</p>
          <PlainTickets onBuy={buyWithoutSeat} />
        </>
      )}
    </>
  );
}

export const seatingActive = () => !!SEATING_API;
