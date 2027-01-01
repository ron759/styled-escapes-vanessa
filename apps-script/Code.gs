// ================================================================
// Styled Escapes by Vanessa — GAS Proxy
// Handles: AI follow-up drafts, social content, CRM (Google Sheets)
// ================================================================
//
// SETUP INSTRUCTIONS:
//
// 1. Go to script.google.com → New Project → paste this code
// 2. Click Project Settings (gear icon) → Script Properties
//    → Add property:  ANTHROPIC_API_KEY  =  sk-ant-xxxxxxxx
//    → Add property:  CRM_SHEET_ID       =  (your Google Sheet ID)
//    → Add property:  PROXY_SECRET       =  (a long random string you invent,
//                                            e.g. "se-v2-xK9mP3rQ7wL" — same
//                                            value must be in all HTML files
//                                            as PROXY_SECRET)
//    → Add property:  CRM_PASSWORD       =  (Vanessa's chosen CRM login password)
//    → Add property:  SESSION_KEY        =  (a second long random string, DIFFERENT
//                                            from PROXY_SECRET — signs login tokens)
//    → Add property:  REQUIRE_TOKEN      =  true  (set to "false" to roll back to
//                                            the old behavior instantly)
//    → Add property:  AI_DAILY_LIMIT     =  50  (optional — default is 50 if omitted;
//                                            raise or lower this if needed)
//    → Add property:  DEALS_SHEET_ID     =  (ID of the "Styled Escapes Deal Queue"
//                                            sheet; feeds deals.html and deal.html
//                                            through GET ?route=deals)
//    → Optional:      INQUIRY_EMAIL_TO / INQUIRY_EMAIL_CC / SITE_URL /
//                     INQUIRY_DAILY_LIMIT / CHATBOT_EMAIL_DAILY_LIMIT
//                     (deal inquiry and chatbot emails; see the "Deal inquiry"
//                     and "Chatbot lead" sections for defaults)
//    → Deal inquiries and chatbot leads send email with MailApp: the first deploy after adding
//      them asks you to approve "Send email as you". Approve it once.
//
// 3. Create a Google Sheet:
//    → Go to sheets.google.com → New blank spreadsheet
//    → Name it "Styled Escapes CRM"
//    → Copy the ID from the URL:
//      https://docs.google.com/spreadsheets/d/  <<THIS PART>>  /edit
//    → Paste that ID into Script Properties as CRM_SHEET_ID
//
// 4. The script will auto-create the sheet headers on first use.
//
// 5. Click Deploy → New Deployment
//    → Type: Web App
//    → Execute as: Me
//    → Who has access: Anyone
//    → Click Deploy → Copy the Web App URL
//
// 6. Paste the Web App URL into all HTML files as YOUR_GAS_WEB_APP_URL
// 7. Paste your PROXY_SECRET value into all HTML files as YOUR_PROXY_SECRET
// ================================================================

const PROPS         = PropertiesService.getScriptProperties();
const ANTHROPIC_KEY = PROPS.getProperty('ANTHROPIC_API_KEY');
const CRM_SHEET_ID  = PROPS.getProperty('CRM_SHEET_ID');
const PROXY_SECRET  = PROPS.getProperty('PROXY_SECRET');
const CRM_PASSWORD  = PROPS.getProperty('CRM_PASSWORD');
const SESSION_KEY   = PROPS.getProperty('SESSION_KEY');
const REQUIRE_TOKEN = PROPS.getProperty('REQUIRE_TOKEN') === 'true';
const TOKEN_TTL_MS  = 12 * 60 * 60 * 1000; // 12 hours

// Sheet tab names
const TAB_CLIENTS        = 'Clients';
const TAB_TODOS          = 'Todos';
const TAB_NOTES          = 'Notes';
const TAB_TRIPS          = 'Trips';
const TAB_ITINERARIES    = 'Itineraries';
const TAB_ITINERARY_DAYS = 'ItineraryDays';

// ── CORS headers helper ──────────────────────────────────────────
function corsOutput(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

// ── Main entry point ─────────────────────────────────────────────
function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);

    // ── Secret validation ────────────────────────────────────────
    // If PROXY_SECRET is set in Script Properties, every request
    // must include a matching 'secret' field or it is rejected.
    if (PROXY_SECRET && data.secret !== PROXY_SECRET) {
      return corsOutput({ success: false, error: 'Unauthorized' });
    }

    // ── Session token check (deny by default) ────────────────────
    // Only the routes in isPublicRoute() work without a login token.
    // REQUIRE_TOKEN=false (Script Property) turns enforcement off.
    if (REQUIRE_TOKEN && !isPublicRoute(data) && !validToken(data.token)) {
      return corsOutput({ success: false, error: 'AUTH', auth: false });
    }

    // Route by type
    if (data.type === 'crmAuth') {
      return handleCrmAuth(data.password);
    } else if (data.type === 'crm') {
      return handleCRM(data);
    } else if (data.type === 'itinerary') {
      return handleItinerary(data);
    } else if (data.type === 'content') {
      const text = generateContent(data.prompt);
      return corsOutput({ success: true, text });
    } else {
      // Default: AI follow-up email draft
      const draft = generateFollowUp(data);
      return corsOutput({ success: true, draft });
    }

  } catch (err) {
    return corsOutput({ success: false, error: err.message });
  }
}

// ================================================================
// PUBLIC DEALS FEED  (GET  <web app url>?route=deals)
// Reads the "Deals" tab of the Deal Queue sheet (Script Property
// DEALS_SHEET_ID) and returns only rows whose Status is Approved and
// whose Ends date is today or later (Central time). Read-only, no
// secret or login needed, and it returns only the fields the website
// shows: never Source or Notes. Cached for 5 minutes.
// This block replaces the old one-line doGet().
// ================================================================
const DEALS_TAB       = 'Deals';
const DEALS_TZ        = 'America/Chicago';
const DEALS_CACHE_KEY = 'dealsFeed_v1';
const DEALS_CACHE_SEC = 300;
// Sheet header -> field name in the feed. Columns are found by header,
// so they can be reordered in the sheet without breaking anything.
const DEALS_HEADER_MAP = {
  'id': 'id', 'status': 'status', 'supplier': 'supplier', 'title': 'title',
  'tagline': 'tagline', 'price line': 'price', 'details line': 'details',
  'highlight 1': 'h1', 'highlight 2': 'h2', 'highlight 3': 'h3',
  'offer terms': 'terms', 'ends': 'ends'
};

function doGet(e) {
  const route = (e && e.parameter && e.parameter.route) || '';
  if (route === 'deals') {
    return ContentService.createTextOutput(dealsFeedJson())
      .setMimeType(ContentService.MimeType.JSON);
  }
  // Anything else: empty response, no information about the service
  return ContentService.createTextOutput('').setMimeType(ContentService.MimeType.TEXT);
}

function dealsFeedJson() {
  const cache = dealsCache();
  if (cache) {
    const hit = cache.get(DEALS_CACHE_KEY);
    if (hit) return hit;
  }
  let out;
  try {
    out = JSON.stringify({ success: true, today: dealsToday(), deals: readApprovedDeals() });
  } catch (err) {
    // Don't cache failures, and don't leak details publicly
    console.error('deals feed: ' + err.message);
    return JSON.stringify({ success: false, deals: [] });
  }
  if (cache) { try { cache.put(DEALS_CACHE_KEY, out, DEALS_CACHE_SEC); } catch (e) {} }
  return out;
}

function dealsCache() {
  try { return (typeof CacheService !== 'undefined' && CacheService.getScriptCache) ? CacheService.getScriptCache() : null; }
  catch (e) { return null; }
}

function dealsToday() { return Utilities.formatDate(new Date(), DEALS_TZ, 'yyyy-MM-dd'); }

// Accepts a Sheets date or date serial, "2026-12-14", or "12/14/2026". Returns yyyy-MM-dd or ''.
function dealsDateStr(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, DEALS_TZ, 'yyyy-MM-dd');
  }
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    // A Sheets date serial (days since 1899-12-30), e.g. when the column's
    // format is Number with a date pattern
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return m[3] + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2);
  return '';
}

function dealsText(v, max) {
  return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

function readApprovedDeals() {
  const id = PropertiesService.getScriptProperties().getProperty('DEALS_SHEET_ID');
  if (!id) throw new Error('DEALS_SHEET_ID not set');
  const sh = SpreadsheetApp.openById(id).getSheetByName(DEALS_TAB);
  if (!sh) throw new Error('Deals tab missing');
  const rows = sh.getDataRange().getValues();
  if (rows.length < 2) return [];

  const col = {};
  rows[0].forEach(function (h, i) {
    const key = DEALS_HEADER_MAP[String(h).trim().toLowerCase()];
    if (key && !(key in col)) col[key] = i;
  });
  if (!('id' in col) || !('status' in col) || !('title' in col) || !('ends' in col)) {
    throw new Error('Deals header row is missing ID, Status, Title or Ends');
  }
  const get = function (r, k) { return (k in col) ? r[col[k]] : ''; };

  const today = dealsToday();
  const seen = {};
  const deals = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (dealsText(get(r, 'status'), 20).toLowerCase() !== 'approved') continue;
    const dealId = dealsText(get(r, 'id'), 80).toLowerCase();
    // An ID belongs to its first Approved row, even once that row expires
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(dealId) || seen[dealId]) continue;
    seen[dealId] = true;
    const title = dealsText(get(r, 'title'), 120);
    const ends = dealsDateStr(get(r, 'ends'));
    if (!title || !ends || ends < today) continue;
    deals.push({
      id: dealId,
      supplier: dealsText(get(r, 'supplier'), 60),
      title: title,
      tagline: dealsText(get(r, 'tagline'), 200),
      price: dealsText(get(r, 'price'), 80),
      details: dealsText(get(r, 'details'), 160),
      highlights: ['h1', 'h2', 'h3'].map(function (k) { return dealsText(get(r, k), 200); })
                                    .filter(function (s) { return s; }),
      terms: dealsText(get(r, 'terms'), 1500),
      ends: ends
    });
  }
  // Soonest-ending first, so the most urgent deal leads the page
  deals.sort(function (a, b) { return a.ends < b.ends ? -1 : a.ends > b.ends ? 1 : 0; });
  return deals.slice(0, 50);
}
// ===================== END PUBLIC DEALS FEED =====================



// ================================================================
// Session tokens — stateless, signed with SESSION_KEY
// ================================================================
// token = <expiryMs>.<HMAC-SHA256(expiryMs, SESSION_KEY), web-safe base64>
// Issued by handleCrmAuth on a correct password; sent back by the
// CRM and itinerary builder as data.token. Nothing is stored.
// Changing SESSION_KEY instantly logs everyone out.

function signToken(expMs) {
  const sig = Utilities.computeHmacSha256Signature(String(expMs), SESSION_KEY);
  return Utilities.base64EncodeWebSafe(sig);
}

function makeToken() {
  if (!SESSION_KEY) return null;
  const exp = Date.now() + TOKEN_TTL_MS;
  return exp + '.' + signToken(exp);
}

