// End-to-end checks against the production build (run `npm run build` first).
// Uses Playwright with Chromium. Install once with `npm i -D playwright && npx playwright install chromium`
// if it is not already available on the machine.
//
//   npm test                 → checks only
//   npm test -- --shots      → also writes full-page screenshots to tests/screenshots/
import { createRequire } from 'node:module';
import { mkdir, access } from 'node:fs/promises';
import { preview, createServer } from 'vite';
import { handle as seatingApi } from '../worker/src/api.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const WIDTHS = [320, 375, 390, 768, 1024, 1200, 1280, 1366, 1440, 1920, 2560];
const SHOTS = process.argv.includes('--shots');
const failures = [];
const check = (ok, msg) => {
  if (!ok) failures.push(msg);
  console.log(`${ok ? '  ok ' : 'FAIL '} ${msg}`);
};

const server = await preview({ preview: { port: 4179, strictPort: true }, logLevel: 'silent' });
const url = 'http://localhost:4179/christmas/';
const browser = await chromium.launch();

// The built page talks to the live seating service (event.seating.apiUrl). Tests never touch it:
// every browser context here gets the real service code (worker/) on an in-memory store instead.
const SEAT_API = (process.env.SEAT_API_URL || 'https://christmas-seating.justice-552.workers.dev').replace(/\/+$/, '');
const seatEnvProd = { ALLOWED_ORIGINS: 'http://localhost:4179', ADMIN_TOKEN: 'admin-token-0123456789' };
const prodMem = new Map();
const prodStorage = { get: async (k) => structuredClone(prodMem.get(k)), put: async (k, v) => void prodMem.set(k, structuredClone(v)) };
const serveProdSeats = async (route) => {
  const r = route.request();
  const req = new Request(r.url(), { method: r.method(), headers: { ...r.headers(), 'cf-connecting-ip': '10.1.1.1' }, body: r.postData() ?? undefined });
  const res = await seatingApi(req, seatEnvProd, prodStorage);
  await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
};
const newContext = browser.newContext.bind(browser);
browser.newContext = async (opts) => {
  const c = await newContext(opts);
  await c.route(`${SEAT_API}/**`, serveProdSeats);
  return c;
};
browser.newPage = async (opts) => (await browser.newContext(opts)).newPage();

/** Scroll through the page so lazy images and reveals load. */
async function scrollThrough(p) {
  const h = await p.evaluate(() => document.body.scrollHeight);
  for (let y = 0; y < h; y += 600) {
    await p.evaluate((v) => window.scrollTo(0, v), y);
    await p.waitForTimeout(30);
  }
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.waitForLoadState('networkidle');
}

