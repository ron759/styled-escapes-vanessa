// Tests for the public deals feed (GET ?route=deals) in apps-script/Code.gs
const { createBackend } = require('./gs-harness');
let ok = 0, bad = 0;
const t = (n, c, extra) => { if (c) ok++; else { bad++; console.log('FAIL:', n, extra !== undefined ? JSON.stringify(extra) : ''); } };

const H = ['ID','Status','Supplier','Title','Tagline','Price line','Details line','Highlight 1','Highlight 2','Highlight 3','Offer terms','Ends','Added','Source','Notes'];
const row = (id, status, ends, extra) => Object.assign([id, status, 'Vacation Express', 'Title ' + id, 'Tag', '$1', 'Det', 'H1', '', 'H3', 'Terms', ends, '2026-12-09', 'SECRET SOURCE', 'SECRET NOTE'], extra || {});

const b = createBackend({ now: '2026-12-10T18:00:00Z', props: { DEALS_SHEET_ID: 'deals' } });
b.tabs.Deals = { rows: [H,
  row('hoteles-xcaret-riviera-maya', 'Approved', '2026-12-14'),
  row('pending-one', 'Pending', '2026-12-30'),
  row('archived-one', 'Archived', '2026-12-30'),
  row('expired-one', 'Approved', '2026-12-09'),
  row('ends-today', 'approved ', '2026-12-10'),
  row('Bad ID!', 'Approved', '2026-12-30'),
  row('hoteles-xcaret-riviera-maya', 'Approved', '2026-12-30'),   // duplicate id
  row('no-date', 'Approved', ''),
  row('us-date', 'Approved', '12/20/2026'),
  row('date-obj', 'Approved', new Date('2026-12-25T12:00:00Z')),
  row('serial-date', 'Approved', 46370),
] };

const getFeed = () => JSON.parse(b.get({ route: 'deals' }));
let f = getFeed();
t('feed ok', f.success === true, f);
const ids = f.deals.map(d => d.id);
t('only approved + unexpired + valid', JSON.stringify(ids) === JSON.stringify(['ends-today', 'hoteles-xcaret-riviera-maya', 'serial-date', 'us-date', 'date-obj']), ids);
t('duplicate id: first row wins', f.deals.find(d => d.id === 'hoteles-xcaret-riviera-maya').ends === '2026-12-14');
t('serial date read as 2026-12-14', f.deals.find(d => d.id === 'serial-date').ends === '2026-12-14');
t('us date normalised', f.deals.find(d => d.id === 'us-date').ends === '2026-12-20');
t('no private fields', !JSON.stringify(f).includes('SECRET') && !('status' in f.deals[0]));
t('empty highlight dropped', JSON.stringify(f.deals[0].highlights) === '["H1","H3"]', f.deals[0].highlights);
t('today in Central', f.today === '2026-12-10');

// Central-time day boundary: 2026-12-15 03:00 UTC is still Dec 14 in Chicago
b.setNow('2026-12-15T03:00:00Z');
t('xcaret still shows late Dec 14 Central', getFeed().deals.some(d => d.id === 'hoteles-xcaret-riviera-maya'));
b.setNow('2026-12-15T07:00:00Z');
t('xcaret gone Dec 15 Central', !getFeed().deals.some(d => d.id === 'hoteles-xcaret-riviera-maya'));

// columns found by header, not position
b.tabs.Deals.rows = [['Title','Ends','Status','ID','Price line'], ['Moved', '2026-12-31', 'Approved', 'moved-cols', '$9']];
f = getFeed();
t('header lookup works when reordered', f.deals.length === 1 && f.deals[0].price === '$9' && f.deals[0].tagline === '', f);

// missing config / bad header -> safe failure, nothing leaked
b.tabs.Deals.rows = [['Foo','Bar'], ['a','b']];
f = getFeed();
t('bad header -> success false, empty', f.success === false && f.deals.length === 0 && !f.error, f);
delete b.props.DEALS_SHEET_ID;
// DEALS_SHEET_ID is read per request, so removing it fails safely
t('no sheet id -> success false', getFeed().success === false);

// other GETs unchanged
t('plain GET still empty', b.get({}) === '');
t('unknown route empty', b.get({ route: 'clients' }) === '');

// cache: second call served from cache even after the sheet changes
const store = {};
b.ctx.CacheService = { getScriptCache: () => ({ get: k => store[k] || null, put: (k, v) => { store[k] = v; } }) };
b.props.DEALS_SHEET_ID = 'deals';
b.setNow('2026-12-10T18:00:00Z');
b.tabs.Deals.rows = [H, row('a-deal', 'Approved', '2026-12-31')];
t('cached first call', getFeed().deals.length === 1);
b.tabs.Deals.rows = [H];
t('served from cache', getFeed().deals.length === 1);
t('failure not cached', (() => { for (const k in store) delete store[k]; b.tabs.Deals.rows = [['x'], ['y']]; getFeed(); return Object.keys(store).length === 0; })());

// POST routes untouched
t('crm login still works', !!b.login());

console.log(`deals feed: ${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
