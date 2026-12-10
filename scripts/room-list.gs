/**
 * Lists who has a shared-room bunk and who has a private room, and how many
 * bunks that adds up to (a private room counts as six). Run `logRoomList` and
 * read the result in the execution log.
 *
 * Lives in the same Apps Script project as ticket-discrepancy-report.gs and
 * uses its helpers and settings: the SHOPROCKET_SECRET_KEY and
 * REPORT_SPREADSHEET_ID script properties, and the spreadsheet's Matching
 * emails, Behalf, Comped tickets and Canceled registrations tabs.
 *
 * Who gets each bunk on an order:
 *  1. the buyer, if they registered for an overnight room on the form;
 *  2. people the Behalf tab says the buyer bought for, who registered for a room
 *     (then anyone else the buyer bought for);
 *  3. the name a room registrant gave as "registering on behalf of";
 *  4. otherwise "unknown, bought by <buyer>".
 * Comped rooms (Comped tickets tab) go to the email they're listed under. If
 * that person also has a partly refunded room order, the comp is taken to
 * replace the refunded bunk, so it counts once.
 */

const BUNKS_PER_PRIVATE_ROOM = 6;

function isPrivateRoom_(productName) {
  const n = normalize(productName);
  return n.includes('yourself') || n.includes('private') || n.includes('entire room');
}

function logRoomList() {
  const ss = reportSpreadsheet_();
  const canonical = loadMatchingEmails_(ss);
  const registrations = loadRegistrations_(canonical);
  const canceled = removeCanceledKinds_(registrations, loadCanceled_(ss, canonical).byEmail);
  canceled.forEach((e) => registrations.delete(e));
  const behalf = loadBehalf_(ss).map((b) => ({ forEmail: canonical(b.forEmail), byEmail: canonical(b.byEmail) }));
  const comps = loadComps_(ss, canonical).byEmail;

  // Rooms per buyer, from orders whose payment counts.
  const buyers = new Map(); // email -> { email, name, bunks, privates, orders, partlyRefundedBunks }
  fetchOrders_().forEach((o) => {
    if (VOID_STATUSES.includes(o.status)) return;
    const email = o.rawEmail ? canonical(o.rawEmail) : 'no-email:' + o.number;
    o.items.forEach((item) => {
      if (kindOfProduct(item.name) !== 'O') return;
      const b = buyers.get(email) ||
        { email, name: o.name, bunks: 0, privates: 0, orders: [], partlyRefundedBunks: 0 };
      if (isPrivateRoom_(item.name)) {
        b.privates += item.quantity;
      } else {
        b.bunks += item.quantity;
        if (o.status === 'partially_refunded') b.partlyRefundedBunks += item.quantity;
      }
      if (!b.orders.includes(o.number)) b.orders.push(o.number);
      if (!b.name) b.name = o.name;
      buyers.set(email, b);
    });
  });

  const nameOf = (email) => (registrations.get(email) || {}).name || (buyers.get(email) || {}).name || email;
  const registeredNote = (email) => {
    if (canceled.has(email)) return ' (canceled registration)';
    return registrations.has(email) ? '' : ' (not registered)';
  };
  const wantsRoom = (email) => registrations.has(email) && registrations.get(email).kinds.has('O');

  const bunkLines = [];
  const privateLines = [];
  const assigned = new Set(); // emails that already have a bunk

  buyers.forEach((b) => {
    const label = b.name || b.email;
    const orders = ' [' + b.orders.join(', ') + ']';
    // A comp that replaces this buyer's own refunded bunk isn't an extra bunk.
    const comped = (comps.get(b.email) || {}).O || 0;
    const replaced = Math.min(comped, b.partlyRefundedBunks);
    let spare = b.bunks - replaced;

    for (let i = 0; i < b.privates; i++) {
      privateLines.push(label + registeredNote(b.email) + orders);
    }
    if (spare <= 0) return;

    const takers = [];
    const take = (who) => {
      if (spare <= 0) return;
      takers.push(who);
      spare--;
    };
    // 1. The buyer, unless their own room is a private one.
    if (wantsRoom(b.email) && !b.privates && !assigned.has(b.email)) {
      take(label);
      assigned.add(b.email);
    }
    // 2. People bought for, registered for a room first.
    const boughtFor = behalf.filter((x) => x.byEmail === b.email).map((x) => x.forEmail);
    boughtFor
      .sort((x, y) => Number(wantsRoom(y)) - Number(wantsRoom(x)))
      .forEach((e) => {
        if (assigned.has(e) || spare <= 0) return;
        take(nameOf(e) + registeredNote(e) + ', bought by ' + label);
        assigned.add(e);
      });
    // 3. Named plus-ones of room registrants in this party.
    [b.email].concat(boughtFor).forEach((e) => {
      const r = registrations.get(e);
      if (r && r.onBehalf && r.kinds.has('O')) take(r.onBehalf + ' (named on ' + r.name + '\'s form), bought by ' + label);
    });
    // 4. The rest.
    while (spare > 0) take('unknown, bought by ' + label);
    if (!wantsRoom(b.email) && !b.privates && takers[0] && takers[0].startsWith('unknown') && b.bunks - replaced === 1) {
      // A single bunk with no room registration is most likely the buyer's own.
      takers[0] = label + (registrations.has(b.email) ? ' (didn\'t register for a room)' : registeredNote(b.email));
      assigned.add(b.email);
    }
    takers.forEach((t) => bunkLines.push(t + orders));
  });

  // Comped bunks, other than those replacing a refunded paid one.
  comps.forEach((c, email) => {
    const b = buyers.get(email);
    const replaced = b ? Math.min(c.O, b.partlyRefundedBunks) : 0;
    for (let i = 0; i < c.O; i++) {
      bunkLines.push(nameOf(email) + registeredNote(email) + (i < replaced ? ' (comped, paid bunk refunded)' : ' (comped)'));
    }
  });

  const sortCI = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase());
  bunkLines.sort((a, b) => Number(a.startsWith('unknown')) - Number(b.startsWith('unknown')) || sortCI(a, b));
  privateLines.sort(sortCI);

  // Room registrants with no bunk found anywhere.
  const missing = [];
  registrations.forEach((r, email) => {
    if (!r.kinds.has('O')) return;
    const has = assigned.has(email) || buyers.has(email) || (comps.get(email) || {}).O;
    if (!has) missing.push(r.name + ' <' + email + '>');
  });

  const totalBunks = bunkLines.length + privateLines.length * BUNKS_PER_PRIVATE_ROOM;
  const out = [];
  out.push('SHARED-ROOM BUNKS (' + bunkLines.length + ')');
  bunkLines.forEach((l, i) => out.push((i + 1) + '. ' + l));
  out.push('');
  out.push('PRIVATE ROOMS (' + privateLines.length + ', ' + BUNKS_PER_PRIVATE_ROOM + ' bunks each)');
  privateLines.forEach((l, i) => out.push((i + 1) + '. ' + l));
  out.push('');
  out.push('TOTAL BUNKS NEEDED: ' + totalBunks + ' (' + bunkLines.length + ' shared + ' +
    privateLines.length + ' × ' + BUNKS_PER_PRIVATE_ROOM + ' private)');
  if (missing.length) {
    out.push('');
    out.push('Registered for a room but no room order or comp found (not counted above):');
    missing.sort(sortCI).forEach((m) => out.push('- ' + m));
  }
  Logger.log(out.join('\n'));
}
