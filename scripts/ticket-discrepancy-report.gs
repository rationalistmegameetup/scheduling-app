/**
 * Compares Shoprocket ticket orders with the ECRM registration form and writes
 * the discrepancies to a Google Sheet.
 *
 * Add this as a second file in the same Apps Script project as
 * registration-form-to-airtable.gs (it reuses that file's question titles and
 * normalize()). In the Apps Script editor: Files "+" -> Script -> name it
 * "ticket-discrepancy-report", paste this in, save.
 *
 * Setup:
 *  1. Shoprocket dashboard -> API keys: create a secret key (sk_live_...).
 *     Project Settings -> Script properties -> add SHOPROCKET_SECRET_KEY.
 *     This key has full access to the shop: keep it only in script properties,
 *     and note that anyone who can edit this form's script can read it.
 *  2. Run `testShoprocket` once. It fetches one page of orders and logs what came
 *     back, so problems with the key or the API show up before anything else.
 *  3. Run `runReport`. The first run creates a spreadsheet called
 *     "ECRM ticket discrepancies" in your Drive and logs its link; later runs
 *     replace the contents of its "Discrepancies" tab.
 *  4. Optional: run `installDailyReport` to refresh the report every morning.
 *
 * People are matched by email: the form's collected email against the email on
 * each Shoprocket order.
 *
 * API reference: https://shoprocket.io/docs/api#tag/orders (the secret key needs
 * the "View orders" and "View customers" permissions only).
 */

const SHOPROCKET_STORE_ID = 'str_034tbghKJjbJnLUhnsXLFg';
const SHOPROCKET_API = 'https://api.shoprocket.io/v3';
// Only orders placed on or after this date are compared (this year's event).
const ORDERS_SINCE = '2026-09-01';
const PAGE_SIZE = 100; // Shoprocket's maximum `limit`.
const REPORT_SHEET_NAME = 'ECRM ticket discrepancies';

// Ticket kinds. S = Solstice, D = megameetup day events, O = overnight room.
const KIND_LABELS = { S: 'Solstice', D: 'Megameetup day events', O: 'Overnight room' };
const FORM_CHOICE_KINDS = {
  'Solstice': 'S',
  'NYC Megameetup Day Events': 'D',
  'NYC Megameetup Overnight Room': 'O',
};
function kindOfProduct(productName) {
  const n = normalize(productName);
  if (n.includes('solstice')) return 'S';
  if (n.includes('room')) return 'O';
  if (n.includes('megameetup')) return 'D';
  return null;
}

/** Fetches one page of orders and logs the raw response, to check the key and API. */
function testShoprocket() {
  const res = shoprocketGet_('/orders', { page: 1, limit: 2, mode: 'live' });
  Logger.log('Worked with %s', res.url);
  Logger.log(JSON.stringify(res.body, null, 2).slice(0, 8000));
  const first = (Array.isArray(res.body) ? res.body : field_(res.body, 'data', 'orders', 'items', 'results') || [])[0];
  if (first) {
    const full = shoprocketGet_('/orders/' + encodeURIComponent(field_(first, 'id')), {});
    Logger.log('Single order from %s', full.url);
    Logger.log(JSON.stringify(full.body, null, 2).slice(0, 8000));
  }
}

/** Builds the report and writes it to the "Discrepancies" tab. */
function runReport() {
  const registrations = loadRegistrations_();
  const purchases = loadPurchases_();
  const rows = compare_(registrations, purchases);
  writeReport_(rows);
}

/** Refreshes the report every day around 7am in the script's time zone. */
function installDailyReport() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'runReport')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('runReport').timeBased().everyDays(1).atHour(7).create();
  runReport();
}

// ---------- Google Form ----------

