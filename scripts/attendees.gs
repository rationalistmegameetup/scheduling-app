/**
 * Writes a separate "ECRM attendees" spreadsheet (Name, Name in Shoprocket, Megameetup, Solstice)
 * and logs how many people are coming on Saturday, on Sunday, and to Solstice. Run
 * `writeAttendees`. Uses helpers from ticket-discrepancy-report.gs.
 *
 * The first run creates the spreadsheet in your Drive and remembers it in the
 * ATTENDEES_SPREADSHEET_ID script property; later runs overwrite it.
 *
 * An attendee has a Solstice or Megameetup ticket, or registered for either.
 * Megameetup is "full", "saturday", "sunday" or "None"; someone who
 * registered for Megameetup but has no Megameetup ticket is taken as "full".
 * Solstice is "True" or "False": True for a Solstice ticket, or for having
 * registered for Solstice (with or without a ticket). People are matched to tickets the same way as in the report
 * (Behalf, Matching emails, Comped tickets and Canceled registrations tabs
 * applied; one person per ticket). A ticket nobody can be matched to (e.g. a
 * second ticket for someone who didn't register) gets no row, but is counted.
 */
// Names to show differently on the sheet: name as found -> name to show.
const ATTENDEE_NAME_FIXES = {
  'Alexander Maldonado': 'Alex Maldonado',
  'Sofia (we are both attending)': 'Sofia',
};

function writeAttendees() {
  const ss = reportSpreadsheet_();
  const canonical = loadMatchingEmails_(ss);
  const registrations = loadRegistrations_(canonical);
  const purchases = loadPurchases_(canonical);
  const behalf = loadBehalf_(ss).map((b) => ({ forEmail: canonical(b.forEmail), byEmail: canonical(b.byEmail) }));
  applyComps_(purchases, loadComps_(ss, canonical));
  const canceled = loadCanceled_(ss, canonical);
  applyCancellations_(registrations, purchases, removeCanceledKinds_(registrations, canceled.byEmail));

  const { people, totals, unnamed } = attendeePeople_(registrations, purchases, behalf);
  // The name(s) on Shoprocket orders under the person's own email, if any.
  const shoprocketName = (p) => (p.email && purchases.has(p.email) ? Array.from(purchases.get(p.email).names).join(', ') : '');
  const rows = people.map((p) => [p.name, shoprocketName(p), p.day, p.solstice ? 'True' : 'False']);
  rows.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
  const out = attendeesSpreadsheet_();
  const sheet = out.getSheets()[0];
  sheet.setName('Attendees');
  sheet.clearContents();
  sheet.getRange(1, 1, 1, 4).setValues([['Name', 'Name in Shoprocket', 'Megameetup', 'Solstice']]).setFontWeight('bold');
  if (rows.length) sheet.getRange(2, 1, rows.length, 4).setValues(rows);
  sheet.setFrozenRows(1);

  Logger.log('Attendees spreadsheet: ' + out.getUrl());
  const line = (label, k) =>
    label + ': ' + totals[k] + (unnamed[k] ? ' (incl. ' + unnamed[k] + ' without a name, so not on the sheet)' : '');
  Logger.log(line('Saturday Megameetup', 'saturday'));
  Logger.log(line('Sunday Megameetup', 'sunday'));
  Logger.log(line('Solstice', 'solstice'));
}

/**
 * Logs the email addresses of everyone set to attend the Megameetup but not
 * Solstice, by the same rules as the attendees sheet, ready to paste into an
 * email's To or Bcc field. People with no email of their own (plus-ones named
 * on someone else's form) are listed separately by name.
 */
function logMegameetupOnlyEmails() {
  logAttendeeEmails_((p) => p.day !== 'None' && !p.solstice, 'attending Megameetup but not Solstice');
}

/** Logs the email addresses of everyone attending Megameetup (either day). */
function logMegameetupEmails() {
  logAttendeeEmails_((p) => p.day !== 'None', 'attending Megameetup');
}

function logAttendeeEmails_(keep, description) {
  const ss = reportSpreadsheet_();
  const canonical = loadMatchingEmails_(ss);
  const registrations = loadRegistrations_(canonical);
  const purchases = loadPurchases_(canonical);
  const behalf = loadBehalf_(ss).map((b) => ({ forEmail: canonical(b.forEmail), byEmail: canonical(b.byEmail) }));
  applyComps_(purchases, loadComps_(ss, canonical));
  const canceled = loadCanceled_(ss, canonical);
  applyCancellations_(registrations, purchases, removeCanceledKinds_(registrations, canceled.byEmail));

  const people = attendeePeople_(registrations, purchases, behalf).people.filter(keep);
  // Placeholder addresses (…@unknown.invalid) can't receive mail.
  const realEmail = (p) => (p.email && !/@unknown\.invalid$/i.test(p.email) ? p.email : '');
  const emails = Array.from(new Set(people.map(realEmail).filter(Boolean))).sort();
  const noEmail = people.filter((p) => !realEmail(p)).map((p) => p.name);
  Logger.log(people.length + ' people ' + description + '; ' + emails.length + ' email addresses:');
  Logger.log(emails.join(', '));
  if (noEmail.length) Logger.log('No email address: ' + noEmail.join(', '));
}

