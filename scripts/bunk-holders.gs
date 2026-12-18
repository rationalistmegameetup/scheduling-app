/**
 * Lists everyone with a bunk: which kind (One of 8, One of 6, or a room to
 * themself) and their rooming preferences from the registration form, or that
 * they haven't registered. Run `logBunkHolders` and read the execution log.
 *
 * Lives in the same Apps Script project as ticket-discrepancy-report.gs and
 * uses its helpers and settings: the SHOPROCKET_SECRET_KEY
 * and REPORT_SPREADSHEET_ID script properties, and the spreadsheet's Matching
 * emails, Behalf, Comped tickets and Canceled registrations tabs.
 *
 * Bunks on an order go to people in this order: the buyer
 * (if they registered for a room), then people the Behalf tab says they bought
 * for, then a plus-one named on a room registrant's form, then "unknown, bought
 * by <buyer>". A single bunk whose buyer didn't tick a room is taken to be the
 * buyer's own. Comped rooms go to the email on the Comped tickets tab.
 *
 * At the end it lists anyone who ticked an overnight room on the form but has
 * no bunk: none bought, comped, or bought for them by someone on the Behalf tab.
 *
 * Rooming preferences are the answers to the form's "Megameetup Overnight"
 * questions, matched by the first line of their titles (ROOMING_QUESTIONS).
 *
 * For just the overnighters' email addresses, run `logOvernighterEmails`.
 */

const ROOMING_QUESTIONS = [
  'Requested roommates',
  'Coed vs Segregated',
  'Noise and Late Night Preferences',
];

// Whether a room product is a whole room to oneself.
function isPrivateRoomProduct_(productName) {
  const n = normalize(productName);
  return n.includes('yourself') || n.includes('private') || n.includes('entire room');
}

function roomKind_(productName) {
  const n = normalize(productName);
  if (isPrivateRoomProduct_(productName)) return 'Room to themself';
  const m = n.match(/one of (\d+)/);
  return m ? 'One of ' + m[1] : productName;
}

function roomingPreferences_(reg) {
  if (!reg || !reg.answers) return [];
  return Object.keys(reg.answers)
    .map((title) => ({ title, label: title.split('\n')[0].trim() }))
    .filter((q) => ROOMING_QUESTIONS.some((r) => normalize(r) === normalize(q.label)))
    .sort((a, b) =>
      ROOMING_QUESTIONS.findIndex((r) => normalize(r) === normalize(a.label)) -
      ROOMING_QUESTIONS.findIndex((r) => normalize(r) === normalize(b.label)))
    .map((q) => q.label + ': ' + reg.answers[q.title]);
}

function logBunkHolders() {
  const { holders, registrations } = bunkHolders_();

  const out = [];
  const counts = {};
  holders.forEach((h, i) => {
    counts[h.kind] = (counts[h.kind] || 0) + 1;
    let who = h.name;
    if (h.name === 'unknown') who = 'Unknown';
    if (h.plusOneOf) who += ' (named on ' + h.plusOneOf + '\'s form)';
    if (h.boughtBy) who += ', bought by ' + h.boughtBy;
    out.push((i + 1) + '. ' + who + ' — ' + h.kind + ' [' + h.source + ']' + (h.email ? ' <' + h.email + '>' : ''));
    if (h.canceled) {
      out.push('     Canceled registration.');
    } else if (h.email && !h.registered) {
      out.push('     Didn\'t register.');
    } else if (h.email) {
      const prefs = roomingPreferences_(registrations.get(h.email));
      if (h.didntTickRoom) out.push('     Registered, but didn\'t tick an overnight room.');
      if (prefs.length) prefs.forEach((p) => out.push('     ' + p));
      else out.push('     Registered; no rooming preferences given.');
    } else {
      out.push('     No registration found for this person.');
    }
  });
  // Registered for an overnight room, but no bunk bought, comped or bought for them.
  const holderEmails = new Set(holders.map((h) => h.email).filter(Boolean));
  const missing = [];
  registrations.forEach((r, email) => {
    if (r.kinds.has('O') && !holderEmails.has(email)) missing.push(r);
  });
  missing.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  if (missing.length) {
    out.push('', 'REGISTERED FOR A BUNK BUT HAS NONE (' + missing.length + '): no bunk bought, comped, or bought for them');
    missing.forEach((r, i) => {
      out.push((i + 1) + '. ' + r.name + ' <' + r.email + '>');
      roomingPreferences_(r).forEach((p) => out.push('     ' + p));
    });
  }

  out.unshift(
    'PEOPLE WITH BUNKS (' + holders.length + '): ' +
    Object.keys(counts).map((k) => counts[k] + ' × ' + k).join(', '),
    '');
  Logger.log(out.join('\n'));}

/**
 * Logs the email addresses of everyone with a bunk, comma-separated for
 * pasting into an email. Bunk holders without an email address (plus-ones
 * named on someone's form, or unknown) are listed by name after it.
 */