function validToken(t) {
  if (!SESSION_KEY || typeof t !== 'string') return false;
  const i = t.indexOf('.');
  if (i < 1) return false;
  const exp = t.slice(0, i);
  const sig = t.slice(i + 1);
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  const good = signToken(exp);
  if (sig.length !== good.length) return false;
  let diff = 0;                       // constant-time compare
  for (let k = 0; k < good.length; k++) diff |= sig.charCodeAt(k) ^ good.charCodeAt(k);
  return diff === 0;
}

// Routes that work WITHOUT a token (public pages use these).
// Everything not listed here requires a valid token.
function isPublicRoute(d) {
  if (d.type === 'crmAuth') return true;                                  // login itself
  if (d.type === 'crm' && (d.action === 'chatbotLead' || d.action === 'leadCapture' || d.action === 'dealInquiry')) return true;
  if (d.type === 'itinerary' && d.action === 'getItinerary') return true;  // client share link
  if (!d.type) return true;                                               // chatbot AI follow-up draft
  return false;
}

// ================================================================
// CRM Authentication — server-side password check with lockout
// ================================================================
// Lockout: 5 failed attempts within any window locks the account
// for 15 minutes. Counter resets on successful login.
// State stored in Script Properties:
//   LOGIN_FAIL_COUNT    — integer, number of consecutive failures
//   LOGIN_LOCKOUT_UNTIL — ISO timestamp, empty if not locked
// ================================================================

function handleCrmAuth(password) {
  const MAX_ATTEMPTS    = 5;
  const LOCKOUT_MINUTES = 15;

  const now          = new Date();
  const lockoutUntil = PROPS.getProperty('LOGIN_LOCKOUT_UNTIL');
  const failCount    = parseInt(PROPS.getProperty('LOGIN_FAIL_COUNT') || '0', 10);

  // ── Check if currently locked out ───────────────────────────
  if (lockoutUntil) {
    const lockoutTime = new Date(lockoutUntil);
    if (now < lockoutTime) {
      const minsLeft = Math.ceil((lockoutTime - now) / 60000);
      return corsOutput({
        success:  false,
        locked:   true,
        message:  'Too many failed attempts. Try again in ' + minsLeft + ' minute' + (minsLeft === 1 ? '' : 's') + '.'
      });
    } else {
      // Lockout expired — clear it
      PROPS.deleteProperty('LOGIN_LOCKOUT_UNTIL');
      PROPS.setProperty('LOGIN_FAIL_COUNT', '0');
    }
  }

  // ── Check password ───────────────────────────────────────────
  if (!CRM_PASSWORD) {
    return corsOutput({ success: false, message: 'CRM_PASSWORD not configured in Script Properties.' });
  }

  if (password === CRM_PASSWORD) {
    // Success — reset fail counter
    PROPS.setProperty('LOGIN_FAIL_COUNT', '0');
    PROPS.deleteProperty('LOGIN_LOCKOUT_UNTIL');
    return corsOutput({ success: true, token: makeToken() });
  }

  // ── Wrong password — increment counter ───────────────────────
  const newCount = failCount + 1;
  const remaining = MAX_ATTEMPTS - newCount;

  if (newCount >= MAX_ATTEMPTS) {
    const lockUntil = new Date(now.getTime() + LOCKOUT_MINUTES * 60 * 1000);
    PROPS.setProperty('LOGIN_LOCKOUT_UNTIL', lockUntil.toISOString());
    PROPS.setProperty('LOGIN_FAIL_COUNT', String(newCount));
    return corsOutput({
      success:  false,
      locked:   true,
      message:  'Too many failed attempts. Account locked for ' + LOCKOUT_MINUTES + ' minutes.'
    });
  }

  PROPS.setProperty('LOGIN_FAIL_COUNT', String(newCount));
  return corsOutput({
    success:   false,
    locked:    false,
    remaining: remaining,
    message:   'Incorrect password. ' + remaining + ' attempt' + (remaining === 1 ? '' : 's') + ' remaining.'
  });
}

// ================================================================
// CRM — Google Sheets backend
// ================================================================
// Client row columns (0-indexed):
//   0: id  1: name  2: email  3: phone  4: address
//   5: bday  6: source  7: interests (JSON array)  8: general_notes  9: created
//
// Todos row columns:
//   0: id  1: clientId  2: text  3: due  4: done  5: created
//
// Notes row columns:
//   0: id  1: clientId  2: text  3: date

function handleCRM(data) {
  ensureSheets();
  if (data.action === 'getAll') return crmDispatch(data);   // read-only: no lock

  // Every write runs under one script lock so overlapping saves (e.g. a chatbot
  // lead landing while Vanessa saves) can't hit the wrong sheet row.
  const lock = LockService.getScriptLock();
  let out;
  lock.waitLock(20000);
  try {
    out = crmDispatch(data);
  } finally {
    lock.releaseLock();
  }
  // The lead is saved by now. The AI draft and email are slow, so they run
  // after the lock is released, and if they fail the lead is still in the CRM.
  if (data.action === 'chatbotLead') return corsOutput(finishChatbotLead(data, out));
  return out;
}

