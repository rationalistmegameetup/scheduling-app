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
 * The spreadsheet's "Behalf" tab records tickets bought for someone else: one row
 * per person, with the email they registered with under "Bought for" and the
 * email on the order under "Bought by". A buyer and everyone they bought for are
 * compared as one party (their tickets against all their registrations).
 *
 * The "Matching emails" tab lists people who used more than one email: the email
 * to treat them as under "Canonical" and the other email under "Other". Their
 * registrations and orders are merged as one person before comparing.
 *
 * The "Comped tickets" tab lists free tickets: the recipient's email under
 * "Email address" and the tickets under "Type", written like the report's ticket
 * column ("2 × Megameetup day events", "Solstice, Overnight room"). They count
 * the same as paid tickets. If the person also has a partly refunded order with
 * a ticket of the same kind, that ticket is taken to be the one refunded and
 * comped instead, so it counts once.
 *
 * The "Given tickets" tab lists tickets someone handed on to someone else: the
 * giver's email under "From", the recipient's under "To", and the tickets under
 * "Tickets" (written the same way). The tickets are taken off the giver's orders
 * and count as the recipient's.
 *
 * The "Canceled registrations" tab lists people who canceled: their email under
 * "Email address" and what they dropped under "No longer registered for" (e.g.
 * "Solstice"; blank means everything). Dropped tickets are taken off their form
 * registration. Someone who dropped everything is left out entirely, and so are
 * their refunded or cancelled orders; if they still hold paid or comped
 * tickets, the report says so.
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
  const res = shoprocketGet_('/orders', { page: 1, limit: 2, mode: 'live', from: ORDERS_SINCE });
  Logger.log('Worked with %s', res.url);
  Logger.log(JSON.stringify(res.body, null, 2).slice(0, 8000));
  const first = (res.body.data || [])[0];
  if (first) {
    const full = shoprocketGet_('/orders/' + encodeURIComponent(first.id), {});
    Logger.log('Single order from %s', full.url);
    Logger.log(JSON.stringify(full.body, null, 2).slice(0, 8000));
  }
}

