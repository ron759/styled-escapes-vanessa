// Browser test: deal.html "Book with Vanessa" → deal-inquiry.html → CRM + email.
// Runs the real Code.gs in-process (no server needed):  node tests/deal-inquiry-ui.js
const path = require('path');
const { chromium } = require('playwright');
const { createBackend } = require('./gs-harness');
let ok = 0, bad = 0;
const t = (n, c, extra) => { if (c) ok++; else { bad++; console.log('FAIL:', n, extra !== undefined ? JSON.stringify(extra) : ''); } };
const BASE = 'file://' + path.join(__dirname, '..') + '/';
const SHOTS = process.env.SHOTS || '';

const b = createBackend({ props: { PROXY_SECRET: 'dmb!ENH-weu9rda9rgk', DEALS_SHEET_ID: 'deals' } });
b.seedLegacy([], []);
const ends = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
b.tabs.Deals = { rows: [
  ['ID','Status','Supplier','Title','Tagline','Price line','Details line','Highlight 1','Highlight 2','Highlight 3','Offer terms','Ends'],
  ['xcaret', 'Approved', 'Vacation Express', 'Hoteles Xcaret, Riviera Maya', 'All-Fun Inclusive', 'From $1,299 pp', '4 nights · air included', 'Parks included', '', '', 'Terms apply.', ends],
  ['gone', 'Approved', 'VAX', 'Old Cruise', '', '$499', '', '', '', '', '', '2020-01-01'],
] };

(async () => {
  const br = await chromium.launch();
  const ctx = await br.newContext({ viewport: { width: 1200, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.route(/script\.google\.com/, async route => {
    const req = route.request();
    const hdr = { 'access-control-allow-origin': '*' };
    if (req.method() === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', headers: hdr, body: b.get(Object.fromEntries(new URL(req.url()).searchParams)) });
    const body = JSON.parse(req.postData() || '{}');
    if (body.elapsedMs !== undefined) body.elapsedMs = Math.max(body.elapsedMs, 5000);   // test fills faster than a person
    return route.fulfill({ status: 200, contentType: 'application/json', headers: hdr, body: JSON.stringify(b.post(body)) });
  });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  const pg = await ctx.newPage();
  const errs = [];
  pg.on('pageerror', e => errs.push(String(e)));

  // deal page links into the form
  await pg.goto(BASE + 'deal.html?d=xcaret');
  await pg.waitForSelector('.deal-box-cta');
  t('hero button → inquiry', (await pg.getAttribute('#heroBook', 'href')) === 'deal-inquiry.html?d=xcaret');
  t('deal box button → inquiry', (await pg.getAttribute('.deal-box-cta', 'href')) === 'deal-inquiry.html?d=xcaret');
  t('bottom Start Planning untouched', (await pg.getAttribute('.btn-cta-primary', 'href')) === 'vanessa-travel-chatbot.html');
  await pg.click('#heroBook');
  await pg.waitForSelector('.deal-box-title');
  t('inquiry shows deal', (await pg.textContent('.deal-box-title')) === 'Hoteles Xcaret, Riviera Maya' && (await pg.textContent('.deal-box-price')) === 'From $1,299 pp');
  t('hero title is deal', (await pg.textContent('#inqHeroTitle')) === 'Hoteles Xcaret, Riviera Maya');
  if (SHOTS) await pg.screenshot({ path: SHOTS + '/inquiry-desktop.png', fullPage: true });

  // validation
  await pg.click('#inqSubmit');
  t('name required', (await pg.isVisible('#inqError')) && /name/.test(await pg.textContent('#inqError')));
  await pg.fill('#fName', 'Joe Smith'); await pg.fill('#fEmail', 'joe@');
  await pg.click('#inqSubmit');
  t('email checked', /email/.test(await pg.textContent('#inqError')));
  await pg.fill('#fEmail', 'joe@y.com');
  await pg.click('label[for=mText]');
  await pg.click('#inqSubmit');
  t('phone needed for Text', /phone/.test(await pg.textContent('#inqError')));
  t('nothing saved yet', b.tabs.Clients.rows.length === 1);

  await pg.fill('#fPhone', '615-555-1212');
  await pg.click('label[for=tNight]');
  await pg.fill('#fAdults', '2'); await pg.fill('#fKids', '1');
  await pg.fill('#fDates', 'Spring break 2027'); await pg.fill('#fDepart', 'Nashville');
  await pg.fill('#fMsg', 'Our 10th anniversary!');
  await pg.click('#inqSubmit');
  await pg.waitForSelector('#inqDone', { state: 'visible' });
  t('thank-you shown', /Thank you, Joe!/.test(await pg.textContent('#doneTitle')) && /Hoteles Xcaret/.test(await pg.textContent('#doneText')) && /texts/.test(await pg.textContent('#doneText')));
  t('form hidden', !(await pg.isVisible('#inqForm')));
  if (SHOTS) await pg.screenshot({ path: SHOTS + '/inquiry-thanks.png' });

  const all = { clients: b.ctx.getClients(), trips: b.ctx.getTrips(), todos: b.ctx.getTodos() };
  const c = all.clients.find(x => x.email === 'joe@y.com');
  const tr = c && all.trips.find(x => x.clientId === c.id);
  t('CRM client + trip', c && c.contactMethod === 'Text' && c.bestTimeToContact === 'Night' && tr && tr.destination === 'Hoteles Xcaret, Riviera Maya' && tr.adults === '2', { c, tr });
  t('follow-up todo', all.todos.some(x => tr && x.tripId === tr.id && x.autoKey === 'inquiry-followup'));
  t('email sent', b.ctx.MailApp.sent.length === 1 && /Our 10th anniversary/.test(b.ctx.MailApp.sent[0].body));

  // ended deal: form still works, with a heads-up
  await pg.goto(BASE + 'deal-inquiry.html?d=gone');
  await pg.waitForSelector('.deal-box-eyebrow');
  t('ended deal heads-up', /may have just ended/.test(await pg.textContent('#dealBox')) && await pg.isVisible('#inqForm'));
  // bad id: no form
  await pg.goto(BASE + 'deal-inquiry.html?d=../../x');
  t('bad id: no form, chatbot link', !(await pg.isVisible('#inqForm')) && (await pg.locator('a[href="vanessa-travel-chatbot.html"].btn-primary').count()) === 1);

  // phone layout
  const m = await br.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await m.route(/script\.google\.com/, r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: b.get({ route: 'deals' }) }));
  await m.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  const mp = await m.newPage();
  await mp.goto(BASE + 'deal-inquiry.html?d=xcaret');
  await mp.waitForSelector('.deal-box-title');
  const sw = await mp.evaluate(() => document.documentElement.scrollWidth);
  t('no sideways scroll on phone', sw <= 390, sw);
  if (SHOTS) await mp.screenshot({ path: SHOTS + '/inquiry-phone.png', fullPage: true });

  t('no page errors', errs.length === 0, errs);
  await br.close();
  console.log('deal inquiry UI: ' + ok + ' passed, ' + bad + ' failed');
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