function crmDispatch(data) {
  switch (data.action) {

    case 'getAll':
      return corsOutput({
        success: true,
        clients: getClients(),
        todos:   getTodos(),
        notes:   getNotes(),
        trips:   getTrips()
      });

    case 'addClient': {
      const c = data.client;
      getSheet(TAB_CLIENTS).appendRow([
        c.id, c.name, c.email||'', c.phone||'', c.address||'',
        c.bday||'', c.source||'', JSON.stringify(c.interests||[]),
        c.general_notes||'', c.created || nowStr(),
        clip(c.bestTimeToContact, 20), clip(c.contactMethod, 20)
      ]);
      return corsOutput({ success: true });
    }

    case 'updateClient': {
      const c = data.client;
      const sheet = getSheet(TAB_CLIENTS);
      const row = findRow(sheet, c.id);
      if (row < 0) return corsOutput({ success: false, error: 'Client not found' });
      // New contact fields: keep what's in the sheet if the page didn't send them
      // (an older cached copy of the CRM page won't).
      const oldRow = sheet.getRange(row, 1, 1, 12).getValues()[0];
      const bestTime = c.bestTimeToContact !== undefined ? clip(c.bestTimeToContact, 20) : cellStr(oldRow, 10);
      const method   = c.contactMethod     !== undefined ? clip(c.contactMethod, 20)     : cellStr(oldRow, 11);
      sheet.getRange(row, 1, 1, 12).setValues([[
        c.id, c.name, c.email||'', c.phone||'', c.address||'',
        c.bday||'', c.source||'', JSON.stringify(c.interests||[]),
        c.general_notes||'', c.created||nowStr(), bestTime, method
      ]]);
      return corsOutput({ success: true });
    }

    case 'deleteClient': {
      const id = data.id;
      deleteRowById(getSheet(TAB_CLIENTS), id);
      // Also delete all todos and notes for this client
      deleteRowsByClientId(getSheet(TAB_TODOS), id);
      deleteRowsByClientId(getSheet(TAB_NOTES), id);
      deleteRowsByClientId(getSheet(TAB_TRIPS), id);
      return corsOutput({ success: true });
    }

    case 'addTodo': {
      const t = data.todo;
      getSheet(TAB_TODOS).appendRow([
        t.id, t.clientId, t.text, t.due||'',
        t.done ? 'true' : 'false', nowStr(),
        clip(t.tripId, 60), clip(t.autoKey, 60)
      ]);
      return corsOutput({ success: true });
    }

    case 'updateTodo': {
      const t = data.todo;
      const sheet = getSheet(TAB_TODOS);
      const row = findRow(sheet, t.id);
      if (row < 0) return corsOutput({ success: false, error: 'Todo not found' });
      const old = sheet.getRange(row, 1, 1, 8).getValues()[0];
      const wasDone = String(old[4]) === 'true';
      // Keep the trip link even if an older page copy didn't send it
      const tripId  = t.tripId  !== undefined ? clip(t.tripId, 60)  : cellStr(old, 6);
      const autoKey = t.autoKey !== undefined ? clip(t.autoKey, 60) : cellStr(old, 7);
      sheet.getRange(row, 1, 1, 8).setValues([[
        t.id, t.clientId, t.text, t.due||'',
        t.done ? 'true' : 'false', t.created||nowStr(), tripId, autoKey
      ]]);
      const out = { success: true };
      if (t.done && !wasDone && tripId) {
        Object.assign(out, onTripTodoCompleted(tripId, autoKey));
      }
      return corsOutput(out);
    }

    case 'deleteTodo': {
      deleteRowById(getSheet(TAB_TODOS), data.id);
      return corsOutput({ success: true });
    }

    case 'addNote': {
      const n = data.note;
      getSheet(TAB_NOTES).appendRow([
        n.id, n.clientId, n.text, n.date||nowStr()
      ]);
      return corsOutput({ success: true });
    }

    case 'deleteNote': {
      deleteRowById(getSheet(TAB_NOTES), data.id);
      return corsOutput({ success: true });
    }

    // ── Trips ───────────────────────────────────────────────────
    case 'addTrip':    return corsOutput(addTripAction(data.trip));
    case 'updateTrip': return corsOutput(updateTripAction(data.trip));
    case 'deleteTrip': return corsOutput(deleteTripAction(data.id));
    case 'ensureSchema': return corsOutput({ success: true, message: ensureSchema() });

    // ── Public forms (quizzes, landing page): create-or-update ────
    // Replaces the old getAll + addClient + addNote/addTodo sequence,
    // so public pages never read the client list.
    // Accepts { lead:{ firstName,lastName,name,email,phone }, source,
    //   interests:[], generalNotes, note, todo:{ text, dueDays } }
    case 'leadCapture': {
      const L          = data.lead || {};
      const emailLower = String(L.email || '').trim().toLowerCase();
      if (!emailLower || emailLower.length > 200 || emailLower.indexOf('@') < 1) {
        return corsOutput({ success: false, error: 'Valid email required' });
      }
      const clip = (v, n) => String(v == null ? '' : v).slice(0, n);
      const name = clip(L.name || ((L.firstName || '') + ' ' + (L.lastName || '')).trim() || 'Unknown', 120);
      const source    = clip(data.source, 80) || 'Website';
      const interests = (Array.isArray(data.interests) ? data.interests : []).slice(0, 10).map(x => clip(x, 40));
      const ts        = nowStr();

      {
        const existing = getClients().find(c => (c.email || '').trim().toLowerCase() === emailLower) || null;
        let clientId;

        if (existing) {
          clientId = existing.id;
          const merged = Array.from(new Set([...(existing.interests || []), ...interests]));
          const phone  = existing.phone || clip(L.phone, 40);
          const sheet  = getSheet(TAB_CLIENTS);
          const row    = findRow(sheet, clientId);
          if (row > 0) {
            sheet.getRange(row, 1, 1, 10).setValues([sheetSafeRow([
              existing.id, existing.name, existing.email || '', phone,
              existing.address || '', existing.bday || '', existing.source || '',
              JSON.stringify(merged), existing.general_notes || '', existing.created || ts
            ])]);
          }
        } else {
          clientId = genId();
          getSheet(TAB_CLIENTS).appendRow(sheetSafeRow([
            clientId, name, clip(L.email, 200), clip(L.phone, 40), '', '', source,
            JSON.stringify(interests), clip(data.generalNotes, 1000), ts
          ]));
        }

        if (data.note) {
          getSheet(TAB_NOTES).appendRow(sheetSafeRow([genId(), clientId, clip(data.note, 2000), ts]));
        }
        if (data.todo && data.todo.text) {
          const due = new Date();
          due.setDate(due.getDate() + (Number(data.todo.dueDays) || 1));
          const dueStr = due.getFullYear() + '-' +
            String(due.getMonth() + 1).padStart(2, '0') + '-' +
            String(due.getDate()).padStart(2, '0');
          getSheet(TAB_TODOS).appendRow(sheetSafeRow([genId(), clientId, clip(data.todo.text, 300), dueStr, 'false', ts]));
        }
        // Quizzes also email Vanessa, like the chatbot and deal inquiries do.
        let emailed;
        const quiz = quizLeadInfo(data.quiz);
        if (quiz) {
          emailed = sendQuizLeadEmail({
            name: (existing && existing.name) || name, email: clip(L.email, 200),
            quiz: quiz.quiz, result: quiz.result, isNew: !existing,
            todo: !!(data.todo && data.todo.text)
          });
        }
        // Deliberately returns no client data.
        const out = { success: true, isNew: !existing };
        if (quiz) out.emailed = emailed;
        return corsOutput(out);
      }
    }

    // ── Deal inquiry: public form behind "Book with Vanessa" ──
    case 'dealInquiry': return corsOutput(dealInquiryAction(data));

    // ── Chatbot: create-or-update from a chatbot submission ─────
    // Accepts { action:'chatbotLead', lead: { name, email, phone,
    //   destination, dates, travelers, budget }, interests, wantDraft }
    // Handles the duplicate check + write atomically on the server
    // so the chatbot doesn't need two round-trips. Returns a plain object:
    // handleCRM passes it to finishChatbotLead (AI draft + email to Vanessa).
    // Older copies of the page send followUpText instead of wantDraft.
    case 'chatbotLead': {
      const lead        = data.lead        || {};
      const followUpTxt = data.followUpText || '';
      const interests   = data.interests   || [];

      const emailLower = (lead.email || '').trim().toLowerCase();
      const timestamp  = nowStr();

      const tripSummary =
        'Trip Inquiry — submitted via chatbot on ' + timestamp + '\n' +
        '──────────────────────────────\n' +
        'Destination:  ' + (lead.destination || 'Not provided') + '\n' +
        'Travel dates: ' + (lead.dates       || 'Not provided') + '\n' +
        'Travelers:    ' + (lead.travelers   || 'Not provided') + '\n' +
        'Budget:       ' + (lead.budget      || 'Not provided');

      const followUpNote =
        'AI Follow-Up Draft — ' + timestamp + '\n' +
        '──────────────────────────────\n' +
        (followUpTxt || 'Not generated');

      // Check for existing client by email
      let existingClient = null;
      if (emailLower) {
        const all = getClients();
        existingClient = all.find(c => (c.email || '').trim().toLowerCase() === emailLower) || null;
      }

      let clientId;

      if (existingClient) {
        // ── UPDATE: merge interests, fill missing phone ──────────
        clientId = existingClient.id;

        const merged = Array.from(new Set([...(existingClient.interests || []), ...interests]));
        existingClient.interests = merged;
        if (lead.phone && !existingClient.phone) existingClient.phone = lead.phone;

        const sheet = getSheet(TAB_CLIENTS);
        const row   = findRow(sheet, clientId);
        if (row > 0) {
          sheet.getRange(row, 1, 1, 10).setValues([sheetSafeRow([
            existingClient.id,
            existingClient.name,
            existingClient.email   || '',
            existingClient.phone   || '',
            existingClient.address || '',
            existingClient.bday    || '',
            existingClient.source  || '',
            JSON.stringify(existingClient.interests),
            existingClient.general_notes || '',
            existingClient.created       || timestamp
          ])]);
        }

      } else {
        // ── CREATE: new client record ────────────────────────────
        clientId = genId();
        getSheet(TAB_CLIENTS).appendRow(sheetSafeRow([
          clientId,
          lead.name    || 'Unknown',
          lead.email   || '',
          lead.phone   || '',
          '',                          // address
          '',                          // bday
          'Chatbot',                   // source
          JSON.stringify(interests),
          '',                          // general_notes
          timestamp                    // created
        ]));
      }

      // ── Write trip summary note ──────────────────────────────
      getSheet(TAB_NOTES).appendRow(sheetSafeRow([genId(), clientId, tripSummary, timestamp]));

      // ── Write follow-up draft note ───────────────────────────
      if (followUpTxt) {
        getSheet(TAB_NOTES).appendRow(sheetSafeRow([genId(), clientId, followUpNote, timestamp]));
      }

      // ── Trip: the chatbot answers become a Trip on this client ──
      // Free-text answers are kept as-is in chatbotRaw; Vanessa turns them into
      // real dates/budget/travelers on the first call. A repeat submit within
      // CHATBOT_MERGE_HOURS joins the first trip instead of creating another.
      const submission = {
        at:          nowIso(),
        name:        clip(lead.name, 120),
        email:       clip(lead.email, 200),
        phone:       clip(lead.phone, 40),
        destination: clip(lead.destination, 500),
        dates:       clip(lead.dates, 500),
        travelers:   clip(lead.travelers, 500),
        budget:      clip(lead.budget, 500)
      };
      const clientObj = { id: clientId, name: lead.name || (existingClient && existingClient.name) || 'new lead' };
      const inquiryText = 'Follow up with ' + (lead.name || 'new lead') +
        ' — chatbot inquiry re: ' + (lead.destination || 'trip');

      let tripId;
      const recent = findRecentChatbotTrip(clientId);
      if (recent) {
        const found = findTrip(recent.id);
        const raw = Array.isArray(found.trip.chatbotRaw) ? found.trip.chatbotRaw : [];
        raw.push(submission);
        found.trip.chatbotRaw = raw;
        found.trip.updatedAt = nowIso();
        found.trip.lastActivityAt = found.trip.updatedAt;
        writeTrip(found.sheet, found.row, found.trip);
        tripId = found.trip.id;
        // Make sure there is still an open follow-up for this client
        const open = getAutoTodos(tripId).some(function(t) { return t.autoKey === 'inquiry-followup' && !t.done; });
        if (!open) createAutoTodo(found.trip, 'inquiry-followup', inquiryText, addDaysStr(todayStr(), 1));
      } else {
        const now = nowIso();
        const trip = {};
        TRIP_COLS.forEach(function(c) { trip[c] = ''; });
        trip.details = {}; trip.childAges = [];
        trip.id = genId();
        trip.clientId = clientId;
        trip.createdVia = 'chatbot';
        trip.createdAt = now; trip.updatedAt = now;
        trip.status = 'Inquiry'; trip.statusChangedAt = now; trip.lastActivityAt = now;
        trip.source = 'Website chatbot';
        trip.destination = clip(lead.destination, 1000) || 'Chatbot inquiry';
        trip.chatbotRaw = [submission];
        trip.title = tripTitle(trip);
        getSheet(TAB_TRIPS).appendRow(tripToRow(trip));
        runTripAutomation(trip, null, clientObj, { inquiryText: inquiryText });
        tripId = trip.id;
      }

      return { success: true, clientId, tripId, isNew: !existingClient, merged: !!recent, submission };
    }

    default:
      return corsOutput({ success: false, error: 'Unknown CRM action: ' + data.action });
  }
}



// ================================================================
// Trips — schema, rows, routes, automations
// ================================================================
// Sheets are read/written by column POSITION. TRIP_COLS is the single
// source of truth for the Trips tab; add new columns at the END only.

const SCHEMA_VERSION = '3';
const TZ = 'America/Chicago';

const TRIP_COLS = [
  'id','clientId','title','createdVia','createdAt','updatedAt',
  'status','statusChangedAt','lastActivityAt','lostReason',
  'tripType','destination','occasion','occasionDate','source',
  'adults','children','childAges','travelerNames','accessibility','accessibilityNotes',
  'travelStart','travelEnd','dateFlex','dateFlexNotes','tripLength','bookingTimeline',
  'budgetMin','budgetMax','budgetBasis','budgetFirmness','departFrom','passports','insurance','rentalCar',
  'mustHaves','dealbreakers','pastTrips','dietary',
  'callNotes','nextStep','nextStepDate',
  'depositDate','finalPaymentDate',
  'details','chatbotRaw',
  'travelYear','travelSeason','estDates'
];
const TRAVEL_SEASONS = ['Peak','Off-Peak','Shoulder','Anytime'];
const TRIP_DATE_COLS = ['occasionDate','travelStart','travelEnd','nextStepDate','depositDate','finalPaymentDate'];
const TRIP_JSON_COLS = ['childAges','details','chatbotRaw'];
// Fields the browser may NOT set (the server owns them)
const TRIP_SERVER_COLS = ['id','clientId','title','createdVia','createdAt','updatedAt','statusChangedAt','lastActivityAt','chatbotRaw'];

const TRIP_STATUSES = ['Inquiry','Gathering info','Quoting','Proposal sent','Booked',
                       'Deposit paid','Final payment due','Traveling','Completed','Not now / Lost'];
const STATUS_LOST = 'Not now / Lost';

// Todos the server creates for a stage. days = days after the stage change.
const STAGE_TODOS = {
  'Proposal sent': { key: 'proposal-followup', days: 5 },
  'Booked':        { key: 'booked-mycc',       days: 3 },
  'Completed':     { key: 'review-request',    days: 7 }
};
const PAYMENT_LEAD_DAYS     = 5;   // payment reminders land this many days before the date
const PROPOSAL_REPEAT_CAP   = 0;   // 0 = repeat every 5 days until the stage changes; N = at most N follow-ups
const CHATBOT_MERGE_HOURS   = 24;  // a repeat chatbot submit inside this window joins the first trip

function ensureSchema() {
  const ss = SpreadsheetApp.openById(CRM_SHEET_ID);
  const done = [];

  const addCols = function(tab, names) {
    const sh = ss.getSheetByName(tab);
    if (!sh) return;
    const lastCol = Math.max(sh.getLastColumn(), 1);
    const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
    names.forEach(function(n, i) {
      if (headers[i] === n) return;
      if (headers[i] === '' || headers[i] === undefined) {
        sh.getRange(1, i + 1).setValue(n);
        done.push(tab + '.' + n);
      }
    });
    sh.getRange(1, 1, 1, names.length)
      .setBackground('#1A4A5C').setFontColor('#FFFFFF').setFontWeight('bold');
  };

  addCols(TAB_CLIENTS, ['id','name','email','phone','address','bday','source','interests','general_notes','created','bestTimeToContact','contactMethod']);
  addCols(TAB_TODOS,   ['id','clientId','text','due','done','created','tripId','autoKey']);
  addCols(TAB_ITINERARIES, ['id','clientId','title','destination','tripType','startDate','endDate',
    'travelers','flightOut','flightReturn','accommodation','confirmationNumbers',
    'importantNumbers','vanessaNotes','status','created','updated','tripId']);

  let trips = ss.getSheetByName(TAB_TRIPS);
  if (!trips) {
    trips = ss.insertSheet(TAB_TRIPS);
    trips.getRange(1, 1, 1, TRIP_COLS.length).setValues([TRIP_COLS]);
    trips.setFrozenRows(1);
    trips.getRange(1, 1, 1, TRIP_COLS.length)
      .setBackground('#1A4A5C').setFontColor('#FFFFFF').setFontWeight('bold');
    // Plain text everywhere so Sheets never turns dates/IDs into other types
    trips.getRange(2, 1, Math.max(trips.getMaxRows() - 1, 1), TRIP_COLS.length).setNumberFormat('@');
    done.push('Trips tab');
  } else {
    addCols(TAB_TRIPS, TRIP_COLS);
  }
  PROPS.setProperty('SCHEMA_VERSION', SCHEMA_VERSION);
  return done.length ? 'Added: ' + done.join(', ') : 'Schema already up to date';
}