function loadRegistrations_() {
  const byEmail = new Map();
  FormApp.getActiveForm().getResponses().forEach((response) => {
    const email = String(response.getRespondentEmail() || '').trim().toLowerCase();
    if (!email) return;
    const answers = {};
    response.getItemResponses().forEach((r) => {
      answers[normalize(r.getItem().getTitle())] = r.getResponse();
    });
    const answer = (title) => answers[normalize(title)];
    const kinds = new Set();
    [].concat(answer(REGISTERING_FOR_QUESTION) || []).forEach((choice) => {
      const key = Object.keys(FORM_CHOICE_KINDS).find((c) => normalize(c) === normalize(choice));
      if (key) kinds.add(FORM_CHOICE_KINDS[key]);
    });
    const onBehalf = String(answer(ON_BEHALF_QUESTION) || '').trim();
    const prev = byEmail.get(email);
    byEmail.set(email, {
      email,
      name: String(answer(NAME_QUESTION) || '').trim(),
      kinds, // the latest response from an email wins
      onBehalf: onBehalf && !NOT_ON_BEHALF.test(onBehalf) ? onBehalf : '',
      responses: (prev ? prev.responses : 0) + 1,
    });
  });
  return byEmail;
}

// ---------- Shoprocket ----------

// Reads the first present field, accepting camelCase or snake_case names.
function field_(obj, ...names) {
  if (!obj) return undefined;
  for (const name of names) {
    const snake = name.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
    if (obj[name] !== undefined && obj[name] !== null) return obj[name];
    if (obj[snake] !== undefined && obj[snake] !== null) return obj[snake];
  }
  return undefined;
}

