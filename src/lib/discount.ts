import { useEffect, useState } from 'react';
import { event } from '../data/event';
import { LANG } from '../i18n/lang';
import { t } from '../i18n/ui';

/** End of the citizen and e-resident prices (event.registration.discountUntil). */
export const discountEnds = Date.parse(event.registration.discountUntil);

/** "until Monday 14 December" / "12月14日星期一前有效", in Prague time. */
export const discountNote = t.registration.until(
  new Date(discountEnds).toLocaleDateString(LANG === 'zh' ? 'zh-CN' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Prague' }),
);

/**
 * Whether the discounted tickets are still offered. The prerendered page always shows them (with
 * the deadline); once the page runs in the browser, they disappear after the deadline.
 */
export function useDiscountOpen() {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const check = () => setOpen(Date.now() <= discountEnds);
    check();
    const id = setInterval(check, 60_000);
    return () => clearInterval(id);
  }, []);
  return open;
}