// ── small helpers ────────────────────────────────────────────────
function cellStr(row, i) {
  const v = row[i];
  return (v === undefined || v === null) ? '' : String(v);
}
function clip(v, n) {
  return String(v === undefined || v === null ? '' : v).slice(0, n);
}
// Formula guard for anything a public form can put in a cell. A text value
// that starts with = + - @ or a tab/return would be read by Sheets as a
// formula, so it gets Sheets' own quote prefix ('), which marks the cell as
// plain text. Sheets doesn't show that apostrophe or return it on read, so
// normal values look exactly the same. Numbers, dates and booleans pass as is.
function sheetSafe(v) {
  return (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v;
}
function sheetSafeRow(row) { return row.map(sheetSafe); }
function nowIso() { return new Date().toISOString(); }
function todayStr() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function addDaysStr(dateStr, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr));
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
  return d.toISOString().slice(0, 10);
}
function validDateStr(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')); }

// ── Row <-> object ───────────────────────────────────────────────
function tripFromRow(r) {
  const t = {};
  TRIP_COLS.forEach(function(c, i) {
    const raw = r[i];
    if (TRIP_DATE_COLS.indexOf(c) >= 0)      t[c] = toDateStr(raw);
    else if (c === 'details')                 t[c] = safeParseJSON(raw, {}) || {};
    else if (c === 'chatbotRaw')              t[c] = safeParseJSON(raw, null);
    else if (c === 'childAges')               t[c] = safeParseJSON(raw, []) || [];
    else if (raw instanceof Date)             t[c] = raw.toISOString();   // if Sheets ever turns a timestamp into a date cell
    else                                      t[c] = cellStr(r, i);
  });
  return t;
}
function tripToRow(t) {
  return TRIP_COLS.map(function(c) {
    const v = t[c];
    if (TRIP_JSON_COLS.indexOf(c) >= 0) {
      if (v === undefined || v === null || v === '') return '';
      return typeof v === 'string' ? v : JSON.stringify(v);
    }
    return v === undefined || v === null ? '' : sheetSafe(v);
  });
}
function getTrips() {
  const sheet = getSheet(TAB_TRIPS);
  const rows = sheet.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    if (!rows[i][0]) continue;
    out.push(tripFromRow(rows[i]));
  }
  return out;
}
function findTrip(id) {
  const sheet = getSheet(TAB_TRIPS);
  const row = findRow(sheet, id);
  if (row < 0) return null;
  return { sheet: sheet, row: row, trip: tripFromRow(sheet.getRange(row, 1, 1, TRIP_COLS.length).getValues()[0]) };
}
function writeTrip(sheet, row, trip) {
  sheet.getRange(row, 1, 1, TRIP_COLS.length).setValues([tripToRow(trip)]);
}

// "Western Caribbean cruise, Mar 2027"
function tripTitle(t) {
  const dest = String(t.destination || '').trim() || 'New trip';
  const type = String(t.tripType || '').trim();
  const word = type === 'Cruise' ? 'cruise' : type === 'All-Inclusive' ? 'all-inclusive' : '';
  let title = dest;
  if (word && dest.toLowerCase().indexOf(word) < 0) title += ' ' + word;
  const m = /^(\d{4})-(\d{2})/.exec(String(t.travelStart || ''));
  if (m) {
    const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m[2] - 1];
    if (mon) title += ', ' + mon + ' ' + m[1];
  } else if (/^\d{4}$/.test(String(t.travelYear || ''))) {
    title += ', ' + t.travelYear;
  }
  return title;
}

// Copy the allowed browser-sent fields onto a trip object (cleaned + length-limited)
function applyTripFields(trip, input) {
  TRIP_COLS.forEach(function(c) {
    if (TRIP_SERVER_COLS.indexOf(c) >= 0) return;
    if (input[c] === undefined) return;
    let v = input[c];
    if (c === 'details') {
      // merge key-by-key so a stale browser copy can't wipe answers saved elsewhere
      const base = (trip.details && typeof trip.details === 'object') ? trip.details : {};
      const add = (v && typeof v === 'object') ? v : {};
      const merged = Object.assign({}, base, add);
      if (JSON.stringify(merged).length > 40000) throw new Error('Trip details too large');
      trip.details = merged;
      return;
    }
    if (c === 'childAges') {
      trip.childAges = Array.isArray(v) ? v.slice(0, 20).map(function(x) { return clip(x, 10); }) : [];
      return;
    }
    if (TRIP_DATE_COLS.indexOf(c) >= 0) { trip[c] = (v === '' || validDateStr(v)) ? String(v || '') : trip[c]; return; }
    if (c === 'status') { if (TRIP_STATUSES.indexOf(v) >= 0) trip.status = v; return; }
    if (c === 'travelYear') { v = String(v || '').trim(); trip.travelYear = (v === '' || (/^\d{4}$/.test(v) && +v >= 2000 && +v <= 2100)) ? v : trip.travelYear; return; }
    if (c === 'travelSeason') { v = String(v || ''); if (v === '' || TRAVEL_SEASONS.indexOf(v) >= 0) trip.travelSeason = v; return; }
    trip[c] = clip(v, (c === 'callNotes' || c === 'mustHaves' || c === 'dealbreakers' || c === 'pastTrips') ? 10000 : 1000);
  });
}

// ── Routes ───────────────────────────────────────────────────────
function addTripAction(input) {
  input = input || {};
  const clientId = String(input.clientId || '');
  const destination = String(input.destination || '').trim();
  if (!clientId)    return { success: false, error: 'clientId required' };
  if (!destination) return { success: false, error: 'destination required' };
  const client = getClients().find(function(c) { return c.id === clientId; });
  if (!client) return { success: false, error: 'Client not found' };

  // Idempotent: a retry with the same id is treated as an update
  if (input.id && findTrip(String(input.id))) return updateTripAction(input);

  const now = nowIso();
  const trip = {};
  TRIP_COLS.forEach(function(c) { trip[c] = ''; });
  trip.details = {}; trip.childAges = []; trip.chatbotRaw = null;
  trip.id = input.id ? clip(input.id, 60) : genId();
  trip.clientId = clientId;
  trip.createdVia = 'vanessa';
  trip.createdAt = now; trip.updatedAt = now;
  trip.status = 'Inquiry';
  trip.statusChangedAt = now; trip.lastActivityAt = now;
  trip.source = client.source || '';
  applyTripFields(trip, input);
  trip.title = tripTitle(trip);

  getSheet(TAB_TRIPS).appendRow(tripToRow(trip));
  const changes = runTripAutomation(trip, null, client, {});
  return { success: true, trip: trip, todoChanges: changes };
}

function updateTripAction(input) {
  input = input || {};
  const found = input.id ? findTrip(String(input.id)) : null;
  if (!found) return { success: false, error: 'Trip not found' };
  const prev = JSON.parse(JSON.stringify(found.trip));
  const trip = found.trip;
  applyTripFields(trip, input);
  if (!String(trip.destination || '').trim()) return { success: false, error: 'destination required' };

  const now = nowIso();
  trip.updatedAt = now;
  trip.lastActivityAt = now;
  if (trip.status !== prev.status) trip.statusChangedAt = now;
  if (trip.status !== STATUS_LOST) trip.lostReason = '';
  trip.title = tripTitle(trip);

  writeTrip(found.sheet, found.row, trip);
  const client = getClients().find(function(c) { return c.id === trip.clientId; }) || { name: 'client' };
  const changes = runTripAutomation(trip, prev, client, {});
  return { success: true, trip: trip, todoChanges: changes };
}

function deleteTripAction(id) {
  const found = id ? findTrip(String(id)) : null;
  if (!found) return { success: false, error: 'Trip not found' };
  found.sheet.deleteRow(found.row);
  // Remove only the todos the automation made for this trip
  const removed = [];
  getAutoTodos(String(id)).forEach(function(t) { removed.push(t.id); });
  removed.forEach(removeTodoRow);
  // Itineraries stay (they may already be shared with the client); just unlink them
  const isheet = getSheet(TAB_ITINERARIES);
  const irows = isheet.getDataRange().getValues();
  for (let i = 1; i < irows.length; i++) {
    if (cellStr(irows[i], 17) === String(id)) isheet.getRange(i + 1, 18).setValue('');
  }
  return { success: true, todoChanges: { created: [], updated: [], removedIds: removed } };
}

// ── Automation engine ────────────────────────────────────────────
function getAutoTodos(tripId) {
  return getTodos().filter(function(t) { return t.tripId === tripId && t.autoKey; });
}
function removeTodoRow(id) { deleteRowById(getSheet(TAB_TODOS), id); }

function createAutoTodo(trip, key, text, due) {
  const t = { id: genId(), clientId: trip.clientId, text: text, due: due, done: false,
              created: nowStr(), tripId: trip.id, autoKey: key };
  getSheet(TAB_TODOS).appendRow(sheetSafeRow([t.id, t.clientId, t.text, t.due, 'false', t.created, t.tripId, t.autoKey]));
  return t;
}

function paymentDue(dateStr) {
  const d = addDaysStr(dateStr, -PAYMENT_LEAD_DAYS);
  const today = todayStr();
  return d < today ? today : d;
}