try {
  /* ---------- production build never ships uncleared hotel photographs ---------- */
  check(await access('dist/_reference').then(() => false, () => true), 'dist/ contains no _reference folder');

  /* ---------- no-JS: the prerendered HTML carries the content ---------- */
  {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const p = await ctx.newPage();
    await p.goto(url);
    check((await p.locator('h1').count()) === 1, 'prerendered HTML has exactly one h1 without JavaScript');
    check((await p.locator('body').textContent()).includes('Friday, 18 December 2026'), 'date is in the static HTML');
    await ctx.close();
  }

  /* ---------- metadata & integrity ---------- */
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  const bad = [];
  const requested = [];
  page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.url()}`));
  page.on('request', (r) => requested.push(r.url()));
  await page.goto(url, { waitUntil: 'networkidle' });

  check(/Liberland Grand Christmas Gala 2026/.test(await page.title()), 'title names the event');
  for (const sel of ['meta[name=description]', 'meta[property="og:image"]', 'meta[property="og:title"]', 'meta[name="twitter:card"]', 'link[rel=canonical]'])
    check((await page.locator(sel).count()) === 1, `head has ${sel}`);
  const robots = await page.locator('meta[name=robots]').getAttribute('content');
  check(robots === 'noindex, nofollow', `test preview is noindex (robots="${robots}")`);
  const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((t) => JSON.parse(t));
  const ev = ld.find((x) => x['@type'] === 'Event');
  check(ev?.startDate === '2026-12-18T15:00:00+01:00', `Event structured data starts Friday 18 Dec 2026, 15:00 (${ev?.startDate})`);
  check(ev?.location?.name === 'Le Palais Art Hotel Prague', 'Event structured data names Le Palais');

  const text = await page.locator('body').textContent();
  const html = await page.content();
  check(!/19 Dec(ember)? 2026|Saturday|2026-12-19/i.test(html), 'no trace of the old date (19 December 2026 / Saturday)');
  check(/Friday, 18 December 2026/.test(text), 'Friday, 18 December 2026 is shown');
  for (const t of ['15:00', '17:00', 'Constitutional Convention', 'Press Conference', 'Grand Christmas Gala'])
    check(text.includes(t), `programme includes "${t}"`);
  check(text.includes('subject to final programme confirmation'), 'schedule is marked as planned');
  check(/18:30\s*Grand Christmas Gala/.test(text.replace(/\s+/g, ' ')) && text.includes('Christmas gala at 18:30'), 'the gala starts at 18:30 (programme + summary)');
  check(/already EVM-compatible/.test(text) && /planned next generation/.test(text), 'V2 is planned; the existing chain is EVM-compatible');
  check(/18 December 2026 · 15:00/.test(await page.$eval('.hero-eyebrow', (e) => e.textContent)) && /from 15:00/.test(await page.$eval('.hero-details', (e) => e.textContent)), 'hero shows the 15:00 start');
  check((await page.$eval('#faces-title', (e) => e.textContent)) === 'How will AI change the face of state?', 'speakers section asks: How will AI change the face of state?');
  const speakers = await page.$$eval('.speaker h3', (hs) => hs.map((h) => h.textContent));
  check(speakers.join() === 'Vít Jedlička,Daniel Vávra,Karel Janeček,Vojtěch Roček,Martin Groch,Jan Schlüter,Balázs Magyar,Katherine Tosi,Libor Vondráček,Frauke & Rolland', `confirmed speakers: ${speakers.join(', ')}`);
  check(/Old Structures Rewritten by AI/.test(text) && /David nuclear reactor/.test(text) && /Gornja Siga digital archive/.test(text) && /new generation of the Liberland Blockchain/.test(text) && /Liberland Academy at Liberland Ark Village/.test(text) && /Libertarian parties abroad/.test(text) && /AIM 271/.test(text) && /Reimagining the State in the Age of AI/.test(text) && /Ministry of Peace and Love of Liberland/.test(text), 'speakers show their talks');
  check(!/Gorja Siga|Christmas\.ll\.land gathering/i.test(text), 'copy corrections hold (Gornja Siga; the event is the Grand Christmas Gala)');
  const faces = await page.$$eval('.face h3', (hs) => hs.map((h) => h.textContent));
  check(faces.join() === 'David Kretz', `only confirmed guests listed besides the speakers (${faces.join(', ')})`);
  check(!/Roger Ver/.test(html), 'Roger Ver appears nowhere on the page');
  check((await page.locator('.face-status').count()) === (await page.locator('.face-status--confirmed').count()), 'every other personality listed is a confirmed guest');
  check(/AI and the state/.test(text), 'programme has the AI theme');
  check((await page.locator('input, textarea, select, form').count()) === 0, 'no form collects personal data');
  const tix = await page.$$eval('#register .ticket-options a', (as) => as.map((a) => [a.textContent.trim(), a.href, a.target, a.rel].join(' ')));
  check(tix.length === 3 && /^General Admission — \$100 https:\/\/buy\.stripe\.com\/14A28q5fgdOb0B07d6a3u0a _blank noopener noreferrer$/.test(tix[0]) && /^E-Resident Ticket — \$50until Monday 14 December https:\/\/buy\.stripe\.com\/eVq28qePQ5hF5Vk2WQa3u0c/.test(tix[1]) && /^Citizen Ticket — Freeuntil Monday 14 December https:\/\/buy\.stripe\.com\/28EcN47no4dB1F4692a3u0b/.test(tix[2]), `three Stripe ticket buttons (${tix.join(' | ')})`);
  const rsvp = await page.locator('#register .reg-address a').getAttribute('href');
  check(/^mailto:rsvp@liberland\.org\?subject=/.test(rsvp ?? ''), `RSVP link opens a pre-filled e-mail to rsvp@liberland.org (${(rsvp ?? '').slice(0, 40)}…)`);
  check(/citizen of Liberland \/ e-resident \/ member of the public/.test(decodeURIComponent(rsvp ?? '')), 'RSVP e-mail asks citizen / e-resident / public');
  const prices = await page.$$eval('.tickets li', (ls) => ls.map((l) => l.textContent.replace(/\s+/g, ' ').trim()));
  check(prices.join('|') === 'Citizens of Liberlanduntil Monday 14 DecemberFree|E-residentsuntil Monday 14 December50 USD|General public100 USD', `ticket prices, discounts until Monday: ${prices.join(' | ')}`);
  {
    // After the deadline (Monday 14 December, end of day, Prague) only the general ticket is offered.
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.clock.install({ time: new Date('2026-12-15T00:00:30+01:00') });
    const late = await ctx.newPage();
    await late.goto(url, { waitUntil: 'networkidle' });
    await late.waitForFunction(() => document.querySelectorAll('.tickets li').length === 1);
    const lateTix = await late.$$eval('#register .ticket-options a', (as) => as.map((a) => a.textContent.trim()));
    const latePrices = await late.$$eval('.tickets li', (ls) => ls.map((l) => l.textContent.replace(/\s+/g, ' ').trim()));
    check(lateTix.join('|') === 'General Admission — $100' && latePrices.join('|') === 'General public100 USD', `after Monday only General is offered (${lateTix.join(' | ')}; ${latePrices.join(' | ')})`);
    await ctx.close();
  }
  check(ev?.offers?.length === 3 && ev.offers.map((o) => o.price).join() === '0,50,100', 'Event structured data lists the three ticket prices');
  check(!text.includes('Reference image'), 'production build shows no reference-image tags');

  const galleryLink = await page.locator('.venue-tour a[href="https://www.lepalaishotel.eu/gallery/"]').count();
  check(galleryLink === 1 && !/Photographs of Le Palais to follow/.test(text), 'venue invites visitors into the hotel’s own gallery');

  /* ---------- links, images, headings ---------- */
  const anchors = await page.$$eval('a[href^="#"]', (as) => as.map((a) => a.getAttribute('href')));
  for (const h of new Set(anchors)) check((await page.locator(h).count()) === 1, `anchor ${h} has a target`);
  const ext = await page.$$eval('a[target=_blank]', (as) => as.filter((a) => !/noopener/.test(a.rel)).length);
  check(ext === 0, 'every new-tab link has rel=noopener');
  const empty = await page.$$eval('a, button', (els) => els.filter((e) => !e.textContent.trim() && !e.getAttribute('aria-label')).length);
  check(empty === 0, 'every link and button has an accessible name');
  const headings = await page.$$eval('h1,h2,h3,h4', (hs) => hs.map((h) => +h.tagName[1]));
  check(headings.every((l, i) => i === 0 || l <= headings[i - 1] + 1), `heading levels never skip (${headings.join(' ')})`);
  const noAlt = await page.$$eval('img', (is) => is.filter((i) => !i.hasAttribute('alt')).length);
  check(noAlt === 0, 'every image has an alt attribute');

  await scrollThrough(page);
  const broken = await page.$$eval('img', (is) => is.filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src));
  check(broken.length === 0, `all images load ${broken.join(' ')}`);
  check(bad.length === 0, `no failed requests ${bad.join(' ')}`);
  check(!requested.some((u) => u.includes('_reference')), 'no request for reference images');
  const external = requested.filter((n) => !n.startsWith('http://localhost') && !n.startsWith('data:') && !n.startsWith(SEAT_API));
  check(external.length === 0, `no third-party requests ${external.join(' ')}`);
  const revealed = await page.$$eval('.reveal', (els) => els.every((e) => e.classList.contains('is-in')));
  check(revealed, 'every reveal element became visible after scrolling');

  /* ---------- keyboard ---------- */
  await page.keyboard.press('Tab');
  check((await page.evaluate(() => document.activeElement?.className)) === 'skip-link', 'first Tab reaches the skip link');

  /* ---------- last year's film ---------- */
  check((await page.locator('#last-christmas video').count()) === 0, 'the 2025 film is not loaded until someone presses play');
  check(!requested.some((u) => u.endsWith('.mp4')), 'no video bytes are requested on page load');
  const film = await page.request.head(url + 'media/gala-2025/film.mp4');
  check(film.ok() && /video\/mp4/.test(film.headers()['content-type'] ?? ''), `film.mp4 is served as video/mp4 (${film.status()})`);
  await page.locator('#last-christmas .cinema-play').click();
  await page.waitForTimeout(2500);
  const playback = await page.$eval('#last-christmas video', (v) => ({ t: v.currentTime, paused: v.paused, controls: v.controls }));
  check(playback.t > 0.5 && !playback.paused && playback.controls, `pressing play starts the film with controls (t=${playback.t.toFixed(1)}s)`);
  check(/Honours & passports/.test(text) && /19 December 2025/.test(text), 'last year’s highlights are shown');
  check(!/Hoppe|Kinsella|Fusillo|Vondráček/.test((await page.locator('#last-christmas').innerHTML())), 'no named guests from last year (in the Christmas 2025 section)');

  /* ---------- responsive ---------- */
  for (const w of WIDTHS) {
    const p = await browser.newPage({ viewport: { width: w, height: 900 } });
    await p.goto(url, { waitUntil: 'networkidle' });
    const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(over <= 0, `${w}px: no horizontal overflow (${over}px)`);
    const clipped = await p.$$eval('.btn', (bs) => bs.filter((b) => b.offsetParent && b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent.trim()));
    check(clipped.length === 0, `${w}px: no clipped button labels ${clipped.join(', ')}`);
    // .gala clips overflow, so also check that nothing in the header or hero is cut off
    const cut = await p.$$eval('.nav a, .nav button, .hero-inner > *', (els) =>
      els.filter((e) => e.offsetParent && (e.getBoundingClientRect().right > window.innerWidth + 0.5 || e.getBoundingClientRect().left < -0.5)).map((e) => e.textContent.trim().slice(0, 24)),
    );
    check(cut.length === 0, `${w}px: header and hero fit the viewport ${cut.join(', ')}`);
    const wrapped = await p.$$eval('.nav-primary a', (as) => as.filter((a) => a.offsetParent && a.getBoundingClientRect().height > 40).map((a) => a.textContent));
    check(wrapped.length === 0, `${w}px: nav links stay on one line ${wrapped.join(', ')}`);
    const titleFits = await p.$eval('.hero-grand', (e) => e.scrollWidth <= e.clientWidth + 1);
    check(titleFits, `${w}px: hero title fits`);
    const small = await p.$$eval('.btn, .menu-btn, .nav-primary a, .tile-btn', (bs) =>
      bs.filter((b) => b.offsetParent && b.getBoundingClientRect().height < 24).map((b) => b.textContent.trim()),
    );
    check(small.length === 0, `${w}px: touch targets are at least 24px tall ${small.join(', ')}`);
    if (w <= 1180) {
      const btn = p.locator('.menu-btn');
      check(await btn.isVisible(), `${w}px: menu button visible`);
      await btn.click();
      check((await btn.getAttribute('aria-expanded')) === 'true', `${w}px: menu opens (aria-expanded)`);
      await p.keyboard.press('Escape');
      check((await p.locator('#mobile-menu').count()) === 0, `${w}px: Escape closes the menu`);
    }
    if (SHOTS) {
      await mkdir('tests/screenshots', { recursive: true });
      await scrollThrough(p);
      await p.addStyleTag({ content: '*{animation:none!important;transition:none!important}.snowfall,.twinkles{display:none}.reveal{opacity:1!important;transform:none!important}' });
      await p.screenshot({ path: `tests/screenshots/${w}.png`, fullPage: true });
    }
    await p.close();
  }

  /* ---------- snowfall stays white after a resize (phones resize while scrolling) ---------- */
  {
    const p = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await p.goto(url, { waitUntil: 'networkidle' });
    await p.setViewportSize({ width: 390, height: 844 });
    await p.waitForTimeout(700);
    const snow = await p.evaluate(() => {
      const c = document.querySelector('.snowfall');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let painted = 0, dark = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 40) { painted++; if (d[i] < 128) dark++; }
      return { painted, dark };
    });
    check(snow.painted > 0 && snow.dark === 0, `snowflakes stay white after a resize (${snow.painted} px drawn, ${snow.dark} dark)`);
    await p.close();
  }

  /* ---------- reduced motion ---------- */
  {
    const p = await browser.newPage({ reducedMotion: 'reduce' });
    await p.goto(url, { waitUntil: 'networkidle' });
    const anim = await p.evaluate(() => getComputedStyle(document.querySelector('.hero-grand em')).animationName);
    check(anim === 'none', 'reduced motion stops the gold shimmer');
    check(!(await p.locator('.snowfall').isVisible()), 'reduced motion removes the snowfall');
    const reveal = await p.evaluate(() => getComputedStyle(document.querySelector('.reveal')).opacity);
    check(reveal === '1', 'reduced motion shows content without reveal animation');
    await p.close();
  }

  /* ---------- Simplified Chinese page (/zh/) ---------- */
  {
    const zhUrl = url + 'zh/';
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const zhErrors = [];
    const zhBad = [];
    p.on('console', (m) => m.type() === 'error' && zhErrors.push(m.text()));
    p.on('pageerror', (e) => zhErrors.push(e.message));
    p.on('response', (r) => r.status() >= 400 && zhBad.push(`${r.status()} ${r.url()}`));
    await p.goto(zhUrl, { waitUntil: 'networkidle' });
    check((await p.getAttribute('html', 'lang')) === 'zh-CN', 'zh: <html lang="zh-CN">');
    const h1 = (await p.locator('h1').textContent()) ?? '';
    check(h1.includes('利伯兰') && h1.includes('圣诞盛典'), `zh: Chinese headline (${h1.trim()})`);
    check(/^https:\/\/.+\/zh\/$/.test((await p.locator('link[rel=canonical]').getAttribute('href')) ?? ''), 'zh: canonical points to /zh/');
    check((await p.locator('link[rel=alternate][hreflang="en"]').count()) === 1 && (await p.locator('link[rel=alternate][hreflang="zh-Hans"]').count()) === 1, 'zh: hreflang alternates for en and zh-Hans');
    check(/og-image-zh\.jpg$/.test((await p.locator('meta[property="og:image"]').getAttribute('content')) ?? ''), 'zh: Chinese social image');
    const zhText = (await p.locator('body').textContent()) ?? '';
    check(zhText.includes('2026年12月18日（星期五）'), 'zh: date in Chinese format');
    const zhPrices = await p.$$eval('.tickets li', (ls) => ls.map((l) => l.textContent.replace(/\s+/g, '')));
    check(zhPrices.join('|') === '利伯兰公民12月14日星期一前有效免费|电子居民12月14日星期一前有效50美元|公众100美元', `zh: ticket prices (${zhPrices.join(' | ')})`);
    const zhMail = decodeURIComponent((await p.locator('#register .reg-address a').getAttribute('href')) ?? '');
    check(zhMail.startsWith('mailto:rsvp@liberland.org?subject=RSVP：') && zhMail.includes('利伯兰公民 citizen'), 'zh: RSVP e-mail pre-filled in Chinese (with English labels)');
    const leftovers = ['Discover the Gala', 'Reserve your place', 'Watch the film', 'The Faces of the Evening', 'Before you travel', 'Skip to content'].filter((x) => zhText.includes(x));
    check(leftovers.length === 0, `zh: no English interface text left ${leftovers.join(', ')}`);
    check((await p.locator('.lang-switch a[hreflang="en"]').getAttribute('href')) === new URL(url).pathname, 'zh: language switch links to the English page');
    await scrollThrough(p);
    const zhBroken = await p.$$eval('img', (is) => is.filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src));
    check(zhBroken.length === 0 && zhBad.length === 0, `zh: all images and files load ${[...zhBroken, ...zhBad].join(' ')}`);
    const font = await p.evaluate(() => document.fonts.check('400 40px "Noto Serif SC"', '圣诞'));
    check(font, 'zh: Noto Serif SC is available for the Chinese headings');
    check(zhErrors.length === 0, `zh: no console errors ${zhErrors.join(' | ')}`);
    await p.close();
    for (const w of [320, 390, 1024, 1440]) {
      const q = await browser.newPage({ viewport: { width: w, height: 900 } });
      await q.goto(zhUrl, { waitUntil: 'networkidle' });
      const over = await q.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const cut = await q.$$eval('.nav a, .nav button, .hero-inner > *', (els) =>
        els.filter((e) => e.offsetParent && (e.getBoundingClientRect().right > window.innerWidth + 0.5 || e.getBoundingClientRect().left < -0.5)).length,
      );
      check(over <= 0 && cut === 0, `zh ${w}px: no overflow, header and hero fit`);
      await q.close();
    }
  }

  /* ---------- visitors from China / Taiwan get the Chinese page ---------- */
  {
    const visit = async (opts, label, expectZh) => {
      const ctx = await browser.newContext(opts);
      const p = await ctx.newPage();
      await p.goto(url, { waitUntil: 'networkidle' });
      const landed = new URL(p.url()).pathname;
      check(landed.endsWith('/zh/') === expectZh, `${label} → ${landed}`);
      await ctx.close();
    };
    await visit({ timezoneId: 'Asia/Shanghai', locale: 'en-US' }, 'browser in mainland China (Asia/Shanghai)', true);
    await visit({ timezoneId: 'Asia/Taipei', locale: 'en-US' }, 'browser in Taiwan (Asia/Taipei)', true);
    await visit({ timezoneId: 'Asia/Hong_Kong', locale: 'en-GB' }, 'browser in Hong Kong', true);
    await visit({ timezoneId: 'Europe/Prague', locale: 'zh-CN' }, 'Chinese-language browser in Prague', true);
    await visit({ timezoneId: 'Europe/Prague', locale: 'en-GB' }, 'English browser in Prague stays on English', false);
    await visit({ timezoneId: 'Asia/Tokyo', locale: 'ja-JP' }, 'Japanese browser in Tokyo stays on English', false);

    // An explicit choice wins: someone in Shanghai who picks EN stays on English.
    const ctx = await browser.newContext({ timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
    const p = await ctx.newPage();
    await p.goto(url, { waitUntil: 'networkidle' });
    await p.locator('.lang-switch a[hreflang="en"]').click();
    await p.waitForLoadState('networkidle');
    await p.goto(url, { waitUntil: 'networkidle' });
    check(!new URL(p.url()).pathname.endsWith('/zh/'), 'choosing EN is remembered (no redirect back to Chinese)');
    await p.locator('.lang-switch a[hreflang="zh-CN"]').click();
    await p.waitForURL(/\/zh\/$/);
    check(new URL(p.url()).pathname.endsWith('/zh/'), '中文 switch opens the Chinese page');
    await ctx.close();
  }


  /* ---------- seat reservations: the page against the real seating service (worker/) ---------- */
  {
    check((await page.locator('#register .seatmap button.seat').count()) === 48 && (await page.locator('#register .ticket-options a').count()) === 3, 'built page: seat plan from the seating service, plus the plain ticket buttons');

    process.env.VITE_SEATING_API = 'https://seating.test';
    process.env.NODE_ENV = 'development'; // preview() above switched this process to production
    const dev = await createServer({ server: { port: 4180, strictPort: true }, logLevel: 'silent' });
    await dev.listen();
    const devUrl = 'http://localhost:4180/christmas/';
    const seatEnv = { ALLOWED_ORIGINS: 'http://localhost:4180', ADMIN_TOKEN: 'admin-token-0123456789', VIP_PAYMENT_URL: 'https://buy.stripe.com/test_vip' };
    const mem = new Map();
    const storage = { get: async (k) => structuredClone(mem.get(k)), put: async (k, v) => void mem.set(k, structuredClone(v)) };
    const serve = (ip) => async (route) => {
      const r = route.request();
      const req = new Request(r.url(), { method: r.method(), headers: { ...r.headers(), 'cf-connecting-ip': ip }, body: r.postData() ?? undefined });
      const res = await seatingApi(req, seatEnv, storage);
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
    };
    try {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.route('https://seating.test/**', serve('10.0.0.1'));
      await ctx.route('https://buy.stripe.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'stripe checkout (stub)' }));
      const p = await ctx.newPage();
      const seatErrors = [];
      p.on('pageerror', (e) => seatErrors.push(`${p.url()}: ${e.message.slice(0, 300)}`));
      await p.goto(devUrl, { waitUntil: 'networkidle' });
      await p.locator('.seatmap').waitFor();
      check((await p.locator('.seatmap button.seat').count()) === 48, 'seat plan has 6 × 8 = 48 chairs');
      check((await p.locator('.seatmap button.seat--vip').count()) === 8, 'second row (8 chairs) is VIP');
      check(/0 of 48 seats taken/.test(await p.locator('.seating-count').textContent()), 'occupancy is shown');

      const seat = (id) => p.locator(`.seatmap button[aria-label^="Seat ${id},"]`);
      await seat('C4').click();
      await p.locator('#register .ticket-options button', { hasText: 'General Admission' }).click();
      await p.locator('.seat-hold').waitFor();
      check(/Seat C4 is held for you/.test(await p.locator('.seat-hold').textContent()), 'choosing a ticket holds the seat');
      const pay = p.locator('#register .ticket-options a', { hasText: 'Pay' });
      const payHref = (await pay.getAttribute('href')) ?? '';
      check(/^https:\/\/buy\.stripe\.com\/14A28q5fgdOb0B07d6a3u0a\?client_reference_id=[0-9a-f]{32}$/.test(payHref ?? ''), `"Pay" opens the existing General link with the reservation's reference (${payHref})`);
      check((await p.locator('#register .ticket-options button', { hasText: 'Give up reservation' }).count()) === 1, 'held seat offers "Give up reservation"');
      check(/1 of 48 seats taken/.test(await p.locator('.seating-count').textContent()), 'held seat counts as taken');

      // someone else sees the chair as reserved
      const other = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await other.route('https://seating.test/**', serve('10.0.0.2'));
      const q = await other.newPage();
      await q.goto(devUrl, { waitUntil: 'networkidle' });
      await q.locator('.seatmap').waitFor();
      const c4 = q.locator('.seatmap button[aria-label^="Seat C4,"]');
      check((await c4.isDisabled()) && /seat--held/.test((await c4.getAttribute('class')) ?? ''), 'other visitors see the held chair as reserved');

      await p.locator('#register .ticket-options button', { hasText: 'Give up reservation' }).click();
      await p.locator('.seat-hold').waitFor({ state: 'detached' });
      const freed = await p.waitForFunction(() => document.querySelector('.seatmap button[aria-label^="Seat C4"]')?.getAttribute('aria-label') === 'Seat C4, Free', null, { timeout: 5000 }).then(() => true, () => false);
      check(freed && (await p.locator('#register .ticket-options a').count()) === 3, 'giving up frees the chair and restores the ticket buttons');

      // hold → Stripe pays → the page confirms by itself
      await seat('C5').click();
      await p.locator('#register .ticket-options button', { hasText: 'Citizen Ticket' }).click();
      await p.locator('.seat-hold').waitFor();
      const holdId = await p.evaluate(() => localStorage.getItem('gala-seat-hold'));
      const admin = (path, body) => seatingApi(new Request(`https://seating.test${path}`, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, headers: { Authorization: 'Bearer admin-token-0123456789', 'content-type': 'application/json' } }), seatEnv, storage).then((r) => r.json());
      const [popup] = await Promise.all([p.waitForEvent('popup'), p.locator('#register .ticket-options a', { hasText: 'Pay' }).click()]);
      check(popup.url().startsWith('https://buy.stripe.com/28EcN47no4dB1F4692a3u0b'), `"Pay" opens the existing Citizen link (${popup.url()})`);
      await popup.close();
      await p.waitForTimeout(300);
      const rec = (await admin('/admin/data')).holds.find((h) => h.holdId === holdId);
      check(rec?.ticket === 'citizen' && rec?.payClicks === 1, `the service remembers the ticket chosen and the "Pay" click (${JSON.stringify(rec && { ticket: rec.ticket, payClicks: rec.payClicks })})`);
      const conf = await admin('/admin/confirm', { seat: 'C5' });
      check(conf.confirmed === 'C5', 'organiser confirms the seat as paid');
      await p.evaluate(() => window.dispatchEvent(new Event('focus')));
      await p.locator('.seat-hold--done').waitFor();
      check(/Seat C5 is yours/.test(await p.locator('.seat-hold--done').textContent()), 'after the organiser confirms, the buyer’s page shows the seat as theirs');
      await p.reload({ waitUntil: 'networkidle' });
      await p.locator('.seat-hold--done').waitFor();
      check(true, 'confirmation survives a reload');
      await q.reload({ waitUntil: 'networkidle' });
      await q.locator('.seatmap').waitFor();
      check(/seat--sold/.test((await q.locator('.seatmap button[aria-label^="Seat C5,"]').getAttribute('class')) ?? ''), 'others see the paid chair as sold');

      // bought without choosing a seat: Stripe opens as always, a random free seat is reserved behind the scenes
      {
        const c2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        await c2.route('https://seating.test/**', serve('10.0.0.9'));
        await c2.route('https://buy.stripe.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'stripe checkout (stub)' }));
        const a = await c2.newPage();
        await a.goto(devUrl, { waitUntil: 'networkidle' });
        await a.locator('.seatmap').waitFor();
        const [pop] = await Promise.all([a.waitForEvent('popup'), a.locator('#register .ticket-options a', { hasText: 'E-Resident' }).click()]);
        check(pop.url() === 'https://buy.stripe.com/eVq28qePQ5hF5Vk2WQa3u0c', `no seat chosen: the E-Resident link opens unchanged (${pop.url()})`);
        await pop.close();
        await a.locator('.seat-hold').waitFor();
        const txt = (await a.locator('.seat-hold').textContent()) ?? '';
        const seatId = (txt.match(/seat ([AC-F][1-8])/) || [])[1];
        check(!!seatId, `a random non-VIP seat is reserved for them (${txt.trim().slice(0, 60)})`);
        const rec = (await admin('/admin/data')).holds.find((h) => h.seat === seatId && h.status === 'held');
        check(rec?.auto === true && rec?.ticket === 'eresident', 'admin sees it as auto-assigned, with the ticket chosen');
        await c2.close();
      }

      // who has a seat: speakers given seats by the organisers, guests who chose to show a name
      {
        // a front-row chair the random-seat test above did not take
        const busy = new Set((await admin('/admin/data')).holds.filter((h) => h.status === 'held' || h.status === 'sold').map((h) => h.seat));
        const sp = ['A2', 'A3', 'A6', 'A7'].find((x) => !busy.has(x));
        const as = await admin('/admin/assign', { seat: sp, name: 'Vít Jedlička', ticket: 'speaker' });
        check(as.assigned === sp, 'organiser gives a front-row seat to a speaker');
        const c3 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        await c3.route('https://seating.test/**', serve('10.0.0.10'));
        const g = await c3.newPage();
        await g.goto(devUrl, { waitUntil: 'networkidle' });
        await g.locator('.seatmap').waitFor();
        check((await g.locator('#register input').count()) === 0, 'no input until a seat is picked');
        await g.locator('.seatmap button[aria-label^="Seat C6,"]').click();
        const nameField = g.locator('#register .seat-name input');
        check((await nameField.count()) === 1 && (await nameField.getAttribute('required')) === null, 'picking a seat offers an optional name field');
        await nameField.fill('Jana N.');
        await g.locator('#register .ticket-options button', { hasText: 'General Admission' }).click();
        await g.locator('.seat-hold').waitFor();
        await c3.close();
        await q.reload({ waitUntil: 'networkidle' });
        await q.locator('.seatmap').waitFor();
        await q.locator(`.seatmap button[aria-label^="Seat ${sp}"]`).hover();
        const i1 = (await q.locator('.seat-info').textContent()) ?? '';
        check(/Vít Jedlička/.test(i1) && /Speaker/.test(i1), `hovering a speaker's seat shows who (${i1})`);
        await q.locator('.seatmap button[aria-label^="Seat C6"]').click({ force: true }); // aria-disabled: Playwright would wait, a browser delivers the tap
        const i2 = (await q.locator('.seat-info').textContent()) ?? '';
        check(/Jana N\./.test(i2) && /Reserved/.test(i2), `tapping a reserved seat shows the name the guest gave (${i2})`);
        const c4lbl = (await q.locator('.seatmap button[aria-label^="Seat C5"]').getAttribute('aria-label')) ?? '';
        check(/^Seat C5, Sold$/.test(c4lbl), `a seat bought without a name shows no name (${c4lbl})`);
      }

      // VIP chair: its own ticket
      await q.locator('.seatmap button[aria-label^="Seat B1,"]').click();
      const vipBtns = await q.locator('#register .ticket-options button').allTextContents();
      check(vipBtns.length === 1 && vipBtns[0].includes('VIP Seat — $200'), `VIP chair offers only the VIP ticket (${vipBtns.join(' | ')})`);

      // no horizontal overflow on a phone
      const phone = await browser.newContext({ viewport: { width: 320, height: 700 } });
      await phone.route('https://seating.test/**', serve('10.0.0.3'));
      const m = await phone.newPage();
      await m.goto(devUrl, { waitUntil: 'networkidle' });
      await m.locator('.seatmap').waitFor();
      const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(over <= 0, `seat plan fits a 320px phone (overflow ${over}px)`);

      // service down: the plain buttons still sell tickets
      const down = await browser.newContext();
      await down.route('https://seating.test/**', (r) => r.abort());
      const d = await down.newPage();
      await d.goto(devUrl, { waitUntil: 'networkidle' });
      check((await d.locator('.seatmap').count()) === 0 && (await d.locator('#register .ticket-options a').count()) === 3, 'seating service down: plain Stripe buttons still shown');

      check(seatErrors.length === 0, `seat flow: no page errors ${seatErrors.join(' | ')}`);
      if (SHOTS) await p.locator('#register').screenshot({ path: 'tests/screenshots/seating.png' });
      await Promise.all([ctx, other, phone, down].map((c) => c.close()));
    } finally {
      await dev.close();
      delete process.env.VITE_SEATING_API;
    }
  }

  check(errors.length === 0, `no console errors ${errors.join(' | ')}`);
} finally {
  await browser.close();
  server.httpServer.close();
}

console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
