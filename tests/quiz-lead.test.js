// Quiz leads (leadCapture with quiz:{...}) and the spreadsheet formula guard on public routes.
// Backend: the real apps-script/Code.gs. Pages: the real quiz HTML run in jsdom
// (skipped if jsdom isn't installed).     node tests/quiz-lead.test.js
const fs = require('fs'), path = require('path');
const { createBackend } = require('./gs-harness');
let ok = 0, bad = 0;
const t = (n, c, extra) => { if (c) ok++; else { bad++; console.log('FAIL:', n, extra !== undefined ? JSON.stringify(extra) : ''); } };

function fresh() {
  const b = createBackend({ now: '2026-12-10T18:00:00Z', props: { DEALS_SHEET_ID: 'deals' } });
  b.seedLegacy([['c1', 'Ann Original', 'ann@x.com', '', '', '', 'Facebook', '["Cruise"]', 'VIP', 'Oct 1, 2026']], []);
  return b;
}
const lead = (b, o) => b.post(Object.assign({ type: 'crm', action: 'leadCapture' }, o));
const getAll = b => b.post({ type: 'crm', token: b.login(), action: 'getAll' });

// ── Backend: quiz lead, new client ────────────────────────────────
let b = fresh(), mail = b.ctx.MailApp;
let r = lead(b, {
  lead: { firstName: 'Zoe', lastName: 'Quiz', email: 'zoe@y.com' }, source: 'Quiz — Travel Style', interests: [],
  note: 'Completed the Travel Style Quiz. Result: The Curious Explorer.',
  todo: { text: 'Follow up with Zoe Quiz — Travel Style Quiz result: The Curious Explorer', dueDays: 1 },
  quiz: { quiz: 'Travel Style Quiz', result: 'The Curious Explorer' }
});
t('quiz lead ok, emailed', r.success && r.isNew === true && r.emailed === true, r);
let all = getAll(b);
let zoe = all.clients.find(c => c.email === 'zoe@y.com');
t('client created with quiz source', zoe && zoe.name === 'Zoe Quiz' && zoe.source === 'Quiz — Travel Style', zoe);
t('note written', all.notes.some(n => n.clientId === zoe.id && /Curious Explorer/.test(n.text)));
let todo = all.todos.find(x => x.clientId === zoe.id);
t('next-day follow-up todo', todo && todo.due === '2026-12-11' && todo.text === 'Follow up with Zoe Quiz — Travel Style Quiz result: The Curious Explorer' && !todo.done, todo);
let m = mail.sent[0];
t('one email', mail.sent.length === 1);
t('email to Vanessa, cc travel@, reply-to lead', m.to === 'v.jacobs@dreamvacations.com' && m.cc === 'travel@myjacobs.com' && m.replyTo === 'zoe@y.com', m);
t('email subject', m.subject === 'New quiz lead — Zoe Quiz · Travel Style Quiz: The Curious Explorer', m.subject);
t('email body', ['zoe@y.com', 'Travel Style Quiz', 'The Curious Explorer', 'New client added', 'follow-up todo'].every(x => m.body.includes(x) && m.htmlBody.includes(x)), m.body);

// ── Existing client: matched by email, name/source kept ───────────
r = lead(b, {
  lead: { firstName: 'Annie', lastName: 'Changed', email: 'ANN@x.com' }, source: 'Quiz — Caribbean Island', interests: [],
  note: 'Completed the Caribbean Island Quiz. Result: Aruba.',
  todo: { text: 'Follow up with Annie Changed — Caribbean Island Quiz result: Aruba', dueDays: 1 },
  quiz: { quiz: 'Caribbean Island Quiz', result: 'Aruba' }
});
all = getAll(b);
const ann = all.clients.filter(c => c.email.toLowerCase() === 'ann@x.com');
t('existing client: no duplicate, name/source/notes kept', r.success && r.isNew === false && ann.length === 1 && ann[0].name === 'Ann Original' && ann[0].source === 'Facebook' && ann[0].general_notes === 'VIP', ann);
t('existing client: todo added', all.todos.some(x => x.clientId === 'c1' && /Aruba/.test(x.text)));
m = mail.sent[1];
t('existing client email uses name on file', m && m.subject === 'New quiz lead — Ann Original · Caribbean Island Quiz: Aruba' && /existing client record/.test(m.body), m && m.subject);