// prev = trip before this save (null when the trip was just created).
// opts.inquiryText overrides the inquiry follow-up wording (chatbot).
function runTripAutomation(trip, prev, client, opts) {
  const out = { created: [], updated: [], removedIds: [] };
  const who = (client && client.name) || 'client';
  const label = trip.title || tripTitle(trip);
  const todos = getAutoTodos(trip.id);
  const openByKey = function(key) {
    return todos.filter(function(t) { return t.autoKey === key && !t.done; })[0] || null;
  };
  const removeOpen = function(key) {
    const o = openByKey(key);
    if (!o) return;
    removeTodoRow(o.id);
    out.removedIds.push(o.id);
    todos.splice(todos.indexOf(o), 1);
  };
  const create = function(key, text, due) {
    const t = createAutoTodo(trip, key, text, due);
    todos.push(t); out.created.push(t);
  };

  const statusChanged = !prev || prev.status !== trip.status;
  if (statusChanged) {
    // Leaving a stage removes that stage's open follow-ups
    if (prev) {
      if (prev.status === 'Inquiry')       removeOpen('inquiry-followup');
      if (prev.status === 'Proposal sent') removeOpen('proposal-followup');
    }
    if (trip.status === STATUS_LOST) {
      // Trip is parked: drop every open automatic reminder
      todos.slice().forEach(function(t) {
        if (!t.done) { removeTodoRow(t.id); out.removedIds.push(t.id); todos.splice(todos.indexOf(t), 1); }
      });
    } else {
      if (!prev && trip.status === 'Inquiry' && !openByKey('inquiry-followup')) {
        create('inquiry-followup',
          (opts && opts.inquiryText) || ('Follow up with ' + who + ' about ' + label),
          addDaysStr(todayStr(), 1));
      }
      const st = STAGE_TODOS[trip.status];
      if (st && !openByKey(st.key)) {
        let text;
        if (st.key === 'proposal-followup') text = 'Follow up on the proposal — ' + who + ' (' + label + ')';
        else if (st.key === 'booked-mycc')   text = 'Add the trip to myCC and send the CC agreement — ' + who + ' (' + label + ')';
        else                                  text = 'Ask ' + who + ' for a review and a rebooking chat (' + label + ')';
        create(st.key, text, addDaysStr(todayStr(), st.days));
      }
    }
  }

  // Payment reminders (not for parked trips)
  if (trip.status !== STATUS_LOST) {
    [['depositDate', 'deposit-due', 'Deposit due soon'],
     ['finalPaymentDate', 'final-due', 'Final payment due soon']].forEach(function(p) {
      const field = p[0], key = p[1], text0 = p[2];
      const before = prev ? prev[field] : '';
      const now = trip[field];
      if (now === before) return;
      const open = openByKey(key);
      if (!now) { removeOpen(key); return; }
      const text = text0 + ' — ' + who + ' (' + label + '), ' + now;
      const due = paymentDue(now);
      if (open) {
        updateTodoFields(open.id, { text: text, due: due });
        open.text = text; open.due = due;
        out.updated.push(open);
      } else {
        create(key, text, due);
      }
    });
  } else {
    // Moving into Lost already cleared them above; a date edit on a lost trip does nothing.
  }

  // Keep the label current when the trip is renamed (open auto todos only)
  return out;
}

function updateTodoFields(id, fields) {
  const sheet = getSheet(TAB_TODOS);
  const row = findRow(sheet, id);
  if (row < 0) return;
  if (fields.text !== undefined) sheet.getRange(row, 3).setValue(fields.text);
  if (fields.due  !== undefined) sheet.getRange(row, 4).setValue(fields.due);
}

// A todo that belongs to a trip was just ticked off:
//   - the trip counts as having activity
//   - a proposal follow-up asks again in 5 days while the trip is still at Proposal sent
function onTripTodoCompleted(tripId, autoKey) {
  const found = findTrip(String(tripId));
  if (!found) return {};
  const trip = found.trip;
  trip.lastActivityAt = nowIso();
  writeTrip(found.sheet, found.row, trip);
  const changes = { created: [], updated: [], removedIds: [] };
  if (autoKey === 'proposal-followup' && trip.status === 'Proposal sent') {
    const all = getAutoTodos(trip.id).filter(function(t) { return t.autoKey === 'proposal-followup'; });
    const hasOpen = all.some(function(t) { return !t.done; });
    const capped = PROPOSAL_REPEAT_CAP > 0 && all.length >= PROPOSAL_REPEAT_CAP;
    if (!hasOpen && !capped) {
      const client = getClients().find(function(c) { return c.id === trip.clientId; }) || { name: 'client' };
      changes.created.push(createAutoTodo(trip, 'proposal-followup',
        'Follow up on the proposal — ' + client.name + ' (' + (trip.title || tripTitle(trip)) + ')',
        addDaysStr(todayStr(), 5)));
    }
  }
  return { trip: trip, todoChanges: changes };
}

// Chatbot: find a recent chatbot trip for this client (within CHATBOT_MERGE_HOURS)
function findRecentChatbotTrip(clientId) {
  const cutoff = Date.now() - CHATBOT_MERGE_HOURS * 3600 * 1000;
  const mine = getTrips().filter(function(t) {
    return t.clientId === clientId && t.createdVia === 'chatbot' && Date.parse(t.createdAt) >= cutoff;
  });
  mine.sort(function(a, b) { return Date.parse(b.createdAt) - Date.parse(a.createdAt); });
  return mine[0] || null;
}

// ================================================================
// Chatbot lead: AI follow-up draft + email to Vanessa
// ================================================================
// Runs after the lead is saved. Uses the same recipients as deal inquiries
// (INQUIRY_EMAIL_TO / INQUIRY_EMAIL_CC). Optional Script Property:
//   CHATBOT_EMAIL_DAILY_LIMIT  (default 40 emails a day; leads past that are
//                               still saved to the CRM, just not emailed)
const CHATBOT_EMAIL_DAILY_LIMIT_DEFAULT = 40;

function finishChatbotLead(data, saved) {
  const sub = saved.submission;
  let draft = clip(data.followUpText, 5000);
  if (!draft && data.wantDraft) {
    try {
      draft = generateFollowUp(sub);
      const ts = nowStr();
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        getSheet(TAB_NOTES).appendRow(sheetSafeRow([genId(), saved.clientId,
          'AI Follow-Up Draft — ' + ts + '\n' +
          '──────────────────────────────\n' + draft, ts]));
      } finally {
        lock.releaseLock();
      }
    } catch (err) {
      console.error('chatbotLead draft: ' + err.message);
    }
  }
  const emailed = sendChatbotLeadEmail(sub, draft, saved);
  return { success: true, clientId: saved.clientId, tripId: saved.tripId, isNew: saved.isNew, emailed: emailed };
}

function chatbotEmailUnderDailyLimit() {
  const P = PropertiesService.getScriptProperties();
  const limit = parseInt(inquiryProp('CHATBOT_EMAIL_DAILY_LIMIT', ''), 10) || CHATBOT_EMAIL_DAILY_LIMIT_DEFAULT;
  const today = todayStr();
  const count = P.getProperty('CHATBOT_EMAIL_DATE') === today ? (parseInt(P.getProperty('CHATBOT_EMAIL_COUNT') || '0', 10) || 0) : 0;
  if (count >= limit) return false;
  P.setProperty('CHATBOT_EMAIL_DATE', today);
  P.setProperty('CHATBOT_EMAIL_COUNT', String(count + 1));
  return true;
}

// Emails Vanessa (CC Ron). A failed email never loses the CRM record.
function sendChatbotLeadEmail(sub, draft, info) {
  try {
    if (!chatbotEmailUnderDailyLimit()) {
      console.warn('chatbotLead email: daily limit reached, lead saved without an email');
      return false;
    }
    const to = inquiryProp('INQUIRY_EMAIL_TO', INQUIRY_EMAIL_TO_DEFAULT);
    const cc = inquiryProp('INQUIRY_EMAIL_CC', INQUIRY_EMAIL_CC_DEFAULT);
    const oneLine = function (v) { return String(v || '').replace(/\s+/g, ' ').trim(); };
    const heading = info.merged ? 'Updated trip inquiry' : 'New trip inquiry';
    const who = oneLine(sub.name) || 'New lead';
    const where = clip(oneLine(sub.destination), 80) || 'Trip';
    const canReply = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sub.email);
    const rows = [
      ['Name', sub.name || 'Not provided'],
      ['Email', sub.email || 'Not provided'],
      ['Phone', sub.phone || 'Not provided'],
      ['Destination', sub.destination || 'Not provided'],
      ['Dates', sub.dates || 'Not provided'],
      ['Travelers', sub.travelers || 'Not provided'],
      ['Budget', sub.budget || 'Not provided'],
      ['In the CRM', info.isNew ? 'New client added' : 'Added to their existing client record']
    ];
    const draftText = draft || 'No draft this time. You\'ll need to write this one yourself.';
    const text = rows.map(function (r) { return r[0] + ': ' + r[1]; }).join('\n') +
                 '\n\nFollow-up draft:\n' + draftText +
                 '\n\nA follow-up todo is on the CRM for tomorrow.';
    const html =
      '<div style="font-family:Georgia,serif;color:#060F1C;max-width:560px">' +
      '<h2 style="color:#1A4A5C;font-weight:normal;margin:0 0 4px">' + heading + '</h2>' +
      '<p style="color:#C4503A;margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px">From the website chatbot</p>' +
      '<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">' +
      rows.map(function (r) {
        return '<tr><td style="padding:6px 14px 6px 0;color:#1A4A5C;vertical-align:top;white-space:nowrap"><strong>' + inquiryEsc(r[0]) + '</strong></td>' +
               '<td style="padding:6px 0;white-space:pre-wrap">' + inquiryEsc(r[1]) + '</td></tr>';
      }).join('') +
      '</table>' +
      '<h3 style="color:#1A4A5C;font-weight:normal;margin:22px 0 8px">Follow-up draft</h3>' +
      '<div style="background:#FBF7F0;border-left:3px solid #C8852A;padding:12px 16px;font-family:Arial,sans-serif;font-size:14px;white-space:pre-wrap">' + inquiryEsc(draftText) + '</div>' +
      '<p style="font-family:Arial,sans-serif;font-size:14px;margin-top:18px">A follow-up todo is on the CRM for tomorrow.</p>' +
      (canReply ? '<p style="font-family:Arial,sans-serif;font-size:12px;color:#777">Reply to this email to answer ' + inquiryEsc(who) + ' directly.</p>' : '') +
      '</div>';
    const msg = { to: to, subject: heading + ' — ' + who + ' · ' + where, body: text, htmlBody: html, name: 'Styled Escapes website' };
    if (canReply) msg.replyTo = sub.email;
    if (cc && String(cc).toLowerCase() !== 'none') msg.cc = cc;
    MailApp.sendEmail(msg);
    return true;
  } catch (err) {
    console.error('chatbotLead email: ' + err.message);
    return false;
  }
}

// ================================================================
// Quiz lead email  (public: travel-style-quiz.html, caribbean-island-quiz.html)
// ================================================================
// The quizzes send leadCapture with quiz:{ quiz, result } plus the usual
// next-day follow-up todo. The lead is saved first; then Vanessa gets the
// same style of email as chatbot leads (same INQUIRY_EMAIL_TO / _CC).
// Optional Script Property:
//   QUIZ_EMAIL_DAILY_LIMIT  (default 40 emails a day; leads past that are
//                            still saved to the CRM, just not emailed)
const QUIZ_NAMES_OK = ['Travel Style Quiz', 'Caribbean Island Quiz'];
const QUIZ_EMAIL_DAILY_LIMIT_DEFAULT = 40;

function quizLeadInfo(q) {
  if (!q || QUIZ_NAMES_OK.indexOf(q.quiz) < 0) return null;
  return { quiz: q.quiz, result: clip(String(q.result || '').replace(/\s+/g, ' ').trim(), 80) || 'Not recorded' };
}

function quizEmailUnderDailyLimit() {
  const P = PropertiesService.getScriptProperties();
  const limit = parseInt(inquiryProp('QUIZ_EMAIL_DAILY_LIMIT', ''), 10) || QUIZ_EMAIL_DAILY_LIMIT_DEFAULT;
  const today = todayStr();
  const count = P.getProperty('QUIZ_EMAIL_DATE') === today ? (parseInt(P.getProperty('QUIZ_EMAIL_COUNT') || '0', 10) || 0) : 0;
  if (count >= limit) return false;
  P.setProperty('QUIZ_EMAIL_DATE', today);
  P.setProperty('QUIZ_EMAIL_COUNT', String(count + 1));
  return true;
}