function loadPurchases_() {
  const orders = [];
  for (let page = 1; ; page++) {
    // See https://shoprocket.io/docs/api#tag/orders/GET/v3/stores/{storeId}/orders
    const { body } = shoprocketGet_('/orders', {
      page, limit: PAGE_SIZE, from: ORDERS_SINCE, mode: 'live', sort: 'placedAt', dir: 'asc',
    });
    const data = Array.isArray(body) ? body : field_(body, 'data', 'orders', 'items', 'results') || [];
    data.forEach((o) => orders.push(o));
    const total = Number(field_(body, 'total') || field_(field_(body, 'meta', 'pagination') || {}, 'total'));
    // A short page is the last one, whatever the response calls its pagination fields.
    if (data.length < PAGE_SIZE || (total && orders.length >= total) || page > 50) break;
  }
  // Also filter by date here, in case `from` means something else for orders.
  const since = new Date(ORDERS_SINCE).getTime();
  const recent = orders.filter((o) => {
    const created = field_(o, 'createdAt', 'placedAt', 'created');
    return !created || new Date(created).getTime() >= since;
  });

  const byEmail = new Map();
  recent.forEach((summary) => {
    // The list may leave out line items or the customer's name; fetch the full order if so.
    let order = summary;
    const hasItems = Array.isArray(field_(order, 'items', 'lineItems'));
    const hasEmail = field_(field_(order, 'customer') || {}, 'email') || field_(order, 'customerEmail', 'email');
    if (!hasItems || !hasEmail) {
      const full = shoprocketGet_('/orders/' + encodeURIComponent(field_(summary, 'id')), {}).body;
      order = field_(full, 'data', 'order') || full || summary;
    }
    const customer = field_(order, 'customer') || {};
    const email = String(
      field_(customer, 'email') || field_(order, 'customerEmail', 'email') || field_(summary, 'customerEmail', 'email') || ''
    )
      .trim()
      .toLowerCase();
    const status = String(field_(order, 'paymentStatus') || field_(summary, 'paymentStatus') || '').toLowerCase();
    const number = '#' + String(field_(order, 'orderNumber', 'number') || field_(summary, 'orderNumber', 'number') || field_(order, 'id')).replace(/^#/, '');
    const name =
      [field_(customer, 'firstName'), field_(customer, 'lastName')].filter(Boolean).join(' ') ||
      field_(customer, 'name') || field_(order, 'customerName') || '';

    const key = email || 'no-email:' + number;
    const p = byEmail.get(key) || { email, names: new Set(), counts: { S: 0, D: 0, O: 0 }, orders: [], unpaid: [], other: [] };
    if (name) p.names.add(name);

    const itemKinds = [];
    const orderCounts = { S: 0, D: 0, O: 0 };
    (field_(order, 'items', 'lineItems') || []).forEach((item) => {
      const productName = String(field_(item, 'productName', 'name', 'title') || field_(field_(item, 'product') || {}, 'name') || '');
      const kind = kindOfProduct(productName);
      const qty = Number(field_(item, 'quantity', 'qty')) || 1;
      if (kind) {
        itemKinds.push(qty + kind);
        if (!['refunded', 'cancelled', 'failed'].includes(status)) {
          p.counts[kind] += qty;
          orderCounts[kind] += qty;
        }
      } else {
        p.other.push(productName);
      }
    });
    p.orders.push({ number, status, counts: orderCounts, signature: itemKinds.sort().join(',') });
    if (status && status !== 'paid') p.unpaid.push(number + ' (' + status + ')');
    byEmail.set(key, p);
  });
  return byEmail;
}

function shoprocketGet_(path, params) {
  const key = PropertiesService.getScriptProperties().getProperty('SHOPROCKET_SECRET_KEY');
  if (!key) throw new Error('Set the SHOPROCKET_SECRET_KEY script property first.');
  const query = Object.keys(params)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(params[k]))
    .join('&');
  // The working path is /v3/stores/{store}/...; Shoprocket's docs instead show
  // /v3/private/... paths, which are kept as fallbacks in case that changes.
  const bases = [
    SHOPROCKET_API + '/stores/' + SHOPROCKET_STORE_ID,
    SHOPROCKET_API + '/private/stores/' + SHOPROCKET_STORE_ID,
    SHOPROCKET_API + '/private',
  ];
  const errors = [];
  for (const base of bases) {
    const url = base + path + (query ? '?' + query : '');
    const res = UrlFetchApp.fetch(url, {
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    if (code === 429) {
      Utilities.sleep(15000);
      return shoprocketGet_(path, params);
    }
    if (code < 300) return { url, body: JSON.parse(res.getContentText()) };
    errors.push(code + ' from ' + url + ': ' + res.getContentText().slice(0, 300));
    if (code !== 404 && code !== 405) break; // A real error, not a wrong path.
  }
  throw new Error('Shoprocket API request failed.\n' + errors.join('\n'));
}

// ---------- Comparison ----------

function compare_(registrations, purchases) {
  const rows = [];
  const describe = (counts) =>
    ['S', 'D', 'O']
      .filter((k) => counts[k])
      .map((k) => (counts[k] > 1 ? counts[k] + ' × ' : '') + KIND_LABELS[k])
      .join(', ') || 'nothing';
  const formKinds = (reg) =>
    ['S', 'D', 'O'].filter((k) => reg.kinds.has(k)).map((k) => KIND_LABELS[k]).join(', ');
  const add = (issue, reg, p, details) =>
    rows.push([
      issue,
      reg ? reg.name : '',
      p && p.names.size ? Array.from(p.names).join(' / ') : '',
      (reg && reg.email) || (p && p.email) || '',
      reg ? formKinds(reg) : '',
      p ? describe(p.counts) : '',
      p ? p.orders.map((o) => o.number).join(', ') : '',
      details,
    ]);

  registrations.forEach((reg, email) => {
    const p = purchases.get(email);
    if (!p) {
      const hint = possibleMatches_(reg.name, purchases, registrations);
      add('Registered, no order under this email', reg, null, hint ? 'Possibly: ' + hint : '');
      return;
    }
    ['S', 'D', 'O'].forEach((k) => {
      if (reg.kinds.has(k) && !p.counts[k]) {
        add('Registered for ' + KIND_LABELS[k] + ' but didn\'t buy it', reg, p, '');
      } else if (!reg.kinds.has(k) && p.counts[k]) {
        add('Bought ' + KIND_LABELS[k] + ' but didn\'t register for it', reg, p, '');
      }
    });
    const party = reg.onBehalf ? 2 : 1;
    const withoutDuplicates = countsWithoutDuplicates_(p);
    ['S', 'D'].forEach((k) => {
      if (withoutDuplicates[k] > party) {
        add('More ' + KIND_LABELS[k] + ' tickets than registered people', reg, p,
          p.counts[k] + ' tickets; ' + party + (party > 1 ? ' people (incl. ' + reg.onBehalf + ')' : ' person') +
          ' on the form. The others may need to register.');
      }
    });
    commonOrderIssues_(p).forEach((d) => add(d[0], reg, p, d[1]));
  });

  purchases.forEach((p, key) => {
    if (registrations.has(p.email)) return;
    add(p.email ? 'Bought tickets, not registered' : 'Order has no email', null, p,
      p.counts.O ? 'Has a room: no rooming preferences on file.' : '');
    commonOrderIssues_(p).forEach((d) => add(d[0], null, p, d[1]));
  });

  const order = (issue) =>
    [
      'Registered for', 'Bought Solstice', 'Bought Megameetup', 'Bought Overnight', 'Registered, no',
      'More ', 'Possible duplicate', 'Payment', 'Room without', 'Bought tickets', 'Order has',
    ].findIndex((prefix) => issue.startsWith(prefix));
  rows.sort((a, b) => order(a[0]) - order(b[0]) || String(a[1] || a[2]).localeCompare(String(b[1] || b[2])));
  return rows;
}

// Ticket counts leaving out orders that repeat an earlier order exactly, so a
// double purchase is reported once (as a duplicate), not also as extra tickets.
function countsWithoutDuplicates_(p) {
  const counts = { S: 0, D: 0, O: 0 };
  const seen = new Set();
  p.orders.forEach((o) => {
    if (o.signature && seen.has(o.signature)) return;
    seen.add(o.signature);
    ['S', 'D', 'O'].forEach((k) => (counts[k] += o.counts[k]));
  });
  return counts;
}

function commonOrderIssues_(p) {
  const out = [];
  const seen = {};
  p.orders.forEach((o) => {
    if (o.signature && seen[o.signature]) {
      out.push(['Possible duplicate order', o.number + ' has the same tickets as ' + seen[o.signature]]);
    } else if (o.signature) {
      seen[o.signature] = o.number;
    }
  });
  if (p.unpaid.length) out.push(['Payment not complete', p.unpaid.join(', ')]);
  if (p.counts.O && !p.counts.D) {
    out.push(['Room without a megameetup day ticket', 'Check whether the room includes entry.']);
  }
  return out;
}

// Orders whose customer name shares a word with the registrant's name and whose
// email isn't registered: likely the same person using a different email.
function possibleMatches_(name, purchases, registrations) {
  const words = normalize(name).split(' ').filter((w) => w.length >= 3);
  if (!words.length) return '';
  const hits = [];
  purchases.forEach((p) => {
    if (registrations.has(p.email)) return;
    const theirs = new Set(normalize(Array.from(p.names).join(' ')).split(' '));
    if (words.some((w) => theirs.has(w))) {
      hits.push(Array.from(p.names).join(' / ') + ' (' + p.orders.map((o) => o.number).join(', ') + ')');
    }
  });
  return hits.join('; ');
}

// ---------- Output ----------

function writeReport_(rows) {
  const props = PropertiesService.getScriptProperties();
  let ss;
  const id = props.getProperty('REPORT_SPREADSHEET_ID');
  if (id) {
    ss = SpreadsheetApp.openById(id);
  } else {
    ss = SpreadsheetApp.create(REPORT_SHEET_NAME);
    props.setProperty('REPORT_SPREADSHEET_ID', ss.getId());
  }
  let sheet = ss.getSheetByName('Discrepancies');
  if (!sheet) {
    sheet = ss.getSheets()[0];
    sheet.setName('Discrepancies');
  }
  sheet.clearContents();
  const header = ['Issue', 'Name on form', 'Name on order', 'Email', 'Registered for', 'Bought (paid)', 'Orders', 'Details'];
  const stamp = 'Updated ' + Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd HH:mm z') + ' · ' + rows.length + ' issues';
  sheet.getRange(1, 1).setValue(stamp);
  sheet.getRange(2, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  if (rows.length) sheet.getRange(3, 1, rows.length, header.length).setValues(rows);
  sheet.setFrozenRows(2);
  sheet.autoResizeColumns(1, header.length);
  Logger.log('Report with %s issues: %s', rows.length, ss.getUrl());
}
