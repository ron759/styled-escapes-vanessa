// Tests for the public deal inquiry route ({ type:'crm', action:'dealInquiry' }) in apps-script/Code.gs
const { createBackend } = require('./gs-harness');
let ok = 0, bad = 0;
const t = (n, c, extra) => { if (c) ok++; else { bad++; console.log('FAIL:', n, extra !== undefined ? JSON.stringify(extra) : ''); } };

const H = ['ID','Status','Supplier','Title','Tagline','Price line','Details line','Highlight 1','Highlight 2','Highlight 3','Offer terms','Ends'];
const b = createBackend({ now: '2026-12-10T18:00:00Z', props: { DEALS_SHEET_ID: 'deals' } });
b.tabs.Deals = { rows: [H,
  ['xcaret', 'Approved', 'Vacation Express', 'Hoteles Xcaret', 'Tag', 'From $1,299 pp', 'Det', '', '', '', 'T', '2026-12-14'],
  ['old-deal', 'Approved', 'VAX', 'Old Cruise', '', '$499', '', '', '', '', '', '2026-12-01'],
  ['pending', 'Pending', 'VAX', 'Not public', '', '$1', '', '', '', '', '', '2026-12-30'],
] };
b.seedLegacy([['c1','Ann Test','ann@x.com','','','','Facebook','["Cruise"]','','Oct 1, 2026']], []);
const mail = b.ctx.MailApp;

// public: no token
const send = o => b.post(Object.assign({ type: 'crm', action: 'dealInquiry', elapsedMs: 20000, website: '' }, o));
const lead = o => Object.assign({ name: 'Joe  Smith', email: 'Joe@Y.com', phone: '615-555-1212', contactMethod: 'Text', bestTime: 'Night',
  adults: '2', children: '1', dates: 'Spring break 2027', departFrom: 'Nashville', message: 'Anniversary!' }, o || {});

let r = send({ dealId: 'xcaret', lead: lead(), dealTitle: 'FAKE TITLE' });
t('new inquiry ok without token', r.success && r.emailed === true, r);
let all = b.post({ type: 'crm', token: b.login(), action: 'getAll' });
const joe = all.clients.find(c => c.email === 'Joe@Y.com');
t('client created', !!joe && joe.name === 'Joe Smith' && joe.source === 'Website deal' && joe.phone === '615-555-1212', joe);
t('client contact prefs', joe.contactMethod === 'Text' && joe.bestTimeToContact === 'Night', joe);
const trip = all.trips.find(x => x.clientId === joe.id);
t('trip created at Inquiry', trip && trip.status === 'Inquiry' && trip.createdVia === 'deal' && trip.source === 'Website deal', trip);
t('deal title from sheet, not page', trip.destination === 'Hoteles Xcaret' && trip.details.dealTitle === 'Hoteles Xcaret' && trip.details.dealPrice === 'From $1,299 pp', trip);
t('trip intake stub', trip.adults === '2' && trip.children === '1' && trip.estDates === 'Spring break 2027' && trip.departFrom === 'Nashville', trip);
t('raw submission kept', Array.isArray(trip.chatbotRaw) && trip.chatbotRaw[0].kind === 'deal' && trip.chatbotRaw[0].message === 'Anniversary!', trip.chatbotRaw);
t('deal link', trip.details.dealLink === 'https://styledescapesbyvanessa.com/deal.html?d=xcaret', trip.details);
const todo = all.todos.find(x => x.tripId === trip.id);
t('follow-up todo tomorrow', todo && todo.autoKey === 'inquiry-followup' && todo.due === '2026-12-11' && /Hoteles Xcaret/.test(todo.text), todo);
const note = all.notes.find(n => n.clientId === joe.id);
t('note written', note && /Deal Inquiry/.test(note.text) && /2 adults, 1 child/.test(note.text) && /Anniversary!/.test(note.text), note);
t('one email sent', mail.sent.length === 1);
const m = mail.sent[0];
t('email to Vanessa cc Ron', m.to === 'v.jacobs@dreamvacations.com' && m.cc === 'travel@myjacobs.com' && m.replyTo === 'Joe@Y.com', m);
t('email subject', m.subject === 'New deal inquiry — Joe Smith · Hoteles Xcaret', m.subject);
t('email body has details', /615-555-1212/.test(m.body) && /Nashville/.test(m.body) && /New client added/.test(m.body), m.body);

// repeat within 24h: same trip, "Updated" email
r = send({ dealId: 'xcaret', lead: lead({ email: 'joe@y.com', phone: '999' }) });
all = b.post({ type: 'crm', token: b.login(), action: 'getAll' });
const joeTrips = all.trips.filter(x => x.clientId === joe.id);
t('repeat merges into one trip', r.success && joeTrips.length === 1 && joeTrips[0].chatbotRaw.length === 2, joeTrips);
t('repeat keeps existing phone', all.clients.find(c => c.id === joe.id).phone === '615-555-1212');
t('only one open follow-up', all.todos.filter(x => x.tripId === trip.id && !x.done).length === 1);
t('updated email', mail.sent.length === 2 && /^Updated deal inquiry/.test(mail.sent[1].subject), mail.sent.map(x => x.subject));
send({ dealId: 'xcaret', lead: lead() });
r = send({ dealId: 'xcaret', lead: lead() });   // 4th: ignored quietly
all = b.post({ type: 'crm', token: b.login(), action: 'getAll' });
t('repeat cap', r.success && all.trips.find(x => x.id === trip.id).chatbotRaw.length === 3 && mail.sent.length === 3);