// Emails Vanessa (CC Ron). A failed email never loses the CRM record.
function sendQuizLeadEmail(info) {
  try {
    if (typeof MailApp === 'undefined') return false;
    if (!quizEmailUnderDailyLimit()) {
      console.warn('quiz lead email: daily limit reached, lead saved without an email');
      return false;
    }
    const to = inquiryProp('INQUIRY_EMAIL_TO', INQUIRY_EMAIL_TO_DEFAULT);
    const cc = inquiryProp('INQUIRY_EMAIL_CC', INQUIRY_EMAIL_CC_DEFAULT);
    const oneLine = function (v) { return String(v || '').replace(/\s+/g, ' ').trim(); };
    const who = clip(oneLine(info.name), 120) || 'New lead';
    const canReply = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(info.email);
    const rows = [
      ['Name', who],
      ['Email', info.email || 'Not provided'],
      ['Quiz', info.quiz],
      ['Result', info.result],
      ['In the CRM', info.isNew ? 'New client added' : 'Added to their existing client record']
    ];
    const todoLine = info.todo ? 'A follow-up todo is on the CRM for tomorrow.' : '';
    const text = rows.map(function (r) { return r[0] + ': ' + r[1]; }).join('\n') +
                 (todoLine ? '\n\n' + todoLine : '');
    const html =
      '<div style="font-family:Georgia,serif;color:#060F1C;max-width:560px">' +
      '<h2 style="color:#1A4A5C;font-weight:normal;margin:0 0 4px">New quiz lead</h2>' +
      '<p style="color:#C4503A;margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px">From the ' + inquiryEsc(info.quiz) + '</p>' +
      '<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">' +
      rows.map(function (r) {
        return '<tr><td style="padding:6px 14px 6px 0;color:#1A4A5C;vertical-align:top;white-space:nowrap"><strong>' + inquiryEsc(r[0]) + '</strong></td>' +
               '<td style="padding:6px 0;white-space:pre-wrap">' + inquiryEsc(r[1]) + '</td></tr>';
      }).join('') +
      '</table>' +
      (todoLine ? '<p style="font-family:Arial,sans-serif;font-size:14px;margin-top:18px">' + todoLine + '</p>' : '') +
      (canReply ? '<p style="font-family:Arial,sans-serif;font-size:12px;color:#777">Reply to this email to answer ' + inquiryEsc(who) + ' directly.</p>' : '') +
      '</div>';
    const msg = { to: to, subject: 'New quiz lead — ' + who + ' · ' + info.quiz + ': ' + info.result,
                  body: text, htmlBody: html, name: 'Styled Escapes website' };
    if (canReply) msg.replyTo = info.email;
    if (cc && String(cc).toLowerCase() !== 'none') msg.cc = cc;
    MailApp.sendEmail(msg);
    return true;
  } catch (err) {
    console.error('quiz lead email: ' + err.message);
    return false;
  }
}

// ================================================================
// Deal inquiry  (public: deal-inquiry.html → { type:'crm', action:'dealInquiry' })
// ================================================================
// A visitor clicks "Book with Vanessa" on a deal page and fills in a short
// form. The page sends only the deal id and their answers; the deal's
// title/price come from the Deal Queue sheet here, so they can't be faked.
// Creates (or reuses, by email) the client, a Trip at Inquiry with the deal
// attached, a note, the usual next-day follow-up todo, and emails Vanessa.
//
// Optional Script Properties:
//   INQUIRY_EMAIL_TO     (default v.jacobs@dreamvacations.com)
//   INQUIRY_EMAIL_CC     (default travel@myjacobs.com; set to none for no CC)
//   SITE_URL             (default https://styledescapesbyvanessa.com)
//   INQUIRY_DAILY_LIMIT  (default 40 inquiries a day, then the page asks people to email)
const INQUIRY_EMAIL_TO_DEFAULT = 'v.jacobs@dreamvacations.com';
const INQUIRY_EMAIL_CC_DEFAULT = 'travel@myjacobs.com';
const SITE_URL_DEFAULT         = 'https://styledescapesbyvanessa.com';
const INQUIRY_DAILY_LIMIT_DEFAULT = 40;
const INQUIRY_MIN_FILL_MS      = 4000;  // faster than this = a bot
const INQUIRY_MERGE_HOURS      = 24;    // same email + same deal inside this window joins one trip
const INQUIRY_MAX_PER_TRIP     = 3;     // repeat submits per trip in that window before we ignore them
const CONTACT_METHODS_OK = ['Call', 'Email', 'Text'];
const CONTACT_TIMES_OK   = ['Morning', 'Noon', 'Night', 'Anytime'];

function inquiryProp(k, dflt) {
  const v = PropertiesService.getScriptProperties().getProperty(k);
  return (v === null || v === undefined || v === '') ? dflt : v;
}

// The deal row for this id, whether or not it has ended. Same rule as the
// feed: an id belongs to its first Approved row. Returns null if not found.
function findDealForInquiry(dealId) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('DEALS_SHEET_ID');
    if (!id) return null;
    const sh = SpreadsheetApp.openById(id).getSheetByName(DEALS_TAB);
    if (!sh) return null;
    const rows = sh.getDataRange().getValues();
    if (rows.length < 2) return null;
    const col = {};
    rows[0].forEach(function (h, i) {
      const key = DEALS_HEADER_MAP[String(h).trim().toLowerCase()];
      if (key && !(key in col)) col[key] = i;
    });
    if (!('id' in col) || !('status' in col)) return null;
    const get = function (r, k) { return (k in col) ? r[col[k]] : ''; };
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (dealsText(get(r, 'status'), 20).toLowerCase() !== 'approved') continue;
      if (dealsText(get(r, 'id'), 80).toLowerCase() !== dealId) continue;
      const ends = dealsDateStr(get(r, 'ends'));
      return {
        id: dealId,
        title: dealsText(get(r, 'title'), 120),
        supplier: dealsText(get(r, 'supplier'), 60),
        price: dealsText(get(r, 'price'), 80),
        details: dealsText(get(r, 'details'), 160),
        ends: ends,
        ended: !!ends && ends < dealsToday()
      };
    }
  } catch (err) {
    console.error('dealInquiry deal lookup: ' + err.message);
  }
  return null;
}

// One-a-day counter in Script Properties. Returns false once the limit is hit.
function inquiryUnderDailyLimit() {
  const P = PropertiesService.getScriptProperties();
  const limit = parseInt(inquiryProp('INQUIRY_DAILY_LIMIT', String(INQUIRY_DAILY_LIMIT_DEFAULT)), 10) || INQUIRY_DAILY_LIMIT_DEFAULT;
  const today = todayStr();
  const count = P.getProperty('INQUIRY_DATE') === today ? (parseInt(P.getProperty('INQUIRY_COUNT') || '0', 10) || 0) : 0;
  if (count >= limit) return false;
  P.setProperty('INQUIRY_DATE', today);
  P.setProperty('INQUIRY_COUNT', String(count + 1));
  return true;
}

function nonNegInt(v, max) {
  const n = parseInt(String(v == null ? '' : v).trim(), 10);
  return (isNaN(n) || n < 0) ? '' : String(Math.min(n, max));
}

