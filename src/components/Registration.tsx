import { event } from '../data/event';
import { t } from '../i18n/ui';
import { externalLinkProps, formatPrice, rsvpMailto } from '../lib/event-helpers';
import { NewTab } from './Arrow';
import { Star } from './Ornaments';
import { seatingActive, TicketActions } from './Seating';
import { discountNote, useDiscountOpen } from '../lib/discount';

/**
 * Tickets & registration card. Deliberately has no form: no personal data is
 * collected on this site (the optional seat plan keeps only a random hold code, see Seating.tsx). Registration runs by e-mail (`registration.email`,
 * a pre-filled message) or on an authorised page (`registration.url`).
 */
export function Registration() {
  const r = event.registration;
  const discountOpen = useDiscountOpen();
  const mailto = rsvpMailto();
  const open = r.status === 'open' && (r.ticketLinks.length > 0 || !!mailto || !!r.url);
  return (
    <aside className={`reg-card reveal${seatingActive() ? ' reg-card--seating' : ''}`} id="register" aria-labelledby="reg-title">
      <p className="eyebrow">{t.registration.eyebrow}</p>
      {open ? (
        <>
          <h3 id="reg-title">{t.registration.reserve}</h3>
          <ul className="tickets" aria-label={t.registration.prices}>
            {r.tickets.filter((t) => discountOpen || !t.discount).map((t) => (
              <li key={t.group}>
                <span className="ticket-group">
                  {t.group}
                  {t.discount && <small className="ticket-until">{discountNote}</small>}
                </span>
                <span className="ticket-dots" aria-hidden="true" />
                <span className={`ticket-price${t.price === 0 ? ' ticket-price--free' : ''}`}>{formatPrice(t.price)}</span>
              </li>
            ))}
          </ul>
          <p>{r.instructions}</p>
          <TicketActions />
          {mailto ? (
            <p className="reg-address">
              {t.registration.questions} <a href={mailto}>{r.email}</a>
            </p>
          ) : r.url ? (
            <a className="btn btn-ivory btn-sm reg-btn" href={r.url} {...externalLinkProps}>
              {r.openLabel}
              <NewTab />
            </a>
          ) : null}
          <p className="reg-fine">
            <Star /> {t.registration.fine}
          </p>
          {seatingActive() && <p className="reg-fine reg-fine--small">{t.seating.privacy}</p>}
        </>
      ) : r.status === 'closed' ? (
        <>
          <h3 id="reg-title">{t.registration.closedTitle}</h3>
          <p>{t.registration.closedText(event.name)}</p>
        </>
      ) : (
        <>
          <h3 id="reg-title">{t.registration.soonTitle}</h3>
          <p>{t.registration.soonText}</p>
          <p className="reg-fine" role="status">
            <Star /> {t.registration.soonFine}
          </p>
          {r.updatesUrl && (
            <a className="btn btn-ivory btn-sm" href={r.updatesUrl} {...externalLinkProps}>
              {r.updatesLabel}
              <NewTab />
            </a>
          )}
        </>
      )}
    </aside>
  );
}
