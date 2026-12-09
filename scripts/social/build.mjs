// Social-media cards for the confirmed speakers, drawn from src/data/event.ts.
//   node scripts/social/build.mjs        → social/speakers/*.jpg
// One 1080×1080 card per speaker, plus lineup.jpg (1080×1350) and lineup-story.jpg (1080×1920).
import { createServer } from 'vite';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const out = resolve(root, 'social/speakers');
const tmp = resolve(out, '.tmp');
mkdirSync(tmp, { recursive: true });

const vite = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
const { event } = await vite.ssrLoadModule('/src/data/event.ts');
await vite.close();

const speakers = event.faces.speakers.filter((p) => p.attendance === 'confirmed');
const url = 'christmas.ll.land';
const d = new Date(event.date.iso + 'T12:00:00Z');
const when = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const where = `${event.venue.shortName} · ${event.city}`;

// The fontsource stylesheets, with their unicode ranges, pointed at the local font files.
const fontCss = (pkg, file) =>
  readFileSync(resolve(root, 'node_modules', pkg, file), 'utf8').replace(/url\(\.\/files\//g, `url(${pathToFileURL(resolve(root, 'node_modules', pkg, 'files')).href}/`);
const fonts = [
  fontCss('@fontsource/cormorant-garamond', '500.css'),
  fontCss('@fontsource/cormorant-garamond', '500-italic.css'),
  fontCss('@fontsource-variable/cinzel', 'index.css'),
  fontCss('@fontsource-variable/source-serif-4', 'index.css'),
].join('\n');

const css = `${fonts}
*{box-sizing:border-box;margin:0;font-variant-numeric:lining-nums}
html,body{background:#0b1d17}
.card{position:relative;overflow:hidden;color:#faf4e8;font-family:'Source Serif 4 Variable',Georgia,serif;text-align:center;
  background:radial-gradient(120% 80% at 50% 0%,#1f4a39 0%,#17382c 35%,#10271f 70%,#0b1d17 100%);
  display:flex;flex-direction:column;align-items:center}
.card::before{content:"";position:absolute;inset:32px;border:1.5px solid rgba(216,179,106,.55);pointer-events:none}
.card::after{content:"";position:absolute;inset:42px;border:1px solid rgba(216,179,106,.22);pointer-events:none}
.kicker{font-family:'Cinzel Variable',serif;font-weight:600;letter-spacing:.32em;color:#d8b36a;text-transform:uppercase}
.rule{display:flex;align-items:center;gap:18px;color:#d8b36a}
.rule i{display:block;height:1px;width:90px;background:linear-gradient(90deg,transparent,#d8b36a)}
.rule i:last-child{transform:scaleX(-1)}
.rule b{font-size:18px;font-weight:400}
.name{font-family:'Cormorant Garamond',serif;font-weight:500;line-height:1}
.role{color:rgba(250,244,232,.78)}
.talk{font-family:'Cormorant Garamond',serif;font-style:italic;color:#f0d79c;line-height:1.12}
.tba{color:rgba(250,244,232,.62);font-family:'Cinzel Variable',serif;letter-spacing:.2em;text-transform:uppercase}
.photo{position:relative;border:2px solid #d8b36a;padding:8px;background:rgba(11,29,23,.6);box-shadow:0 30px 60px rgba(0,0,0,.45)}
.photo img,.photo .mono{display:block;width:100%;height:100%;object-fit:cover}
.mono{display:flex!important;align-items:center;justify-content:center;background:radial-gradient(#762b36,#5a1f29);
  font-family:'Cormorant Garamond',serif;color:#f0d79c}
.foot{font-family:'Cinzel Variable',serif;letter-spacing:.18em;text-transform:uppercase;color:rgba(250,244,232,.85)}
.url{font-family:'Cinzel Variable',serif;font-weight:700;letter-spacing:.16em;color:#d8b36a}`;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const img = (p) => (p.portrait ? `<img src="${pathToFileURL(resolve(root, 'public', p.portrait)).href}">` : `<div class="mono" style="font-size:2.6em">${esc(p.initials)}</div>`);
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const ornament = `<div class="rule"><i></i><b>✦</b><i></i></div>`;

// Sizes are chosen to stay legible on a phone, where a 1080 px card shows at about a third of its size.
const footer = `${ornament}
    <div class="foot" style="font-size:28px;margin-top:16px">${esc(when)} · ${esc(event.date.startTime ?? '')}</div>
    <div class="foot" style="font-size:28px;margin-top:6px">${esc(where)}</div>
    <div class="url" style="font-size:34px;margin-top:10px">${url}</div>`;

function speakerCard(p) {
  const tag = p.talk?.keynote ? 'Keynote speaker' : 'Speaker';
  const title = p.talk?.title;
  const tsize = !title ? 0 : title.length > 40 ? 50 : 62;
  const nsize = p.name.length > 15 ? 90 : 106;
  return `<div class="card" style="width:1080px;height:1080px;padding:72px 80px 66px">
    <div class="kicker" style="font-size:28px;letter-spacing:.2em">Grand Christmas Gala ${d.getUTCFullYear()}</div>
    <div class="photo" style="width:320px;height:320px;margin-top:30px;font-size:52px">${img(p)}</div>
    <div class="kicker" style="font-size:28px;margin-top:26px;letter-spacing:.3em">${tag}</div>
    <div class="name" style="font-size:${nsize}px;margin-top:6px">${esc(p.name)}</div>
    ${p.role ? `<div class="role" style="font-size:34px;margin-top:8px;line-height:1.2">${esc(p.role)}</div>` : ''}
    <div style="flex:1;display:flex;align-items:center;justify-content:center;max-width:900px">
      ${title ? `<div class="talk" style="font-size:${tsize}px">“${esc(title)}”</div>` : `<div class="tba" style="font-size:28px">Topic to be announced</div>`}
    </div>
    ${footer}
  </div>`;
}

// Names only: talk titles would be too small to read here; each speaker's own card carries the talk.
function lineup(w, h, cols, ph, nsize, gap, top) {
  const cells = speakers
    .map((p) => `<div style="display:flex;flex-direction:column;align-items:center;width:${(w - 120) / cols}px">
      <div class="photo" style="width:${ph}px;height:${ph}px;padding:5px;border-width:2px;font-size:${ph / 6.4}px">${img(p)}</div>
      <div class="name" style="font-size:${nsize}px;margin-top:12px;line-height:1.05">${esc(p.name).replace(' ', '<br>')}</div>
    </div>`)
    .join('');
  return `<div class="card" style="width:${w}px;height:${h}px;padding:${top}px 60px 66px">
    <div class="kicker" style="font-size:28px;letter-spacing:.24em">Liberland · ${esc(event.city)}</div>
    <div class="name" style="font-size:${h > 1500 ? 100 : 86}px;margin-top:10px">Grand Christmas Gala</div>
    <div class="talk" style="font-size:${h > 1500 ? 52 : 44}px;margin-top:8px">How will AI change the face of state?</div>
    <div class="kicker" style="font-size:28px;margin-top:${h > 1500 ? 22 : 14}px;letter-spacing:.3em;color:#d8b36a">The speakers</div>
    <div style="flex:1"></div>
    <div style="display:flex;flex-wrap:wrap;justify-content:center;row-gap:${gap}px">${cells}</div>
    <div style="flex:1"></div>
    ${footer}
  </div>`;
}

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
async function shoot(name, html, w, h) {
  const file = resolve(tmp, name + '.html');
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${css}</style><body>${html}</body>`);
  await page.setViewportSize({ width: w, height: h });
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
  // The last line must clear the inner gold frame (42 px in from the edge).
  const overflow = await page.evaluate(() => document.querySelector('.url').getBoundingClientRect().bottom - (innerHeight - 50));
  if (overflow > 0) console.warn(`  ! ${name} overflows by ${overflow}px`);
  await page.screenshot({ path: resolve(out, name + '.jpg'), type: 'jpeg', quality: 92, clip: { x: 0, y: 0, width: w, height: h } });
  console.log('wrote', name);
}
for (const [i, p] of speakers.entries()) await shoot(`${String(i + 1).padStart(2, '0')}-${slug(p.name)}`, speakerCard(p), 1080, 1080);
await shoot('lineup', lineup(1080, 1350, 5, 180, 42, 44, 80), 1080, 1350);
await shoot('lineup-story', lineup(1080, 1920, 4, 220, 52, 56, 130), 1080, 1920);
await browser.close();
rmSync(tmp, { recursive: true, force: true });