// ── Cruise planner (no quiz field): still no email ────────────────
let n = mail.sent.length;
r = lead(b, { lead: { name: 'Cal Cruise', email: 'cal@y.com' }, source: 'Cruise Planner Landing Page', interests: ['Cruise'],
  todo: { text: 'Send Caribbean Cruise Planner PDF to cal@y.com', dueDays: 1 } });
t('planner lead: saved, no email, no emailed flag', r.success && mail.sent.length === n && !('emailed' in r), r);

// ── Unknown quiz name: saved, not emailed ─────────────────────────
r = lead(b, { lead: { name: 'X', email: 'x@y.com' }, quiz: { quiz: 'Spam Quiz', result: 'x' } });
t('unknown quiz: saved, no email', r.success && mail.sent.length === n && !('emailed' in r), r);

// ── Mail failure never loses the lead ─────────────────────────────
mail.fail = true;
r = lead(b, { lead: { name: 'Fay Fail', email: 'fay@y.com' }, note: 'n', quiz: { quiz: 'Caribbean Island Quiz', result: 'Jamaica' } });
t('mail down: lead saved, emailed false', r.success && r.emailed === false && getAll(b).clients.some(c => c.email === 'fay@y.com'), r);
mail.fail = false;

// ── Daily limit ───────────────────────────────────────────────────
b.props.QUIZ_EMAIL_DAILY_LIMIT = '1';
b.props.QUIZ_EMAIL_DATE = ''; // reset counter
n = mail.sent.length;
lead(b, { lead: { name: 'L1', email: 'l1@y.com' }, quiz: { quiz: 'Caribbean Island Quiz', result: 'Aruba' } });
r = lead(b, { lead: { name: 'L2', email: 'l2@y.com' }, quiz: { quiz: 'Caribbean Island Quiz', result: 'Aruba' } });
t('daily limit: second not emailed, still saved', mail.sent.length === n + 1 && r.success && r.emailed === false && getAll(b).clients.some(c => c.email === 'l2@y.com'), r);

// ── Formula guard on every public route ───────────────────────────
b = fresh();
b.tabs.Deals = { rows: [['ID', 'Status', 'Supplier', 'Title', 'Tagline', 'Price line', 'Details line', 'Highlight 1', 'Highlight 2', 'Highlight 3', 'Offer terms', 'Ends'],
  ['xcaret', 'Approved', 'VE', 'Hoteles Xcaret', '', '$1', '', '', '', '', '', '2026-12-14']] };
const EVIL = '=HYPERLINK("http://evil.example","click")';
lead(b, { lead: { name: EVIL, email: 'f1@y.com', phone: '+16155550100' }, source: '@source', generalNotes: '-1+1',
  note: '=1+1', todo: { text: '+cmd', dueDays: 1 }, quiz: { quiz: 'Travel Style Quiz', result: '=2+2' } });
b.post({ type: 'crm', action: 'chatbotLead', interests: [], followUpText: '=draft',
  lead: { name: EVIL, email: 'f2@y.com', phone: '+16155550101', destination: '=dest', dates: '-soon', travelers: '@2', budget: '+5k' } });
b.post({ type: 'crm', action: 'dealInquiry', elapsedMs: 20000, website: '', dealId: 'xcaret',
  lead: { name: EVIL, email: 'f3@y.com', phone: '+16155550102', dates: '=dates', departFrom: '@BNA', message: '=msg' } });
// Existing client rewritten by a later public submit (value read back and written again)
lead(b, { lead: { name: 'again', email: 'f1@y.com', phone: '' }, note: 'again' });
b.post({ type: 'crm', action: 'chatbotLead', interests: [], lead: { name: 'again', email: 'f2@y.com', destination: 'Maui' } });
t('no formula-looking value written unguarded', b.formulas.length === 0, b.formulas);
all = getAll(b);
const f1 = all.clients.find(c => c.email === 'f1@y.com'), f2 = all.clients.find(c => c.email === 'f2@y.com'), f3 = all.clients.find(c => c.email === 'f3@y.com');
t('values read back unchanged (no visible apostrophe)', f1.name === EVIL && f1.phone === '+16155550100' && f1.source === '@source' && f1.general_notes === '-1+1' &&
  f2.name === EVIL && f3.name === EVIL && f3.phone === '+16155550102', [f1, f2, f3]);