function dealInquiryAction(data) {
  // Bots: the hidden field got filled, or the form came back impossibly fast.
  // Answer like it worked so they don't learn anything, and save nothing.
  if (String(data.website || '').trim() !== '' ||
      (Number(data.elapsedMs) || 0) < INQUIRY_MIN_FILL_MS) {
    return { success: true };
  }

  const dealId = String(data.dealId || '').trim().toLowerCase();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(dealId) || dealId.length > 80) {
    return { success: false, error: 'Unknown deal' };
  }
  const L = data.lead || {};
  const name  = clip(String(L.name || '').replace(/\s+/g, ' ').trim(), 120);
  const email = clip(String(L.email || '').trim(), 200);
  const emailLower = email.toLowerCase();
  if (!name) return { success: false, error: 'Name required' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { success: false, error: 'Valid email required' };

  const sub = {
    kind:          'deal',
    at:            nowIso(),
    name:          name,
    email:         email,
    phone:         clip(String(L.phone || '').trim(), 40),
    contactMethod: CONTACT_METHODS_OK.indexOf(L.contactMethod) >= 0 ? L.contactMethod : '',
    bestTime:      CONTACT_TIMES_OK.indexOf(L.bestTime) >= 0 ? L.bestTime : '',
    adults:        nonNegInt(L.adults, 50),
    children:      nonNegInt(L.children, 50),
    dates:         clip(String(L.dates || '').trim(), 300),
    departFrom:    clip(String(L.departFrom || '').trim(), 120),
    message:       clip(String(L.message || '').trim(), 2000)
  };

  const found = findDealForInquiry(dealId);
  const deal = found || { id: dealId, title: clip(String(data.dealTitle || '').trim(), 120), price: '', supplier: '', details: '', ends: '', ended: false, missing: true };
  const site = String(inquiryProp('SITE_URL', SITE_URL_DEFAULT)).replace(/\/+$/, '');
  deal.link = site + '/deal.html?d=' + encodeURIComponent(dealId);
  sub.deal = { id: deal.id, title: deal.title, price: deal.price, ends: deal.ends, ended: deal.ended, missing: !!deal.missing, link: deal.link };
  const dealName = deal.title || dealId;

  // ── Client: reuse by email, else create ─────────────────────────
  const clients = getClients();
  const existing = clients.find(function (c) { return (c.email || '').trim().toLowerCase() === emailLower; }) || null;

  // ── Same person, same deal, recently? Join that trip. ──────────
  let recent = null;
  if (existing) {
    const cutoff = Date.now() - INQUIRY_MERGE_HOURS * 3600 * 1000;
    recent = getTrips().filter(function (t) {
      return t.clientId === existing.id && t.createdVia === 'deal' &&
             Date.parse(t.createdAt) >= cutoff &&
             t.details && t.details.dealId === dealId;
    }).sort(function (a, b) { return Date.parse(b.createdAt) - Date.parse(a.createdAt); })[0] || null;
    if (recent && Array.isArray(recent.chatbotRaw) && recent.chatbotRaw.length >= INQUIRY_MAX_PER_TRIP) {
      return { success: true };   // enough repeats; quietly ignore
    }
  }

  if (!inquiryUnderDailyLimit()) return { success: false, error: 'BUSY' };

  const ts = nowStr();
  let clientId;
  if (existing) {
    clientId = existing.id;
    const sheet = getSheet(TAB_CLIENTS);
    const row = findRow(sheet, clientId);
    if (row > 0) {
      const old = sheet.getRange(row, 1, 1, 12).getValues()[0];
      // Only fill blanks; never overwrite what Vanessa has on file
      if (!cellStr(old, 3) && sub.phone) sheet.getRange(row, 4).setValue(sheetSafe(sub.phone));
      if (!cellStr(old, 10) && sub.bestTime) sheet.getRange(row, 11).setValue(sub.bestTime);
      if (!cellStr(old, 11) && sub.contactMethod) sheet.getRange(row, 12).setValue(sub.contactMethod);
    }
  } else {
    clientId = genId();
    getSheet(TAB_CLIENTS).appendRow(sheetSafeRow([
      clientId, name, email, sub.phone, '', '', 'Website deal', JSON.stringify([]),
      '', ts, sub.bestTime, sub.contactMethod
    ]));
  }

  // ── Note on the client (shows on the Notes tab) ─────────────────
  const travelers = [sub.adults ? sub.adults + ' adult' + (sub.adults === '1' ? '' : 's') : '',
                     sub.children ? sub.children + ' child' + (sub.children === '1' ? '' : 'ren') : ''].filter(Boolean).join(', ');
  const noteText =
    'Deal Inquiry — submitted on the website ' + ts + '\n' +
    '──────────────────────────────\n' +
    'Deal:         ' + dealName + (deal.price ? ' (' + deal.price + ')' : '') + '\n' +
    (deal.ended ? 'NOTE:         this deal had ended (' + deal.ends + ') when they asked\n' : '') +
    (deal.missing ? 'NOTE:         this deal id was not found in the Deal Queue\n' : '') +
    'Link:         ' + deal.link + '\n' +
    'Travelers:    ' + (travelers || 'Not provided') + '\n' +
    'Dates:        ' + (sub.dates || 'Not provided') + '\n' +
    'Departing:    ' + (sub.departFrom || 'Not provided') + '\n' +
    'Phone:        ' + (sub.phone || 'Not provided') + '\n' +
    'Prefers:      ' + ([sub.contactMethod, sub.bestTime].filter(Boolean).join(', ') || 'Not provided') + '\n' +
    'Message:      ' + (sub.message || '—');
  getSheet(TAB_NOTES).appendRow(sheetSafeRow([genId(), clientId, noteText, ts]));

  // ── Trip ────────────────────────────────────────────────────────
  const clientObj = { id: clientId, name: (existing && existing.name) || name };
  const inquiryText = 'Follow up with ' + clientObj.name + ' — deal inquiry: ' + dealName;
  let tripId, merged = false;
  if (recent) {
    const f = findTrip(recent.id);
    const raw = Array.isArray(f.trip.chatbotRaw) ? f.trip.chatbotRaw : [];
    raw.push(sub);
    f.trip.chatbotRaw = raw;
    f.trip.updatedAt = nowIso();
    f.trip.lastActivityAt = f.trip.updatedAt;
    writeTrip(f.sheet, f.row, f.trip);
    tripId = f.trip.id; merged = true;
    const open = getAutoTodos(tripId).some(function (t) { return t.autoKey === 'inquiry-followup' && !t.done; });
    if (!open) createAutoTodo(f.trip, 'inquiry-followup', inquiryText, addDaysStr(todayStr(), 1));
  } else {
    const now = nowIso();
    const trip = {};
    TRIP_COLS.forEach(function (c) { trip[c] = ''; });
    trip.childAges = [];
    trip.details = { dealId: dealId, dealTitle: deal.title, dealPrice: deal.price, dealEnds: deal.ends, dealLink: deal.link };
    trip.id = genId();
    trip.clientId = clientId;
    trip.createdVia = 'deal';
    trip.createdAt = now; trip.updatedAt = now;
    trip.status = 'Inquiry'; trip.statusChangedAt = now; trip.lastActivityAt = now;
    trip.source = 'Website deal';
    trip.destination = clip(dealName, 1000);
    trip.adults = sub.adults;
    trip.children = sub.children;
    trip.estDates = sub.dates;
    trip.departFrom = sub.departFrom;
    trip.chatbotRaw = [sub];
    trip.title = tripTitle(trip);
    getSheet(TAB_TRIPS).appendRow(tripToRow(trip));
    runTripAutomation(trip, null, clientObj, { inquiryText: inquiryText });
    tripId = trip.id;
  }

  const emailed = sendDealInquiryEmail(sub, deal, { isNewClient: !existing, merged: merged, travelers: travelers });
  return { success: true, emailed: emailed };
}

function inquiryEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Emails Vanessa (CC Ron). A failed email never loses the CRM record.
function sendDealInquiryEmail(sub, deal, info) {
  try {
    if (typeof MailApp === 'undefined') return false;
    const to = inquiryProp('INQUIRY_EMAIL_TO', INQUIRY_EMAIL_TO_DEFAULT);
    const cc = inquiryProp('INQUIRY_EMAIL_CC', INQUIRY_EMAIL_CC_DEFAULT);
    const dealName = deal.title || deal.id;
    const subject = (info.merged ? 'Updated deal inquiry — ' : 'New deal inquiry — ') +
                    sub.name + ' · ' + dealName;
    const rows = [
      ['Deal', dealName + (deal.price ? ' (' + deal.price + ')' : '')],
      deal.ended ? ['Heads up', 'This deal had ended (' + deal.ends + ') when they asked'] : null,
      deal.missing ? ['Heads up', 'This deal id was not found in the Deal Queue: ' + deal.id] : null,
      ['Name', sub.name],
      ['Email', sub.email],
      ['Phone', sub.phone || 'Not provided'],
      ['Prefers', [sub.contactMethod, sub.bestTime].filter(Boolean).join(', ') || 'Not provided'],
      ['Travelers', info.travelers || 'Not provided'],
      ['Dates', sub.dates || 'Not provided'],
      ['Departing from', sub.departFrom || 'Not provided'],
      ['Message', sub.message || '—'],
      ['In the CRM', info.isNewClient ? 'New client added' : 'Added to their existing client record']
    ].filter(Boolean);
    const text = rows.map(function (r) { return r[0] + ': ' + r[1]; }).join('\n') +
                 '\n\nDeal page: ' + deal.link +
                 '\nA follow-up todo is on the CRM for tomorrow.';
    const html =
      '<div style="font-family:Georgia,serif;color:#060F1C;max-width:560px">' +
      '<h2 style="color:#1A4A5C;font-weight:normal;margin:0 0 4px">' + (info.merged ? 'Updated deal inquiry' : 'New deal inquiry') + '</h2>' +
      '<p style="color:#C4503A;margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px">' + inquiryEsc(dealName) + '</p>' +
      '<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">' +
      rows.map(function (r) {
        return '<tr><td style="padding:6px 14px 6px 0;color:#1A4A5C;vertical-align:top;white-space:nowrap"><strong>' + inquiryEsc(r[0]) + '</strong></td>' +
               '<td style="padding:6px 0;white-space:pre-wrap">' + inquiryEsc(r[1]) + '</td></tr>';
      }).join('') +
      '</table>' +
      '<p style="font-family:Arial,sans-serif;font-size:14px;margin-top:18px"><a href="' + inquiryEsc(deal.link) + '" style="color:#C8852A">See the deal page</a> · A follow-up todo is on the CRM for tomorrow.</p>' +
      '<p style="font-family:Arial,sans-serif;font-size:12px;color:#777">Reply to this email to answer ' + inquiryEsc(sub.name) + ' directly.</p>' +
      '</div>';
    const msg = { to: to, subject: subject, body: text, htmlBody: html, replyTo: sub.email, name: 'Styled Escapes website' };
    if (cc && String(cc).toLowerCase() !== 'none') msg.cc = cc;
    MailApp.sendEmail(msg);
    return true;
  } catch (err) {
    console.error('dealInquiry email: ' + err.message);
    return false;
  }
}
// ===================== END DEAL INQUIRY =====================

// ── Sheet helpers ────────────────────────────────────────────────

function getSheet(name) {
  const ss = SpreadsheetApp.openById(CRM_SHEET_ID);
  return ss.getSheetByName(name);
}

function ensureSheets() {
  const ss = SpreadsheetApp.openById(CRM_SHEET_ID);

  const clientHeaders = ['id','name','email','phone','address','bday','source','interests','general_notes','created'];
  const todoHeaders   = ['id','clientId','text','due','done','created'];
  const noteHeaders   = ['id','clientId','text','date'];

  const itineraryHeaders = [
    'id','clientId','title','destination','tripType','startDate','endDate',
    'travelers','flightOut','flightReturn','accommodation','confirmationNumbers',
    'importantNumbers','vanessaNotes','status','created','updated','tripId'
  ];
  const itineraryDayHeaders = [
    'id','itineraryId','dayNumber','date','title','description','meals','notes'
  ];

  ensureTab(ss, TAB_CLIENTS,        clientHeaders);
  ensureTab(ss, TAB_TODOS,          todoHeaders);
  ensureTab(ss, TAB_NOTES,          noteHeaders);
  ensureTab(ss, TAB_ITINERARIES,    itineraryHeaders);
  ensureTab(ss, TAB_ITINERARY_DAYS, itineraryDayHeaders);

  // One-time: add new columns to the existing Clients/Todos tabs and create Trips.
  if (PROPS.getProperty('SCHEMA_VERSION') !== SCHEMA_VERSION) ensureSchema();
}

function ensureTab(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    // Style header row
    sheet.getRange(1, 1, 1, headers.length)
      .setBackground('#1A4A5C')
      .setFontColor('#FFFFFF')
      .setFontWeight('bold');
  }
}

function findRow(sheet, id) {
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]) === String(id)) return i + 1; // 1-indexed
  }
  return -1;
}

function deleteRowById(sheet, id) {
  const data = sheet.getDataRange().getValues();
  // iterate backwards to safely delete
  for (let i = data.length - 1; i >= 1; i--) {
    if (String(data[i][0]) === String(id)) {
      sheet.deleteRow(i + 1);
    }
  }
}

function deleteRowsByClientId(sheet, clientId) {
  const data = sheet.getDataRange().getValues();
  for (let i = data.length - 1; i >= 1; i--) {
    if (String(data[i][1]) === String(clientId)) {
      sheet.deleteRow(i + 1);
    }
  }
}

function getClients() {
  const sheet = getSheet(TAB_CLIENTS);
  const rows  = sheet.getDataRange().getValues();
  const result = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) continue; // skip empty rows
    result.push({
      id:            String(r[0]),
      name:          String(r[1]),
      email:         String(r[2]),
      phone:         String(r[3]),
      address:       String(r[4]),
      bday:          toDateStr(r[5]),
      source:        String(r[6]),
      interests:     safeParseJSON(r[7], []),
      general_notes: String(r[8]),
      created:       String(r[9]),
      bestTimeToContact: cellStr(r, 10),
      contactMethod:     cellStr(r, 11)
    });
  }
  return result;
}

function getTodos() {
  const sheet = getSheet(TAB_TODOS);
  const rows  = sheet.getDataRange().getValues();
  const result = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) continue;
    result.push({
      id:       String(r[0]),
      clientId: String(r[1]),
      text:     String(r[2]),
      due:      toDateStr(r[3]),
      done:     String(r[4]) === 'true',
      created:  String(r[5]),
      tripId:   cellStr(r, 6),
      autoKey:  cellStr(r, 7)
    });
  }
  return result;
}

function getNotes() {
  const sheet = getSheet(TAB_NOTES);
  const rows  = sheet.getDataRange().getValues();
  const result = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) continue;
    result.push({
      id:       String(r[0]),
      clientId: String(r[1]),
      text:     String(r[2]),
      date:     String(r[3])
    });
  }
  return result;
}