// existing client (by email, any case) gets a new trip, fills blanks only
r = send({ dealId: 'old-deal', lead: lead({ name: 'Annie', email: 'ANN@x.com', phone: '111' }) });
all = b.post({ type: 'crm', token: b.login(), action: 'getAll' });
const ann = all.clients.find(c => c.id === 'c1');
t('existing client reused', r.success && all.clients.filter(c => c.email.toLowerCase() === 'ann@x.com').length === 1 && ann.name === 'Ann Test' && ann.phone === '111' && ann.source === 'Facebook', ann);
const annTrip = all.trips.find(x => x.clientId === 'c1');
t('ended deal still taken, flagged', annTrip && annTrip.destination === 'Old Cruise' && /had ended/.test(mail.sent[3].body) && /existing client/.test(mail.sent[3].body), mail.sent[3] && mail.sent[3].body);

// a different deal for the same person is a separate trip
send({ dealId: 'pending', lead: lead({ dealTitle: 'x' }), dealTitle: 'Some page title' });
all = b.post({ type: 'crm', token: b.login(), action: 'getAll' });
const pendTrip = all.trips.find(x => x.clientId === joe.id && x.id !== trip.id);
t('unknown/non-approved deal: still saved, flagged, page title used', pendTrip && pendTrip.destination === 'Some page title' && /not found in the Deal Queue/.test(mail.sent[4].body), pendTrip);

// bots and bad input
const before = JSON.stringify([b.tabs.Clients.rows.length, b.tabs.Trips.rows.length, mail.sent.length]);
r = send({ dealId: 'xcaret', lead: lead({ email: 'bot@z.com' }), website: 'http://spam' });
t('honeypot: fake success', r.success === true && r.emailed === undefined);
r = send({ dealId: 'xcaret', lead: lead({ email: 'bot@z.com' }), elapsedMs: 900 });
t('too fast: fake success', r.success === true);
t('bad email rejected', send({ dealId: 'xcaret', lead: lead({ email: 'nope' }) }).success === false);
t('no name rejected', send({ dealId: 'xcaret', lead: lead({ name: '  ' }) }).success === false);
t('bad deal id rejected', send({ dealId: '../x', lead: lead() }).success === false);
t('nothing saved by bots/bad input', JSON.stringify([b.tabs.Clients.rows.length, b.tabs.Trips.rows.length, mail.sent.length]) === before);
t('bad choice values dropped', (() => { send({ dealId: 'xcaret', lead: lead({ email: 'k@k.com', contactMethod: '<script>', adults: '-3' }) });
  const a = b.post({ type: 'crm', token: b.login(), action: 'getAll' }); const k = a.clients.find(c => c.email === 'k@k.com');
  const kt = a.trips.find(x => x.clientId === k.id); return k.contactMethod === '' && kt.adults === ''; })());

// email failure never loses the record
mail.fail = true;
r = send({ dealId: 'xcaret', lead: lead({ email: 'm@m.com' }) });
all = b.post({ type: 'crm', token: b.login(), action: 'getAll' });
t('mail down: saved, emailed false', r.success && r.emailed === false && all.clients.some(c => c.email === 'm@m.com'), r);
mail.fail = false;

// daily limit
b.props.INQUIRY_DAILY_LIMIT = '1';
r = send({ dealId: 'xcaret', lead: lead({ email: 'late@x.com' }) });
t('daily limit -> BUSY, nothing saved', r.success === false && r.error === 'BUSY' && !b.tabs.Clients.rows.some(x => x[2] === 'late@x.com'), r);
b.setNow('2026-12-11T18:00:00Z');
t('limit resets next day', send({ dealId: 'xcaret', lead: lead({ email: 'late@x.com' }) }).success === true);
delete b.props.INQUIRY_DAILY_LIMIT;

// overrides
b.props.INQUIRY_EMAIL_TO = 'someone@x.com'; b.props.INQUIRY_EMAIL_CC = 'none';
send({ dealId: 'xcaret', lead: lead({ email: 'o@x.com' }) });
const last = mail.sent[mail.sent.length - 1];
t('recipient override, cc none means none', last.to === 'someone@x.com' && !('cc' in last), last);

// HTML in answers is escaped in the email
send({ dealId: 'xcaret', lead: lead({ email: 'h@x.com', message: '<img src=x onerror=alert(1)>' }) });
t('html escaped', !/<img/.test(mail.sent[mail.sent.length - 1].htmlBody));

// still locked: other routes need a token
t('getAll still needs token', b.post({ type: 'crm', action: 'getAll' }).auth === false);
t('write lock released', b.ctx.__locks === 0);

console.log('deal inquiry: ' + ok + ' passed, ' + bad + ' failed');
process.exit(bad ? 1 : 0);