function logOvernighterEmails() {
  const holders = bunkHolders_().holders;
  const emails = Array.from(new Set(holders.map((h) => h.email).filter(Boolean))).sort();
  const noEmail = holders.filter((h) => !h.email).map((h) =>
    (h.name === 'unknown' ? 'Unknown' : h.name) + (h.plusOneOf ? ' (named on ' + h.plusOneOf + '\'s form)' : '') +
    (h.boughtBy ? ', bought by ' + h.boughtBy : ''));
  Logger.log(holders.length + ' bunks; ' + emails.length + ' email addresses:');
  Logger.log(emails.join(', '));
  if (noEmail.length) Logger.log('No email address: ' + noEmail.join('; '));
}

// Everyone with a bunk, and the registrations (canceled ones removed).
function bunkHolders_() {
  const ss = reportSpreadsheet_();
  const canonical = loadMatchingEmails_(ss);
  const registrations = loadRegistrations_(canonical);
  const canceled = removeCanceledKinds_(registrations, loadCanceled_(ss, canonical).byEmail);
  canceled.forEach((e) => registrations.delete(e));
  const behalf = loadBehalf_(ss).map((b) => ({ forEmail: canonical(b.forEmail), byEmail: canonical(b.byEmail) }));
  const comps = loadComps_(ss, canonical).byEmail;

  // Bunks per buyer: one entry per bunk (a private room is one entry).
  const buyers = new Map(); // email -> { email, name, rooms: [{ kind, order, partlyRefunded }] }
  fetchOrders_().forEach((o) => {
    if (VOID_STATUSES.includes(o.status)) return;
    const email = o.rawEmail ? canonical(o.rawEmail) : 'no-email:' + o.number;
    o.items.forEach((item) => {
      if (kindOfProduct(item.name) !== 'O') return;
      const b = buyers.get(email) || { email, name: o.name, rooms: [] };
      for (let i = 0; i < item.quantity; i++) {
        b.rooms.push({ kind: roomKind_(item.name), order: o.number, partlyRefunded: !!o.refundUnresolved });
      }
      if (!b.name) b.name = o.name;
      buyers.set(email, b);
    });
  });

  const wantsRoom = (email) => registrations.has(email) && registrations.get(email).kinds.has('O');
  const holders = []; // { name, email, kind, source, registered }
  const assigned = new Set();
  const compKinds = new Map(); // email -> kinds of paid bunks that comps replaced
  const holderFor = (email, fallbackName) => ({
    name: (registrations.get(email) || {}).name || fallbackName || email,
    email,
    registered: registrations.has(email),
    canceled: canceled.has(email),
  });

  buyers.forEach((b) => {
    // A comp that replaced this buyer's own refunded bunk counts once (as the comp).
    let replaced = Math.min((comps.get(b.email) || {}).O || 0, b.rooms.filter((r) => r.partlyRefunded).length);
    const rooms = b.rooms.filter((r) => {
      if (r.partlyRefunded && replaced > 0) {
        replaced--;
        compKinds.set(b.email, (compKinds.get(b.email) || []).concat(r.kind));
        return false;
      }
      return true;
    });
    if (!rooms.length) return;
    const queue = rooms.slice();
    const give = (h) => holders.push(Object.assign(h, { kind: queue[0].kind, source: queue.shift().order }));

    if (wantsRoom(b.email) && !assigned.has(b.email)) {
      give(holderFor(b.email, b.name));
      assigned.add(b.email);
    }
    const boughtFor = behalf.filter((x) => x.byEmail === b.email).map((x) => x.forEmail);
    boughtFor
      .sort((x, y) => Number(wantsRoom(y)) - Number(wantsRoom(x)))
      .forEach((e) => {
        if (!queue.length || assigned.has(e)) return;
        give(Object.assign(holderFor(e), { boughtBy: b.name }));
        assigned.add(e);
      });
    [b.email].concat(boughtFor).forEach((e) => {
      const r = registrations.get(e);
      if (queue.length && r && r.onBehalf && r.kinds.has('O')) {
        give({ name: r.onBehalf, email: '', registered: false, plusOneOf: r.name, boughtBy: b.name });
      }
    });
    if (queue.length && !assigned.has(b.email)) {
      // A buyer who didn't tick a room (or didn't register) most likely has one
      // of the bunks they bought themselves.
      give(Object.assign(holderFor(b.email, b.name), { didntTickRoom: registrations.has(b.email) }));
      assigned.add(b.email);
    }
    while (queue.length) give({ name: 'unknown', email: '', registered: false, boughtBy: b.name });
  });

  comps.forEach((c, email) => {
    const b = buyers.get(email);
    for (let i = 0; i < c.O; i++) {
      const h = holderFor(email, b && b.name);
      const was = (compKinds.get(email) || [])[i];
      h.kind = was || 'Comped (One of 6 or 8)';
      h.source = was ? 'comped, replacing a refunded paid bunk' : 'comped';
      holders.push(h);
    }
  });

  const order = { 'Room to themself': 0, 'One of 8': 1, 'One of 6': 2 };
  holders.sort((a, b) =>
    ((a.kind in order) ? order[a.kind] : 3) - ((b.kind in order) ? order[b.kind] : 3) ||
    Number(a.name === 'unknown') - Number(b.name === 'unknown') ||
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

  return { holders, registrations };
}
