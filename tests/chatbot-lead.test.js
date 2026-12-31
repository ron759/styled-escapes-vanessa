// Tests for the chatbot lead email. Backend: real Code.gs. Browser: Playwright runs the
// real chatbot page against it.   node tests/chatbot-lead.test.js   (SHOTS=dir saves screenshots)
const path = require('path');
const { chromium } = require('playwright');
const { createBackend } = require('./gs-harness');
let ok = 0, bad = 0;
const t = (n, c, extra) => { if (c) ok++; else { bad++; console.log('FAIL:', n, extra !== undefined ? JSON.stringify(extra) : ''); } };
const SECRET = 'dmb!ENH-weu9rda9rgk', SHOTS = process.env.SHOTS || '';

const b = createBackend({ now: '2026-12-10T18:00:00Z', props: { PROXY_SECRET: SECRET } });
b.seedLegacy([['c1','Ann Test','ann@x.com','','','','Facebook','[]','','Oct 1, 2026']], []);
const mail = b.ctx.MailApp;
let ai = 'Hi Sarah, Hawaii in spring sounds dreamy!', savedBeforeAi = null, locksDuringAi = null;
b.ctx.UrlFetchApp.fetch = () => {
  savedBeforeAi = b.rows('Trips').length; locksDuringAi = b.ctx.__locks;
  if (ai instanceof Error) throw ai;
  return { getContentText: () => JSON.stringify({ content: [{ type: 'text', text: ai }] }) };
};
const send = (lead, o) => b.post(Object.assign({ type: 'crm', action: 'chatbotLead', secret: SECRET, interests: [], wantDraft: true, lead }, o));
const L = o => Object.assign({ name: 'Sarah Johnson', email: 'sarah@y.com', phone: '615-555-0100', destination: 'Hawaii', dates: 'Spring', travelers: 'Just us two', budget: '$5k' }, o || {});
const last = () => mail.sent[mail.sent.length - 1];
const notes = () => b.rows('Notes').map(r => r[2]);

let r = send(L());
t('lead ok, emailed', r.success && r.emailed === true && r.isNew && r.clientId && r.tripId && !('submission' in r), r);
t('to Vanessa, cc travel@, reply-to lead', last().to === 'v.jacobs@dreamvacations.com' && last().cc === 'travel@myjacobs.com' && last().replyTo === 'sarah@y.com', last());
t('subject', last().subject === 'New trip inquiry — Sarah Johnson · Hawaii', last().subject);
t('body has answers and draft', ['615-555-0100', 'Spring', 'Just us two', '$5k', ai].every(x => last().body.includes(x) && last().htmlBody.includes(x)), last().body);
t('saved before the AI call, lock not held', savedBeforeAi === 2 && locksDuringAi === 0, [savedBeforeAi, locksDuringAi]);
t('draft saved as a note', notes().filter(n => /^AI Follow-Up Draft/.test(n) && n.includes(ai)).length === 1);

r = send(L({ destination: 'Maui' }));
t('repeat: updated subject', /^Updated trip inquiry/.test(last().subject) && /existing client/.test(last().body), last().subject);

let n = notes().length;
r = send(L({ email: 'old@y.com' }), { wantDraft: undefined, followUpText: 'Draft from old page' });
t('older page: its draft is used, noted once', r.emailed && last().body.includes('Draft from old page') && notes().length === n + 2);

ai = new Error('AI down');
r = send(L({ email: 'nodraft@y.com' }));
t('AI down: still saved and emailed', r.success && r.emailed && /No draft this time/.test(last().body), r);
ai = 'Draft';
r = send(L({ name: 'Bob\nX', email: '', destination: '<img src=x>' }));
t('no email: no reply-to, one-line subject, html escaped', r.emailed && !('replyTo' in last()) && !/\n/.test(last().subject) && !/<img/.test(last().htmlBody), last());

mail.fail = true;
r = send(L({ email: 'maildown@y.com' }));
t('mail down: saved, emailed false', r.success && r.emailed === false && b.rows('Clients').some(x => x[2] === 'maildown@y.com'), r);
mail.fail = false;

b.props.CHATBOT_EMAIL_DAILY_LIMIT = '1';
let count = mail.sent.length;
r = send(L({ email: 'capped@y.com' }));
t('daily limit: saved, not emailed', r.success && !r.emailed && mail.sent.length === count && b.rows('Clients').some(x => x[2] === 'capped@y.com'), r);
delete b.props.CHATBOT_EMAIL_DAILY_LIMIT;
b.props.INQUIRY_EMAIL_CC = 'none';
send(L({ email: 'nocc@y.com' }));
t('cc none', !('cc' in last()));
delete b.props.INQUIRY_EMAIL_CC;
t('locks released', b.ctx.__locks === 0);

(async () => {
  const br = await chromium.launch();
  const ctx = await br.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const calls = [];
  await ctx.route(/script\.google\.com/, async route => {
    const body = JSON.parse(route.request().postData()); calls.push(body);
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(b.post(body)) });
  });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, x => x.abort());
  const pg = await ctx.newPage(), errs = [];
  pg.on('pageerror', e => errs.push(String(e)));
  pg.on('console', m => { if (m.type() === 'warning') errs.push(m.text()); });
  count = mail.sent.length;
  await pg.goto('file://' + path.join(__dirname, '..', 'vanessa-travel-chatbot.html'));
  for (const a of ['Hawaii for our anniversary', 'Spring', 'Just us two', '$5k', 'Pat Lee, pat@z.com, 615-555-0177']) {
    await pg.waitForFunction(() => !document.getElementById('sendBtn').disabled && document.getElementById('messages').textContent.length > 20);
    await pg.fill('#userInput', a);
    await pg.click('#sendBtn');
  }
  await pg.waitForSelector('#confirmMsg.visible');
  await pg.waitForTimeout(300);
  t('page: one call, one email', calls.length === 1 && mail.sent.length === count + 1, calls);
  t('page: parsed lead reaches email', last().replyTo === 'pat@z.com' && last().subject === 'New trip inquiry — Pat Lee · Hawaii for our anniversary' && last().body.includes('615-555-0177'), last());
  t('page: no errors or warnings', errs.length === 0, errs);
  if (SHOTS) {
    await pg.screenshot({ path: SHOTS + '/chatbot-done.png' });
    ai = null;
    await pg.setContent('<body style="margin:24px">' + last().htmlBody);
    await pg.screenshot({ path: SHOTS + '/chatbot-email.png' });
  }
  await br.close();
  console.log('chatbot lead: ' + ok + ' passed, ' + bad + ' failed');
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