function safeParseJSON(val, fallback) {
  try { return JSON.parse(val); } catch(e) { return fallback; }
}

// Sheets auto-converts date-like strings to JS Date objects via getValues().
// This normalises whatever comes back into a plain YYYY-MM-DD string.
function toDateStr(val) {
  if (!val) return '';
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; // already YYYY-MM-DD
  const dt = new Date(s);
  if (!isNaN(dt.getTime())) {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }
  return s;
}

function nowStr() {
  return new Date().toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit'
  });
}

function genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2,6);
}


// ================================================================
// Itineraries — Google Sheets backend
// ================================================================
// Itineraries tab columns (0-indexed):
//   0:id  1:clientId  2:title  3:destination  4:tripType
//   5:startDate  6:endDate  7:travelers  8:flightOut  9:flightReturn
//   10:accommodation  11:confirmationNumbers  12:importantNumbers
//   13:vanessaNotes  14:status  15:created  16:updated  17:tripId
//
// ItineraryDays tab columns (0-indexed):
//   0:id  1:itineraryId  2:dayNumber  3:date  4:title
//   5:description  6:meals  7:notes
// ================================================================

function handleItinerary(data) {
  ensureSheets();

  switch (data.action) {

    // ── Save (create or update) ─────────────────────────────────
    case 'saveItinerary': {
      const it      = data.itinerary;
      const days    = data.days || [];
      const isNew   = !it.id;
      const itId    = isNew ? genId() : it.id;
      const ts      = nowStr();
      const sheet   = getSheet(TAB_ITINERARIES);

      // Link to a trip: only when that trip exists and belongs to the same client.
      // A page that doesn't send tripId at all keeps whatever link is already saved.
      let existingRow = -1, tripId = '';
      if (!isNew) {
        existingRow = findRow(sheet, itId);
        if (existingRow < 0) return corsOutput({ success: false, error: 'Itinerary not found' });
        tripId = cellStr(sheet.getRange(existingRow, 18).getValues()[0], 0);
      }
      if (it.tripId !== undefined) {
        const want = String(it.tripId || '');
        const tr = want ? findTrip(want) : null;
        tripId = (tr && tr.trip.clientId === String(it.clientId || '')) ? want : '';
      }

      const row = [
        itId,
        it.clientId        || '',
        it.title           || '',
        it.destination     || '',
        it.tripType        || '',
        it.startDate       || '',
        it.endDate         || '',
        it.travelers       || '',
        it.flightOut       || '',
        it.flightReturn    || '',
        it.accommodation   || '',
        it.confirmationNumbers || '',
        it.importantNumbers    || '',
        it.vanessaNotes        || '',
        it.status          || 'active',
        isNew ? ts : (it.created || ts),
        ts,
        tripId
      ];

      if (isNew) {
        sheet.appendRow(row);
      } else {
        sheet.getRange(existingRow, 1, 1, 18).setValues([row]);
      }

      // ── Replace all days for this itinerary ──────────────────
      const daySheet = getSheet(TAB_ITINERARY_DAYS);
      deleteRowsByItineraryId(daySheet, itId);
      days.forEach(function(d, i) {
        daySheet.appendRow([
          d.id || genId(),
          itId,
          d.dayNumber || (i + 1),
          d.date      || '',
          d.title     || '',
          d.description || '',
          d.meals     || '',
          d.notes     || ''
        ]);
      });

      return corsOutput({ success: true, itineraryId: itId, isNew: isNew, tripId: tripId });
    }

    // ── Get one itinerary + its days ────────────────────────────
    case 'getItinerary': {
      const itId = data.itineraryId;
      if (!itId) return corsOutput({ success: false, error: 'itineraryId required' });

      const sheet    = getSheet(TAB_ITINERARIES);
      const rows     = sheet.getDataRange().getValues();
      let itRow      = null;

      for (let i = 1; i < rows.length; i++) {
        if (String(rows[i][0]) === String(itId)) { itRow = rows[i]; break; }
      }
      if (!itRow) return corsOutput({ success: false, error: 'Itinerary not found' });

      const itinerary = {
        id:                   String(itRow[0]),
        clientId:             String(itRow[1]),
        title:                String(itRow[2]),
        destination:          String(itRow[3]),
        tripType:             String(itRow[4]),
        startDate:            toDateStr(itRow[5]),
        endDate:              toDateStr(itRow[6]),
        travelers:            String(itRow[7]),
        flightOut:            String(itRow[8]),
        flightReturn:         String(itRow[9]),
        accommodation:        String(itRow[10]),
        confirmationNumbers:  String(itRow[11]),
        importantNumbers:     String(itRow[12]),
        vanessaNotes:         String(itRow[13]),
        status:               String(itRow[14]),
        created:              String(itRow[15]),
        updated:              String(itRow[16]),
        tripId:               cellStr(itRow, 17)
      };

      // Fetch days, sorted by dayNumber
      const daySheet = getSheet(TAB_ITINERARY_DAYS);
      const dayRows  = daySheet.getDataRange().getValues();
      const days     = [];
      for (let i = 1; i < dayRows.length; i++) {
        const dr = dayRows[i];
        if (!dr[0]) continue;
        if (String(dr[1]) === String(itId)) {
          days.push({
            id:          String(dr[0]),
            itineraryId: String(dr[1]),
            dayNumber:   Number(dr[2]),
            date:        toDateStr(dr[3]),
            title:       String(dr[4]),
            description: String(dr[5]),
            meals:       String(dr[6]),
            notes:       String(dr[7])
          });
        }
      }
      days.sort(function(a, b) { return a.dayNumber - b.dayNumber; });

      // Also fetch client name for the viewer
      let clientName = '';
      const clientSheet = getSheet(TAB_CLIENTS);
      const clientRows  = clientSheet.getDataRange().getValues();
      for (let i = 1; i < clientRows.length; i++) {
        if (String(clientRows[i][0]) === String(itinerary.clientId)) {
          clientName = String(clientRows[i][1]);
          break;
        }
      }

      return corsOutput({ success: true, itinerary: itinerary, days: days, clientName: clientName });
    }

    // ── Get all itinerary headers for a client ──────────────────
    case 'getClientItineraries': {
      const clientId = data.clientId;
      if (!clientId) return corsOutput({ success: false, error: 'clientId required' });

      const sheet = getSheet(TAB_ITINERARIES);
      const rows  = sheet.getDataRange().getValues();
      const result = [];

      for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        if (!r[0]) continue;
        if (String(r[1]) === String(clientId)) {
          result.push({
            id:          String(r[0]),
            title:       String(r[2]),
            destination: String(r[3]),
            tripType:    String(r[4]),
            startDate:   toDateStr(r[5]),
            endDate:     toDateStr(r[6]),
            status:      String(r[14]),
            created:     String(r[15]),
            updated:     String(r[16]),
            tripId:      cellStr(r, 17)
          });
        }
      }
      // Newest first
      result.sort(function(a, b) { return b.created > a.created ? 1 : -1; });

      return corsOutput({ success: true, itineraries: result });
    }

    // ── Light list of a client's trips (for the builder's trip picker) ──
    case 'getClientTrips': {
      const clientId = String(data.clientId || '');
      if (!clientId) return corsOutput({ success: false, error: 'clientId required' });
      const trips = getTrips().filter(function(t) { return t.clientId === clientId; })
        .map(function(t) {
          return { id: t.id, title: t.title, destination: t.destination, tripType: t.tripType, status: t.status,
                   travelStart: t.travelStart, travelEnd: t.travelEnd, adults: t.adults, children: t.children };
        });
      return corsOutput({ success: true, trips: trips });
    }

    default:
      return corsOutput({ success: false, error: 'Unknown itinerary action: ' + data.action });
  }
}

// ── Delete all day rows for a given itineraryId ──────────────────
function deleteRowsByItineraryId(sheet, itineraryId) {
  const data = sheet.getDataRange().getValues();
  for (let i = data.length - 1; i >= 1; i--) {
    if (String(data[i][1]) === String(itineraryId)) {
      sheet.deleteRow(i + 1);
    }
  }
}


// ================================================================
// AI — Follow-up email
// ================================================================
function generateFollowUp(data) {
  const prompt = `You are drafting a warm, personalized follow-up email for Vanessa Jacobs, a travel consultant at Styled Escapes by Vanessa (Dream Vacations). A potential client just submitted a trip inquiry. Draft a short, friendly email from Vanessa to the client.

Client details:
- Name: ${data.name || 'there'}
- Destination / Trip type: ${data.destination || 'not specified'}
- Travel dates: ${data.dates || 'not specified'}
- Travelers: ${data.travelers || 'not specified'}
- Budget: ${data.budget || 'not specified'}
- Email: ${data.email || 'not provided'}
- Phone: ${data.phone || 'not provided'}

Guidelines:
- Warm, conversational tone — not corporate
- Address them by first name if available
- Reference 1-2 specific details from their inquiry to show you read it
- Briefly mention what Vanessa will prepare for them
- Include a soft call to action (schedule a quick call or reply with questions)
- Sign off as Vanessa Jacobs, Styled Escapes by Vanessa
- Keep it under 150 words
- Do NOT include a subject line, just the email body
- Plain text, no markdown`;

  return callAnthropic(prompt);
}


// ================================================================
// AI — Social media content
// ================================================================
function generateContent(prompt) {
  return callAnthropic(prompt);
}


// ── Shared Anthropic call ────────────────────────────────────────
// Daily rate limit: MAX_AI_CALLS_PER_DAY calls allowed per calendar day.
// Tracked in Script Properties:
//   AI_CALL_DATE  — today's date string (YYYY-MM-DD), resets counter when it changes
//   AI_CALL_COUNT — number of AI calls made today
// Override the limit by setting an AI_DAILY_LIMIT Script Property (optional).

const MAX_AI_CALLS_PER_DAY = 50;

function callAnthropic(prompt) {
  // ── Rate limit check ─────────────────────────────────────────
  const limit    = parseInt(PROPS.getProperty('AI_DAILY_LIMIT') || String(MAX_AI_CALLS_PER_DAY), 10);
  const today    = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const lastDate = PROPS.getProperty('AI_CALL_DATE')  || '';
  const count    = lastDate === today
    ? parseInt(PROPS.getProperty('AI_CALL_COUNT') || '0', 10)
    : 0; // new day — reset

  if (count >= limit) {
    throw new Error(
      'Daily AI call limit reached (' + limit + '/day). ' +
      'Resets at midnight. Contact Ron if this is unexpected.'
    );
  }

  // Increment counter (reset date if new day)
  PROPS.setProperty('AI_CALL_DATE',  today);
  PROPS.setProperty('AI_CALL_COUNT', String(count + 1));

  // ── Anthropic API call ───────────────────────────────────────
  const payload = {
    model: "claude-sonnet-4-6",
    max_tokens: 1000,
    messages: [{ role: 'user', content: prompt }]
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': ANTHROPIC_KEY,
      'anthropic-version': '2023-06-01'
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', options);
  const json = JSON.parse(response.getContentText());

  if (json.error) throw new Error(json.error.message);
  return json.content.find(b => b.type === 'text').text;
}