/** Builds the report and writes it to the "Discrepancies" tab. */
function runReport() {
  const ss = reportSpreadsheet_();
  const canonical = loadMatchingEmails_(ss);
  const registrations = loadRegistrations_(canonical);
  const purchases = loadPurchases_(canonical);
  const behalf = loadBehalf_(ss).map((b) => ({ forEmail: canonical(b.forEmail), byEmail: canonical(b.byEmail) }));
  const compProblems = applyComps_(purchases, loadComps_(ss, canonical));
  const canceled = loadCanceled_(ss, canonical);
  const fullyCanceled = removeCanceledKinds_(registrations, canceled.byEmail);
  const cancelRows = canceled.problems.map((x) => [
    'Canceled registrations row not understood', '', '', x.email, '', '', '',
    'Row ' + x.row + ' of the Canceled registrations tab: "' + x.what + '". Write it like "Solstice" or "Solstice, Overnight room", or leave it blank if they canceled everything.',
  ]).concat(applyCancellations_(registrations, purchases, fullyCanceled));
  const additionalRows = registrations.additionalProblems.map((x) => [
    'Additional registrations row not understood', '', '', x.email, '', '', '',
    'Row ' + x.row + ' of the Additional registrations tab: "' + x.what + '". It needs an email address, and what they\'re registered for written like "Solstice, Megameetup day events".',
  ]);
  // Printed badges vs. current attendees, when Badges.gs and attendees.gs are in the project.
  const badgeRows = typeof badgeDiscrepancies_ === 'function'
    ? badgeDiscrepancies_(registrations, purchases, behalf) : [];
  // Tickets held by people nobody has named, when attendees.gs is in the project.
  const unknownRows = typeof unknownAttendeeRows_ === 'function'
    ? unknownAttendeeRows_(registrations, purchases, behalf) : [];
  const rows = compProblems.concat(additionalRows, cancelRows, compare_(registrations, purchases, behalf),
    unknownRows, badgeRows);
  writeReport_(ss, rows);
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

// Registrations from the form, plus the "Additional registrations" tab. Rows of
// that tab that can't be read are listed in the returned map's
// `additionalProblems` property.
function loadRegistrations_(canonical) {
  const byEmail = new Map();
  FormApp.getActiveForm().getResponses().forEach((response) => {
    const rawEmail = String(response.getRespondentEmail() || '').trim().toLowerCase();
    if (!rawEmail) return;
    const email = canonical(rawEmail);
    const answers = {};
    const byTitle = {}; // original question title -> answer, for other scripts
    response.getItemResponses().forEach((r) => {
      answers[normalize(r.getItem().getTitle())] = r.getResponse();
      byTitle[r.getItem().getTitle()] = r.getResponse();
    });
    const answer = (title) => answers[normalize(title)];
    const kinds = new Set();
    [].concat(answer(REGISTERING_FOR_QUESTION) || []).forEach((choice) => {
      const key = Object.keys(FORM_CHOICE_KINDS).find((c) => normalize(c) === normalize(choice));
      if (key) kinds.add(FORM_CHOICE_KINDS[key]);
    });
    const rawOnBehalf = String(answer(ON_BEHALF_QUESTION) || '').trim();
    const name = String(answer(NAME_QUESTION) || '').trim();
    // Some people put their own name in the on-behalf question; that isn't a second person.
    const onBehalf = rawOnBehalf && !NOT_ON_BEHALF.test(rawOnBehalf) &&
      normalize(rawOnBehalf) !== normalize(name) ? rawOnBehalf : '';
    const prev = byEmail.get(email);
    // Someone who registers again (e.g. to tick a box they missed) is registered
    // for everything ticked on any of their responses; the latest name and
    // plus-one win when given.
    if (prev) prev.kinds.forEach((k) => kinds.add(k));
    // Answers from every response, the latest non-blank one winning per question.
    const allAnswers = Object.assign({}, prev ? prev.answers : {});
    Object.keys(byTitle).forEach((t) => {
      const v = [].concat(byTitle[t]).join(', ').trim();
      if (v) allAnswers[t] = v;
    });
    byEmail.set(email, {
      answers: allAnswers,
      email,
      name: name || (prev ? prev.name : ''),
      kinds,
      onBehalf: onBehalf || (prev ? prev.onBehalf : ''),
      responses: (prev ? prev.responses : 0) + 1,
    });
  });
  addAdditionalRegistrations_(byEmail, canonical);
  return byEmail;
}

// ---------- Shoprocket ----------

// Every live, non-test, non-cancelled order since ORDERS_SINCE, with its items:
// [{ number, status, name, rawEmail, items: [{ name, quantity }] }].
// Reads the "Additional registrations" tab (people registered by hand rather
// than through the form): a name, an email address, and what they're registered
// for, written like the report's ticket column ("Solstice, Megameetup day
// events"). The third column is read whatever its heading. Entries are merged
// into `byEmail` like an extra form response.
function addAdditionalRegistrations_(byEmail, canonical) {
  byEmail.additionalProblems = [];
  const sheet = reportSpreadsheet_().getSheetByName('Additional registrations');
  if (!sheet || sheet.getLastRow() < 2) return;
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(normalize);
  const emailCol = header.findIndex((h) => h.includes('email'));
  const nameCol = header.findIndex((h, i) => i !== emailCol && h.includes('name'));
  const whatCol = header.findIndex((h, i) => i !== emailCol && i !== nameCol && h);
  if (emailCol < 0 || whatCol < 0) {
    throw new Error('The Additional registrations tab needs "Name", "Email address" and "Registered for" columns in its first row.');
  }
  values.slice(1).forEach((row, i) => {
    const rawEmail = String(row[emailCol] || '').trim().toLowerCase();
    const name = nameCol >= 0 ? String(row[nameCol] || '').trim() : '';
    const what = String(row[whatCol] || '').trim();
    if (!rawEmail && !name && !what) return;
    const counts = what ? parseTicketList_(what) : null;
    if (!rawEmail || !counts) {
      byEmail.additionalProblems.push({ row: i + 2, email: rawEmail, what });
      return;
    }
    const email = canonical(rawEmail);
    const prev = byEmail.get(email);
    const kinds = new Set(['S', 'D', 'O'].filter((k) => counts[k]));
    if (prev) prev.kinds.forEach((k) => kinds.add(k));
    byEmail.set(email, {
      email,
      name: (prev && prev.name) || name || email,
      kinds,
      onBehalf: prev ? prev.onBehalf : '',
      answers: prev ? prev.answers : {},
      responses: (prev ? prev.responses : 0) + 1,
    });
  });
}

function fetchOrders_() {
  const orders = [];
  for (let page = 1; ; page++) {
    // See https://shoprocket.io/docs/api#tag/orders/GET/v3/stores/{storeId}/orders
    const { body } = shoprocketGet_('/orders', {
      page, limit: PAGE_SIZE, from: ORDERS_SINCE, mode: 'live', sort: 'placedAt', dir: 'asc',
    });
    const data = body.data || [];
    data.forEach((o) => orders.push(o));
    const total = Number(body.total); // counts every order matching the filters
    // A short page is the last one, whatever the response calls its pagination fields.
    if (data.length < PAGE_SIZE || (total && orders.length >= total) || page > 50) break;
  }
  // Also filter by date here, in case `from` means something else for orders.
  const since = new Date(ORDERS_SINCE).getTime();
  return orders
    .filter((o) => {
      const created = o.placedAt || o.createdAt;
      return !created || new Date(created).getTime() >= since;
    })
    .filter((o) => !o.isTest && String(o.status).toLowerCase() !== 'cancelled')
    .map((summary) => {
      // The list includes up to a few items per order as `itemsPreview`; fetch the
      // full order only when the preview is missing or shorter than the order.
      let order = summary;
      let items = summary.itemsPreview;
      const partlyRefunded = String(summary.paymentStatus || '').toLowerCase() === 'partially_refunded';
      if (partlyRefunded || !Array.isArray(items) || (summary.lineCount && items.length < summary.lineCount)) {
        order = shoprocketGet_('/orders/' + encodeURIComponent(summary.id), {}).body.data || summary;
        items = order.items || summary.itemsPreview || [];
      }
      let lines = items.map((item) => ({
        name: String(item.name || ''),
        variantName: String(item.variantName || ''),
        quantity: Number(item.quantity) || 1,
        unitPrice: Number(item.unitPrice),
      }));
      let status = String(order.paymentStatus || '').toLowerCase();
      let refundUnresolved = false;
      if (partlyRefunded) {
        const lineTotal = lines.reduce((sum, l) => sum + l.quantity * (l.unitPrice || 0), 0);
        const netPaid = paidAmount_(order) - refundedAmount_(order);
        if (netPaid >= Math.min(lineTotal, Number(order.total) || lineTotal)) {
          // Shoprocket already took the refunded tickets off the order (as it
          // does when you refund items), so what's left is fully paid.
          status = 'paid';
        } else {
          const remaining = withoutRefundedUnits_(lines, lineTotal - netPaid);
          if (remaining) {
            lines = remaining; // the refund matched whole tickets: count the rest as paid
            status = 'paid';
          } else {
            refundUnresolved = true;
          }
        }
      }
      return {
        number: '#' + String(order.orderNumber || order.id).replace(/^#/, ''),
        status,
        refundUnresolved,
        name: String(order.customerName || '').trim(),
        rawEmail: String(order.email || summary.email || '').trim().toLowerCase(),
        items: lines.filter((l) => l.quantity > 0).map((l) => ({ name: l.name, variantName: l.variantName, quantity: l.quantity })),
      };
    });
}

// Total successfully charged on an order, in minor units (cents).
function paidAmount_(order) {
  return (order.payments || [])
    .filter((p) => p.kind === 'charge' && p.status === 'succeeded')
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
}

// Total successfully refunded on an order, in minor units (cents).
function refundedAmount_(order) {
  return (order.payments || [])
    .filter((p) => p.kind === 'refund' && p.status === 'succeeded')
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
}

// Works out which tickets a partial refund covered, by finding units whose
// prices add up exactly to the refunded amount. Returns the lines with those
// units taken off, or null when nothing matches, or when matches disagree on
// which kinds of ticket were refunded (then the order is reported for checking
// by hand).
function withoutRefundedUnits_(lines, refunded) {
  if (!refunded || lines.some((l) => !isFinite(l.unitPrice) || l.unitPrice <= 0)) return null;
  const matches = [];
  const take = lines.map(() => 0);
  const search = (i, left) => {
    if (matches.length >= 50) return;
    if (left === 0) return void matches.push(take.slice());
    if (i >= lines.length) return;
    for (let n = 0; n <= lines[i].quantity && n * lines[i].unitPrice <= left; n++) {
      take[i] = n;
      search(i + 1, left - n * lines[i].unitPrice);
    }
    take[i] = 0;
  };
  search(0, refunded);
  if (!matches.length) return null;
  const kindsOf = (m) => {
    const c = { S: 0, D: 0, O: 0, other: 0 };
    m.forEach((n, j) => (c[kindOfProduct(lines[j].name) || 'other'] += n));
    return JSON.stringify(c);
  };
  if (matches.some((m) => kindsOf(m) !== kindsOf(matches[0]))) return null;
  return lines.map((l, i) => Object.assign({}, l, { quantity: l.quantity - matches[0][i] }));
}

// Payment statuses whose tickets don't count.
const VOID_STATUSES = ['refunded', 'cancelled', 'failed'];

// Which days a Megameetup ticket covers: 'saturday', 'sunday' or 'full'.
function megameetupDay_(item) {
  const v = normalize(item.variantName + ' ' + item.name);
  if (v.includes('saturday')) return 'saturday';
  if (v.includes('sunday')) return 'sunday';
  return 'full';
}

function loadPurchases_(canonical) {
  const byEmail = new Map();
  fetchOrders_().forEach((o) => {
    const email = o.rawEmail ? canonical(o.rawEmail) : '';
    const key = email || 'no-email:' + o.number;
    const p = byEmail.get(key) || { email, names: new Set(), aliases: new Set(), counts: { S: 0, D: 0, O: 0 }, orders: [], unpaid: [], other: [] };
    if (o.rawEmail && o.rawEmail !== email) p.aliases.add(o.rawEmail);
    if (o.name) p.names.add(o.name);

    const itemKinds = [];
    const orderCounts = { S: 0, D: 0, O: 0 };
    const orderDays = { full: 0, saturday: 0, sunday: 0 }; // Megameetup tickets by day
    o.items.forEach((item) => {
      const kind = kindOfProduct(item.name);
      if (kind) {
        // Variant included, so a Saturday ticket and a full ticket aren't taken for a duplicate.
        itemKinds.push(item.quantity + kind + ':' + normalize(item.variantName || ''));
        if (!VOID_STATUSES.includes(o.status)) {
          p.counts[kind] += item.quantity;
          orderCounts[kind] += item.quantity;
          if (kind === 'D') orderDays[megameetupDay_(item)] += item.quantity;
        }
      } else {
        p.other.push(item.name);
      }
    });
    p.orders.push({
      number: o.number, status: o.status, refundUnresolved: o.refundUnresolved,
      counts: orderCounts, days: orderDays, signature: itemKinds.sort().join(','),
    });
    if (o.refundUnresolved) {
      p.unpaid.push(o.number + ' (partly refunded; couldn\'t tell which tickets, so all are counted)');
    } else if (o.status && o.status !== 'paid') {
      p.unpaid.push(o.number + ' (' + o.status + ')');
    }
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

// Groups people into parties: each buyer together with everyone the Behalf tab
// says they bought for (and anyone those people bought for, and so on). A party's
// tickets are compared with its members' registrations as a whole.
function parties_(registrations, purchases, behalf) {
  const parent = new Map();
  const find = (e) => {
    if (!parent.has(e)) parent.set(e, e);
    while (parent.get(e) !== e) e = parent.get(e);
    return e;
  };
  const union = (a, b) => parent.set(find(a), find(b));
  registrations.forEach((_, e) => find(e));
  purchases.forEach((_, e) => find(e));
  behalf.forEach(({ forEmail, byEmail }) => union(forEmail, byEmail));
  const groups = new Map();
  parent.forEach((_, e) => {
    const root = find(e);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(e);
  });
  return Array.from(groups.values());
}

function compare_(registrations, purchases, behalf) {
  const rows = [];
  const describe = (counts) =>
    ['S', 'D', 'O']
      .filter((k) => counts[k])
      .map((k) => (counts[k] > 1 ? counts[k] + ' × ' : '') + KIND_LABELS[k])
      .join(', ') || 'nothing';
  const formKinds = (regs) =>
    regs
      .map((r) => ['S', 'D', 'O'].filter((k) => r.kinds.has(k)).map((k) => KIND_LABELS[k]).join(', '))
      .join(' | ');
  const boughtFor = new Map(); // buyer email -> people they bought for
  behalf.forEach(({ forEmail, byEmail }) => {
    if (!boughtFor.has(byEmail)) boughtFor.set(byEmail, []);
    boughtFor.get(byEmail).push(forEmail);
  });

  parties_(registrations, purchases, behalf).forEach((emails) => {
    const regs = emails.map((e) => registrations.get(e)).filter(Boolean);
    const buys = emails.map((e) => purchases.get(e)).filter(Boolean);
    const counts = { S: 0, D: 0, O: 0 };
    const dedupedCounts = { S: 0, D: 0, O: 0 };
    buys.forEach((p) => {
      const d = countsWithoutDuplicates_(p);
      ['S', 'D', 'O'].forEach((k) => {
        counts[k] += p.counts[k];
        dedupedCounts[k] += d[k];
      });
    });
    const behalfNote = buys
      .filter((p) => boughtFor.has(p.email))
      .map((p) => {
        const who = boughtFor.get(p.email).map((e) => (registrations.get(e) || {}).name || e);
        return Array.from(p.names).join(' / ') + ' bought for ' + who.join(', ');
      })
      .join('; ');
    const add = (issue, details, onlyBuy) => {
      const shownBuys = onlyBuy ? [onlyBuy] : buys;
      const aliases = shownBuys.flatMap((p) => Array.from(p.aliases).map((a) => a + ' (as ' + p.email + ')'));
      const aliasNote = aliases.length ? 'Orders also under ' + aliases.join(', ') : '';
      const comps = shownBuys.filter((p) => p.comped).map((p) => describe(p.comped));
      const swapped = shownBuys.flatMap((p) => p.refundedForComp || []);
      const given = shownBuys.filter((p) => p.given).map((p) => describe(p.given) + ' given by ' +
        p.given.from.map((g) => Array.from(g.names)[0] || g.email).join(', '));
      const compNote = [
        (comps.length ? 'Includes comped: ' + comps.join(' + ') : '') +
          (swapped.length ? ' (refunded on ' + swapped.join(', ') + ')' : ''),
        given.length ? 'Includes ' + given.join(' + ') : '',
      ].filter(Boolean).join(' · ');
      rows.push([
        issue,
        onlyBuy ? '' : regs.map((r) => r.name).join(' + '),
        shownBuys.map((p) => Array.from(p.names).join(' / ')).join(' + '),
        (onlyBuy ? [onlyBuy.email] : emails).filter(Boolean).join(', '),
        onlyBuy ? '' : formKinds(regs),
        describe(onlyBuy ? onlyBuy.counts : counts),
        shownBuys.flatMap((p) => p.orders.map((o) => o.number)).join(', '),
        [details, onlyBuy ? '' : behalfNote, aliasNote, compNote].filter(Boolean).join(' · '),
      ]);
    };

    if (!regs.length) {
      buys.forEach((p) => {
        // Solstice registration is closed, so a Solstice-only buyer needn't register.
        const c = countsWithoutDuplicates_(p);
        if (c.S && !c.D && !c.O) return;
        add(!p.email ? 'Order has no email' : p.orders.length ? 'Bought tickets, not registered' : 'Comped tickets, not registered',
          '', p);
      });
    } else if (!buys.length) {
      regs.forEach((reg) => {
        const hint = possibleMatches_(reg.name, purchases, registrations);
        rows.push([
          'Registered, no order under this email', reg.name, '', reg.email, formKinds([reg]), '', '',
          hint ? 'Possibly: ' + hint + ' (if the same person, add them to the Matching emails tab; if they bought for this person, to the Behalf tab)' : '',
        ]);
      });
      return;
    } else {
      // People expected per ticket kind: each registrant, plus anyone they named
      // as registering on behalf of / bringing.
      const people = (k) => regs.reduce((n, r) =>
        n + (kindsInParty_(r, regs).has(k) ? 1 : 0) + (r.kinds.has(k) && plusOne_(r, regs) ? 1 : 0), 0);
      const plusOnes = regs.map((r) => plusOne_(r, regs)).filter(Boolean);
      // Overnight registration has closed, so whether people ticked a room on the
      // form no longer matters: only Solstice and day events are compared.
      ['S', 'D'].forEach((k) => {
        const want = people(k);
        const have = dedupedCounts[k];
        if (want && !counts[k]) {
          add('Registered for ' + KIND_LABELS[k] + ' but didn\'t buy it', want > 1 ? want + ' people registered' : '');
        } else if (!want && counts[k]) {
          // A registrant who bought Solstice but didn't tick it on the form needs
          // nothing done, so that alone isn't reported.
          if (k !== 'S') add('Bought ' + KIND_LABELS[k] + ' but didn\'t register for it', '');
        } else if (have < want) {
          add('Fewer ' + KIND_LABELS[k] + ' tickets than registered people',
            have + ' bought; ' + want + ' registered' + (plusOnes.length ? ' (incl. ' + plusOnes.join(', ') + ')' : '') + '.');
        } else if (k !== 'O' && have > want) {
          add('More ' + KIND_LABELS[k] + ' tickets than registered people',
            have + ' tickets; ' + want + (want > 1 ? ' people' : ' person') + ' on the form' +
            (plusOnes.length ? ' (incl. ' + plusOnes.join(', ') + ')' : '') +
            '. The others may need to register, or be added to the Behalf tab.');
        }
      });
    }
    buys.forEach((p) => commonOrderIssues_(p).forEach((d) => add(d[0], d[1], regs.length ? null : p)));
  });

  return rows;
}

// Ticket counts leaving out orders that repeat an earlier order exactly, so a
// double purchase is reported once (as a duplicate), not also as extra tickets.
// The plus-one a registrant named on the form, unless that person also
// registered themself in the same party (then they'd be counted twice).
function plusOne_(r, partyRegs) {
  if (!r.onBehalf) return '';
  const n = normalize(r.onBehalf);
  return partyRegs.some((o) => o !== r && normalize(o.name) === n) ? '' : r.onBehalf;
}

// What a registrant is registered for, including anything someone else in the
// party registered them for by naming them as their plus-one.
function kindsInParty_(o, partyRegs) {
  const kinds = new Set(o.kinds);
  partyRegs.forEach((r) => {
    if (r !== o && r.onBehalf && normalize(r.onBehalf) === normalize(o.name)) r.kinds.forEach((k) => kinds.add(k));
  });
  return kinds;
}

function countsWithoutDuplicates_(p) {
  const counts = { S: 0, D: 0, O: 0 };
  const seen = new Set();
  p.orders.forEach((o) => {
    if (o.signature && seen.has(o.signature)) return;
    seen.add(o.signature);
    ['S', 'D', 'O'].forEach((k) => (counts[k] += o.counts[k]));
  });
  if (p.comped) ['S', 'D', 'O'].forEach((k) => (counts[k] += p.comped[k]));
  if (p.given) ['S', 'D', 'O'].forEach((k) => (counts[k] += p.given[k]));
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
    out.push(['Room without a megameetup day ticket', 'Needs a megameetup ticket too: a room doesn\'t include admission.']);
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

// ---------- Spreadsheet ----------

function reportSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('REPORT_SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const ss = SpreadsheetApp.create(REPORT_SHEET_NAME);
  ss.getSheets()[0].setName('Discrepancies');
  const behalf = ss.insertSheet('Behalf');
  behalf.getRange(1, 1, 1, 2).setValues([['Bought for', 'Bought by']]).setFontWeight('bold');
  const matching = ss.insertSheet('Matching emails');
  matching.getRange(1, 1, 1, 2).setValues([['Canonical', 'Other']]).setFontWeight('bold');
  const comped = ss.insertSheet('Comped tickets');
  comped.getRange(1, 1, 1, 2).setValues([['Email address', 'Type']]).setFontWeight('bold');
  const additional = ss.insertSheet('Additional registrations');
  additional.getRange(1, 1, 1, 3).setValues([['Name', 'Email address', 'Registered for']]).setFontWeight('bold');
  const canceled = ss.insertSheet('Canceled registrations');
  canceled.getRange(1, 1, 1, 2).setValues([['Email address', 'No longer registered for']]).setFontWeight('bold');
  givenSheet_(ss);
  props.setProperty('REPORT_SPREADSHEET_ID', ss.getId());
  return ss;
}

// Reads the "Behalf" tab: one row per person whose tickets someone else bought,
// with the email they registered with ("Bought for") and the email on the order
// ("Bought by"). For one person who used two emails, use "Matching emails".
function loadBehalf_(ss) {
  const sheet = ss.getSheetByName('Behalf');
  if (!sheet || sheet.getLastRow() < 2) return [];
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(normalize);
  const forCol = header.findIndex((h) => h.includes('for'));
  const byCol = header.findIndex((h) => h.includes('by'));
  if (forCol < 0 || byCol < 0) {
    throw new Error('The Behalf tab needs "Bought for" and "Bought by" columns in its first row.');
  }
  return values
    .slice(1)
    .map((row) => ({
      forEmail: String(row[forCol] || '').trim().toLowerCase(),
      byEmail: String(row[byCol] || '').trim().toLowerCase(),
    }))
    .filter((r) => r.forEmail && r.byEmail && r.forEmail !== r.byEmail);
}

// Reads the "Matching emails" tab: one row per extra email someone used, with
// the email to treat them as ("Canonical") and the other one ("Other"). Returns
// a function mapping any email to its canonical form.
function loadMatchingEmails_(ss) {
  const map = new Map();
  const sheet = ss.getSheetByName('Matching emails');
  if (sheet && sheet.getLastRow() >= 2) {
    const values = sheet.getDataRange().getValues();
    const header = values[0].map(normalize);
    const canonCol = header.findIndex((h) => h.includes('canonical'));
    const otherCol = header.findIndex((h) => h.includes('other'));
    if (canonCol < 0 || otherCol < 0) {
      throw new Error('The Matching emails tab needs "Canonical" and "Other" columns in its first row.');
    }
    values.slice(1).forEach((row) => {
      const canon = String(row[canonCol] || '').trim().toLowerCase();
      const other = String(row[otherCol] || '').trim().toLowerCase();
      if (canon && other && canon !== other) map.set(other, canon);
    });
  }
  return (email) => {
    const seen = new Set();
    while (map.has(email) && !seen.has(email)) {
      seen.add(email);
      email = map.get(email); // follows chains, stops on loops
    }
    return email;
  };
}

// Reads the "Comped tickets" tab: one row per free ticket grant, with the
// recipient's email and the tickets, written like the report's ticket column,
// e.g. "2 × Megameetup day events" or "Solstice, Overnight room". Returns
// { byEmail: Map(email -> {S, D, O}), problems: [rows it couldn't read] },
// plus `gifts` from the Given tickets tab (see loadGifts_).
function loadComps_(ss, canonical) {
  const byEmail = new Map();
  const problems = [];
  const gifts = loadGifts_(ss, canonical);
  const sheet = ss.getSheetByName('Comped tickets');
  if (!sheet || sheet.getLastRow() < 2) return { byEmail, problems, gifts };
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(normalize);
  const emailCol = header.findIndex((h) => h.includes('email'));
  const typeCol = header.findIndex((h) => h.includes('type') || h.includes('ticket'));
  if (emailCol < 0 || typeCol < 0) {
    throw new Error('The Comped tickets tab needs "Email address" and "Type" columns in its first row.');
  }
  values.slice(1).forEach((row, i) => {
    const rawEmail = String(row[emailCol] || '').trim().toLowerCase();
    const type = String(row[typeCol] || '').trim();
    if (!rawEmail && !type) return;
    const counts = parseTicketList_(type);
    if (!rawEmail || !counts) {
      problems.push({ row: i + 2, email: rawEmail, type });
      return;
    }
    const email = canonical(rawEmail);
    const c = byEmail.get(email) || { S: 0, D: 0, O: 0 };
    ['S', 'D', 'O'].forEach((k) => (c[k] += counts[k]));
    byEmail.set(email, c);
  });
  return { byEmail, problems, gifts };
}

// The "Given tickets" tab, created with its headers if it's missing.
function givenSheet_(ss) {
  let sheet = ss.getSheetByName('Given tickets');
  if (!sheet) {
    sheet = ss.insertSheet('Given tickets');
    sheet.getRange(1, 1, 1, 3).setValues([['From', 'To', 'Tickets']]).setFontWeight('bold');
  }
  return sheet;
}

// Reads the "Given tickets" tab: one row per hand-over, with the giver's email
// ("From"), the recipient's ("To") and the tickets ("Tickets"), written like
// "Solstice" or "2 × Megameetup day events". Returns
// { list: [{ from, to, counts }], problems: [rows it couldn't read] }.
function loadGifts_(ss, canonical) {
  const list = [];
  const problems = [];
  const values = givenSheet_(ss).getDataRange().getValues();
  if (values.length < 2) return { list, problems };
  const header = values[0].map(normalize);
  const fromCol = header.findIndex((h) => h.startsWith('from'));
  const toCol = header.findIndex((h) => h.startsWith('to'));
  const typeCol = header.findIndex((h) => h.includes('ticket') || h.includes('type'));
  if (fromCol < 0 || toCol < 0 || typeCol < 0) {
    throw new Error('The Given tickets tab needs "From", "To" and "Tickets" columns in its first row.');
  }
  values.slice(1).forEach((row, i) => {
    const from = String(row[fromCol] || '').trim().toLowerCase();
    const to = String(row[toCol] || '').trim().toLowerCase();
    const type = String(row[typeCol] || '').trim();
    if (!from && !to && !type) return;
    const counts = parseTicketList_(type);
    if (!from || !to || !counts) {
      problems.push({ row: i + 2, from, to, type });
      return;
    }
    list.push({ from: canonical(from), to: canonical(to), counts });
  });
  return { list, problems };
}

// Moves given tickets from the giver's orders to the recipient. Returns report
// rows for Given tickets rows that couldn't be read or applied.
function applyGifts_(purchases, gifts) {
  const rows = gifts.problems.map((x) => [
    'Given tickets row not understood', '', '', [x.from, x.to].filter(Boolean).join(' → '), '', '', '',
    'Row ' + x.row + ' of the Given tickets tab: "' + x.type + '". It needs both emails, and the tickets written like "Solstice" or "2 × Megameetup day events".',
  ]);
  const emptyPurchase = (email) =>
    ({ email, names: new Set(), aliases: new Set(), counts: { S: 0, D: 0, O: 0 }, orders: [], unpaid: [], other: [] });
  gifts.list.forEach((g) => {
    const giver = purchases.get(g.from);
    const moved = { S: 0, D: 0, O: 0 };
    ['S', 'D', 'O'].forEach((k) => {
      let n = g.counts[k];
      // Newest orders first; for day tickets, full-weekend ones first.
      (giver ? giver.orders.slice().reverse() : []).forEach((o) => {
        while (n > 0 && o.counts[k] > 0) {
          o.counts[k]--;
          giver.counts[k]--;
          if (k === 'D' && o.days) {
            const d = ['full', 'saturday', 'sunday'].find((x) => o.days[x] > 0);
            if (d) o.days[d]--;
          }
          n--;
          moved[k]++;
        }
      });
      // Then the giver's comped tickets.
      if (n > 0 && giver && giver.comped && giver.comped[k] > 0) {
        const c = Math.min(n, giver.comped[k]);
        giver.comped[k] -= c;
        giver.counts[k] -= c;
        n -= c;
        moved[k] += c;
      }
      if (n > 0) {
        rows.push([
          'Given tickets row doesn\'t match an order', '', '', g.from + ' → ' + g.to, '', '', '',
          g.from + ' has ' + (g.counts[k] - n) + ' of the ' + g.counts[k] + ' ' + KIND_LABELS[k] + ' ticket(s) the Given tickets tab says they gave away.',
        ]);
      }
    });
    if (!moved.S && !moved.D && !moved.O) return;
    const p = purchases.get(g.to) || emptyPurchase(g.to);
    p.given = p.given || { S: 0, D: 0, O: 0, from: [] };
    ['S', 'D', 'O'].forEach((k) => {
      p.given[k] += moved[k];
      p.counts[k] += moved[k];
    });
    p.given.from.push(giver);
    purchases.set(g.to, p);
  });
  return rows;
}

// "2 × Megameetup day events, Solstice" -> { S: 1, D: 2, O: 0 }; null if any part
// isn't recognized. Accepts ×, x or * for the multiplier.
function parseTicketList_(text) {
  const counts = { S: 0, D: 0, O: 0 };
  const parts = String(text).split(/[,;+\n]/).map((t) => t.trim()).filter(Boolean);
  if (!parts.length) return null;
  for (const part of parts) {
    const m = part.match(/^(\d+)\s*[×x*]\s*(.+)$/i);
    const qty = m ? Number(m[1]) : 1;
    const label = normalize(m ? m[2] : part);
    const kind =
      label.includes('solstice') ? 'S'
      : label.includes('room') || label.includes('overnight') ? 'O'
      : label.includes('megameetup') || label.includes('day') ? 'D'
      : null;
    if (!kind || !qty) return null;
    counts[kind] += qty;
  }
  return counts;
}

// Adds comped tickets to each person's purchases (creating an entry for people
// with comps but no orders). Returns report rows for comp rows it couldn't read.
function applyComps_(purchases, comps) {
  comps.byEmail.forEach((c, email) => {
    const p = purchases.get(email) ||
      { email, names: new Set(), aliases: new Set(), counts: { S: 0, D: 0, O: 0 }, orders: [], unpaid: [], other: [] };
    p.comped = c;
    // A partly refunded order whose refund couldn't be matched to tickets, holding
    // a ticket of a comped kind, is taken to be one where that ticket was
    // refunded and comped instead: count it once.
    const left = { S: c.S, D: c.D, O: c.O };
    p.orders.filter((o) => o.refundUnresolved).forEach((o) => {
      let covered = false;
      ['S', 'D', 'O'].forEach((k) => {
        const n = Math.min(left[k], o.counts[k]);
        if (!n) return;
        o.counts[k] -= n;
        p.counts[k] -= n;
        left[k] -= n;
        covered = true;
      });
      if (covered) {
        p.unpaid = p.unpaid.filter((u) => !u.startsWith(o.number + ' '));
        (p.refundedForComp = p.refundedForComp || []).push(o.number);
      }
    });
    ['S', 'D', 'O'].forEach((k) => (p.counts[k] += c[k]));
    purchases.set(email, p);
  });
  const giftRows = comps.gifts ? applyGifts_(purchases, comps.gifts) : [];
  return giftRows.concat(comps.problems.map((x) => [
    'Comped tickets row not understood', '', '', x.email, '', '', '',
    'Row ' + x.row + ' of the Comped tickets tab: "' + x.type + '". Write it like "2 × Megameetup day events" or "Solstice, Overnight room".',
  ]));
}

// Reads the "Canceled registrations" tab: one row per person, their email under
// "Email address" and, under "No longer registered for", what they dropped,
// written like the report's ticket column ("Solstice" or "Solstice, Overnight
// room"). A blank second column means they canceled everything. Returns
// { byEmail: Map(canonical email -> Set of kinds), problems: [unreadable rows] }.
function loadCanceled_(ss, canonical) {
  const byEmail = new Map();
  const problems = [];
  const sheet = ss.getSheetByName('Canceled registrations');
  if (!sheet || sheet.getLastRow() < 2) return { byEmail, problems };
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(normalize);
  const emailCol = Math.max(0, header.findIndex((h) => h.includes('email')));
  const whatCol = header.findIndex((h, i) => i !== emailCol && (h.includes('no longer') || h.includes('registered for')));
  values.slice(1).forEach((row, i) => {
    const email = String(row[emailCol] || '').trim().toLowerCase();
    if (!email) return;
    const what = whatCol >= 0 ? String(row[whatCol] || '').trim() : '';
    let kinds;
    if (!what) {
      kinds = new Set(['S', 'D', 'O']);
    } else {
      const counts = parseTicketList_(what);
      if (!counts) {
        problems.push({ row: i + 2, email, what });
        return;
      }
      kinds = new Set(['S', 'D', 'O'].filter((k) => counts[k]));
    }
    const key = canonical(email);
    const prev = byEmail.get(key);
    if (prev) prev.forEach((k) => kinds.add(k));
    byEmail.set(key, kinds);
  });
  return { byEmail, problems };
}

// Takes what people canceled off their registrations. Returns the Set of emails
// that canceled everything (all three kinds, or everything they'd registered for).
function removeCanceledKinds_(registrations, canceledByEmail) {
  const fully = new Set();
  canceledByEmail.forEach((kinds, email) => {
    const reg = registrations.get(email);
    if (reg) kinds.forEach((k) => reg.kinds.delete(k));
    if (kinds.size === 3 || (reg && !reg.kinds.size)) fully.add(email);
  });
  return fully;
}

// Takes canceled people out of the comparison: drops their registrations and
// their orders. Returns a report row for anyone who still holds tickets (paid,
// pending or comped), since those may need refunding or un-comping.
function applyCancellations_(registrations, purchases, canceled) {
  const rows = [];
  const describe = (c) =>
    ['S', 'D', 'O'].filter((k) => c[k]).map((k) => (c[k] > 1 ? c[k] + ' × ' : '') + KIND_LABELS[k]).join(', ');
  canceled.forEach((email) => {
    const reg = registrations.get(email);
    registrations.delete(email);
    const p = purchases.get(email);
    if (!p) return;
    purchases.delete(email);
    const held = describe(p.counts);
    if (!held) return; // everything refunded or cancelled: nothing to report
    rows.push([
      'Canceled registration still has tickets',
      reg ? reg.name : '',
      Array.from(p.names).join(' / '),
      email,
      '',
      held,
      p.orders.map((o) => o.number).join(', '),
      [
        p.unpaid.length ? 'Not fully paid: ' + p.unpaid.join(', ') : '',
        p.comped ? 'Includes comped: ' + describe(p.comped) : '',
        'Refund or remove these, or take them off the Canceled registrations tab.',
      ].filter(Boolean).join(' · '),
    ]);
  });
  return rows;
}

// Order of issue types in the report; within a type, rows go by name.
const ISSUE_ORDER = [
  'Registered for Solstice', 'Registered for Megameetup', 'Bought Megameetup', 'Fewer Solstice', 'Fewer Megameetup',
  'More Solstice', 'More Megameetup', 'Registered, no order', 'Room without', 'Possible duplicate', 'Payment',
  'Canceled registration still', 'Bought tickets', 'Comped tickets, not', 'Order has', 'Attendee not known',
  'Printed badge doesn', 'Attending but no printed badge', 'Printed badge for someone',
  'Comped tickets row', 'Given tickets row', 'Additional registrations row', 'Canceled registrations row',
];

function sortRows_(rows) {
  const rank = (issue) => {
    const i = ISSUE_ORDER.findIndex((prefix) => issue.startsWith(prefix));
    return i < 0 ? ISSUE_ORDER.length : i;
  };
  const name = (r) => String(r[1] || r[2] || r[3]).toLowerCase();
  return rows.slice().sort((a, b) =>
    rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]) || name(a).localeCompare(name(b)));
}

function writeReport_(ss, rows) {
  rows = sortRows_(rows);
  const sheet = ss.getSheetByName('Discrepancies') || ss.insertSheet('Discrepancies', 0);
  sheet.clearContents();
  const header = ['Issue', 'Name on form', 'Name on order', 'Email', 'Registered for', 'Bought (paid) or comped', 'Orders', 'Details'];
  const stamp = 'Updated ' + Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd HH:mm z') + ' · ' + rows.length + ' issues';
  sheet.getRange(1, 1).setValue(stamp);
  sheet.getRange(2, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  if (rows.length) sheet.getRange(3, 1, rows.length, header.length).setValues(rows);
  sheet.setFrozenRows(2);
  sheet.autoResizeColumns(1, header.length);
  Logger.log('Report with %s issues: %s', rows.length, ss.getUrl());
}