t('note/todo read back unchanged', all.notes.some(x => x.text === '=1+1') && all.todos.some(x => x.text === '+cmd'));
const trip2 = all.trips.find(x => x.clientId === f2.id);
t('chatbot trip destination unchanged', trip2 && trip2.destination === '=dest' && trip2.chatbotRaw[0].dates === '-soon', trip2);
t('normal values untouched', b.ctx.sheetSafe('Jane') === 'Jane' && b.ctx.sheetSafe('615-555-0100') === '615-555-0100' && b.ctx.sheetSafe(5) === 5 && b.ctx.sheetSafe('') === '');
t('each risky start guarded', ['=a', '+a', '-a', '@a', '\ta', '\ra'].every(v => b.ctx.sheetSafe(v) === "'" + v));

// ── Pages: the real quiz HTML sends todo + quiz info ──────────────
let JSDOM = null;
try { JSDOM = require('jsdom').JSDOM; } catch (e) { console.log('quiz pages: jsdom not installed, page checks skipped'); }

async function runPage(file, scores, first, last, email) {
  const bk = fresh();
  const sent = [];
  const html = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://styledescapesbyvanessa.com/' + file,
    beforeParse(w) {
      w.fetch = (url, opts) => {
        const body = JSON.parse(opts.body); sent.push(body);
        const res = bk.post(Object.assign({}, body, { secret: 's' }));   // page's own secret swapped for the test one
        return Promise.resolve({ json: () => Promise.resolve(res) });
      };
      w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = function () {};
    }
  });
  const w = dom.window;
  await new Promise(res => setTimeout(res, 50));
  Object.keys(scores).forEach(k => { w.eval('scores')[k] = scores[k]; });
  w.document.getElementById('gateFirstName').value = first;
  w.document.getElementById('gateLastName').value = last;
  w.document.getElementById('gateEmail').value = email;
  w.revealResult();
  await new Promise(res => setTimeout(res, 100));
  return { bk, sent, w };
}

(async () => {
  if (JSDOM) {
    let p = await runPage('travel-style-quiz.html', { explore: 5 }, 'ZZ', 'TEST', 'zz.test@y.com');
    let body = p.sent[0] || {};
    t('travel page: one leadCapture call', p.sent.length === 1 && body.action === 'leadCapture', p.sent);
    t('travel page: quiz info = shown result', body.quiz && body.quiz.quiz === 'Travel Style Quiz' && body.quiz.result === 'The Curious Explorer', body.quiz);
    t('travel page: todo', body.todo && body.todo.dueDays === 1 && body.todo.text === 'Follow up with ZZ TEST — Travel Style Quiz result: The Curious Explorer', body.todo);
    t('travel page: note uses shown result', body.note === 'Completed the Travel Style Quiz. Result: The Curious Explorer.', body.note);
    let a = getAll(p.bk);
    t('travel page: CRM client, note, todo, email', a.clients.some(c => c.email === 'zz.test@y.com') && a.todos.length === 1 && p.bk.ctx.MailApp.sent.length === 1);

    p = await runPage('caribbean-island-quiz.html', { turks: 5 }, 'ZZ', 'TEST', 'zz.test2@y.com');
    body = p.sent[0] || {};
    t('island page: quiz info', body.quiz && body.quiz.quiz === 'Caribbean Island Quiz' && body.quiz.result === 'Turks & Caicos', body.quiz);
    t('island page: todo', body.todo && body.todo.text === 'Follow up with ZZ TEST — Caribbean Island Quiz result: Turks & Caicos', body.todo);
    a = getAll(p.bk);
    t('island page: CRM client, note, todo, email', a.clients.some(c => c.email === 'zz.test2@y.com') && a.notes.length === 1 && a.todos.length === 1 && p.bk.ctx.MailApp.sent.length === 1);
  }
  console.log('quiz leads + formula guard: ' + ok + ' passed, ' + bad + ' failed');
  process.exit(bad ? 1 : 0);
})();