/**
 * The named attendees, from registrations and purchases that already have the
 * spreadsheet tabs applied: [{ name, email, day, solstice }], where day is
 * 'full', 'saturday', 'sunday' or 'None'. Also returns head counts (totals)
 * that include tickets nobody could be matched to (unnamed).
 */
function attendeePeople_(registrations, purchases, behalf) {
  const out = [];
  const totals = { saturday: 0, sunday: 0, solstice: 0 };
  const unnamed = { saturday: 0, sunday: 0, solstice: 0 };
  const unknown = []; // one per attendee we can't name: { day, solstice, tickets: [{ kind, buyer, order }] }
  const tally = (t, day, solstice) => {
    if (day === 'full' || day === 'saturday') t.saturday++;
    if (day === 'full' || day === 'sunday') t.sunday++;
    if (solstice) t.solstice++;
  };

  parties_(registrations, purchases, behalf).forEach((emails) => {
    const regs = emails.map((e) => registrations.get(e)).filter(Boolean);
    const buys = emails.map((e) => purchases.get(e)).filter(Boolean);

    // Tickets in this party, each with the order it came from (a repeat of an
    // earlier identical order counts once, as in the report).
    const solsticeTickets = [];
    const days = []; // one per Megameetup ticket: { day: 'full' | 'saturday' | 'sunday', buyer, order }
    // Tickets on an order that repeats an earlier one exactly go only to
    // registered people who'd otherwise have none; any left are a duplicate.
    const repeatSolstice = [];
    const repeatDays = [];
    buys.forEach((p) => {
      const seen = new Set();
      p.orders.forEach((o) => {
        const repeat = !!o.signature && seen.has(o.signature);
        seen.add(o.signature);
        for (let i = 0; i < o.counts.S; i++) (repeat ? repeatSolstice : solsticeTickets).push({ buyer: p, order: o.number });
        ['full', 'saturday', 'sunday'].forEach((d) => {
          for (let i = 0; i < ((o.days || {})[d] || 0); i++) (repeat ? repeatDays : days).push({ day: d, buyer: p, order: o.number });
        });
      });
      for (let i = 0; i < ((p.comped || {}).S || 0); i++) solsticeTickets.push({ buyer: p, order: 'comped' });
      for (let i = 0; i < ((p.comped || {}).D || 0); i++) days.push({ day: 'full', buyer: p, order: 'comped' });
    });
    const dayRank = (t) => ['full', 'saturday', 'sunday'].indexOf(t.day);
    days.sort((a, b) => dayRank(a) - dayRank(b));

    // The people we know by name: registrants and the plus-ones they named,
    // then buyers who didn't register (they come last for tickets).
    const people = regs.flatMap((r) => {
      const kinds = kindsInParty_(r, regs);
      const me = { name: r.name, email: r.email, wantS: kinds.has('S'), wantM: kinds.has('D') };
      const guest = plusOne_(r, regs);
      return guest ? [me, { name: guest, email: '', wantS: r.kinds.has('S'), wantM: r.kinds.has('D') }] : [me];
    }).concat(buys.filter((p) => p.names.size && !registrations.has(p.email))
      .map((p) => ({ name: Array.from(p.names)[0], email: p.email, wantS: false, wantM: false })));

    // Hand out tickets: first to people who registered for that event, then to anyone else.
    people.filter((p) => p.wantS).concat(people.filter((p) => !p.wantS)).forEach((p) => {
      if (solsticeTickets.length) { p.solstice = true; solsticeTickets.shift(); }
    });
    people.filter((p) => p.wantM).concat(people.filter((p) => !p.wantM)).forEach((p) => {
      if (days.length) p.day = days.shift().day;
    });
    people.filter((p) => p.wantS && !p.solstice).forEach((p) => {
      if (repeatSolstice.length) { p.solstice = true; repeatSolstice.shift(); }
    });
    people.filter((p) => p.wantM && !p.day).forEach((p) => {
      if (repeatDays.length) p.day = repeatDays.shift().day;
    });

    people.forEach((p) => {
      const day = p.day || (p.wantM ? 'full' : 'None'); // registered without a ticket: assume both days
      if (!p.solstice && !p.wantS && day === 'None') return;
      const solstice = !!(p.solstice || p.wantS); // a ticket, or registered for it
      out.push({ name: ATTENDEE_NAME_FIXES[p.name.trim()] || p.name, email: p.email, day, solstice });
      tally(totals, day, solstice);
    });

    // Tickets left over belong to people we can't name; count them anyway.
    while (days.length || solsticeTickets.length) {
      const dayTicket = days.shift();
      // Pair a leftover Solstice ticket from the same buyer if there is one.
      let si = dayTicket ? solsticeTickets.findIndex((t) => t.buyer === dayTicket.buyer) : 0;
      if (si < 0) si = 0;
      const solsticeTicket = solsticeTickets.length ? solsticeTickets.splice(si, 1)[0] : null;
      const day = dayTicket ? dayTicket.day : 'None';
      const solstice = !!solsticeTicket;
      tally(totals, day, solstice);
      tally(unnamed, day, solstice);
      unknown.push({ day, solstice, tickets: [
        dayTicket && { kind: KIND_LABELS.D, buyer: dayTicket.buyer, order: dayTicket.order },
        solsticeTicket && { kind: KIND_LABELS.S, buyer: solsticeTicket.buyer, order: solsticeTicket.order },
      ].filter(Boolean) });
    }
  });
  return { people: out, totals, unnamed, unknown };
}

/**
 * Compares the printed badges (the BADGES list in Badges.gs) with the current
 * attendees and returns discrepancy-report rows: badges whose days or Solstice
 * mark no longer match, attendees without a badge, and badges for people no
 * longer on the attendee list. Badges are matched by name (case and spacing
 * ignored); with several people of the same name, identical badges pair up
 * first. Unmatched badges that carry a title (organizers, performers) aren't
 * reported, since they needn't be attendees.
 */
function badgeDiscrepancies_(registrations, purchases, behalf) {
  if (typeof BADGES === 'undefined') return [];
  const key = (n) => normalize(String(n || ''));
  const describe = describeAttendance_;

  const badges = BADGES.map(([day, solstice, name, title]) =>
    ({ day: day || 'None', solstice: !!solstice, name, title }));
  const current = attendeePeople_(registrations, purchases, behalf).people;
  const rows = [];
  const unmatchedBadges = [];
  const remaining = current.slice();

  // Pair identical badges first, then same-name ones.
  [true, false].forEach((exact) => {
    badges.forEach((b) => {
      if (b.matched) return;
      const i = remaining.findIndex((p) => key(p.name) === key(b.name) &&
        (!exact || (p.day === b.day && p.solstice === b.solstice)));
      if (i < 0) return;
      const p = remaining.splice(i, 1)[0];
      b.matched = true;
      if (p.day !== b.day || p.solstice !== b.solstice) {
        rows.push([
          'Printed badge doesn\'t match', p.name, '', p.email || '', '', describe(p.day, p.solstice), '',
          'Badge shows ' + describe(b.day, b.solstice) + '; now ' + describe(p.day, p.solstice) + '.',
        ]);
      }
    });
  });
  badges.filter((b) => !b.matched).forEach((b) => {
    if (b.title) return;
    rows.push([
      'Printed badge for someone not attending', b.name, '', '', '', '', '',
      'Badge shows ' + describe(b.day, b.solstice) + ', but nobody by this name is on the attendee list (renamed, canceled, or matched to a different name?).',
    ]);
  });
  remaining.forEach((p) => {
    rows.push([
      'Attending but no printed badge', p.name, '', p.email || '', '', describe(p.day, p.solstice), '',
      'Not on the printed badge list under this name.',
    ]);
  });
  return rows;
}

// In the report's own terms: "Megameetup day events (Saturday only), Solstice".
function describeAttendance_(day, solstice) {
  const parts = [];
  if (day && day !== 'None') {
    parts.push(KIND_LABELS.D + (day === 'full' ? ' (both days)' : ' (' + day.charAt(0).toUpperCase() + day.slice(1) + ' only)'));
  }
  if (solstice) parts.push(KIND_LABELS.S);
  return parts.join(', ') || 'nothing';
}

/**
 * One discrepancy-report row per attendee we can't name: a ticket nobody in
 * the buyer's party is registered or named for. Says which tickets they hold
 * and who bought them.
 */
function unknownAttendeeRows_(registrations, purchases, behalf) {
  const buyerName = (p) => Array.from(p.names)[0] || '';
  return attendeePeople_(registrations, purchases, behalf).unknown.map((u) => {
    const buyers = Array.from(new Set(u.tickets.map((t) => t.buyer)));
    const what = u.tickets.map((t) => t.kind + ' ticket' +
      (t.order === 'comped' ? ' (comped to ' : ' (bought by ') +
      [buyerName(t.buyer), t.buyer.email].filter(Boolean).join(', ') +
      (t.order === 'comped' ? ')' : ' in ' + t.order + ')'));
    return [
      'Attendee not known by name', '',
      buyers.map(buyerName).filter(Boolean).join(', '),
      buyers.map((b) => b.email).filter(Boolean).join(', '),
      '',
      describeAttendance_(u.day, u.solstice),
      Array.from(new Set(u.tickets.map((t) => t.order).filter((o) => o !== 'comped'))).join(', '),
      what.join('; ') + '. Nobody registered on the form or named as a plus-one holds ' +
        (u.tickets.length > 1 ? 'these tickets.' : 'this ticket.'),
    ];
  });
}

function attendeesSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ATTENDEES_SPREADSHEET_ID');
  if (id) {
    try {
      return SpreadsheetApp.openById(id);
    } catch (err) {
      // Deleted or inaccessible: make a new one.
    }
  }
  const ss = SpreadsheetApp.create('ECRM attendees');
  props.setProperty('ATTENDEES_SPREADSHEET_ID', ss.getId());
  return ss;
}
