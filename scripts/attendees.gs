/**
 * Writes a separate "ECRM attendees" spreadsheet (Name, Megameetup, Solstice)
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

  const rows = [];
  const totals = { saturday: 0, sunday: 0, solstice: 0 };
  const unnamed = { saturday: 0, sunday: 0, solstice: 0 };
  const tally = (t, day, solstice) => {
    if (day === 'full' || day === 'saturday') t.saturday++;
    if (day === 'full' || day === 'sunday') t.sunday++;
    if (solstice) t.solstice++;
  };

  parties_(registrations, purchases, behalf).forEach((emails) => {
    const regs = emails.map((e) => registrations.get(e)).filter(Boolean);
    const buys = emails.map((e) => purchases.get(e)).filter(Boolean);

    // Tickets in this party: Solstice count, and Megameetup tickets by day
    // (a repeat of an earlier identical order counts once, as in the report).
    let solsticeLeft = 0;
    const days = []; // 'full' | 'saturday' | 'sunday', one per Megameetup ticket
    buys.forEach((p) => {
      solsticeLeft += countsWithoutDuplicates_(p).S;
      const seen = new Set();
      p.orders.forEach((o) => {
        if (o.signature && seen.has(o.signature)) return;
        seen.add(o.signature);
        ['full', 'saturday', 'sunday'].forEach((d) => {
          for (let i = 0; i < ((o.days || {})[d] || 0); i++) days.push(d);
        });
      });
      for (let i = 0; i < ((p.comped || {}).D || 0); i++) days.push('full');
    });
    days.sort((a, b) => ['full', 'saturday', 'sunday'].indexOf(a) - ['full', 'saturday', 'sunday'].indexOf(b));

    // The people we know by name: registrants and the plus-ones they named, or
    // if nobody in the party registered, the buyers.
    const people = regs.length
      ? regs.flatMap((r) => {
          const me = { name: r.name, wantS: r.kinds.has('S'), wantM: r.kinds.has('D') };
          return r.onBehalf ? [me, { name: r.onBehalf, wantS: me.wantS, wantM: me.wantM }] : [me];
        })
      : buys.filter((p) => p.names.size).map((p) => ({ name: Array.from(p.names)[0], wantS: false, wantM: false }));

    // Hand out tickets: first to people who registered for that event, then to anyone else.
    people.filter((p) => p.wantS).concat(people.filter((p) => !p.wantS)).forEach((p) => {
      if (solsticeLeft > 0) { p.solstice = true; solsticeLeft--; }
    });
    people.filter((p) => p.wantM).concat(people.filter((p) => !p.wantM)).forEach((p) => {
      if (days.length) p.day = days.shift();
    });

    people.forEach((p) => {
      const day = p.day || (p.wantM ? 'full' : 'None'); // registered without a ticket: assume both days
      if (!p.solstice && !p.wantS && day === 'None') return;
      const solstice = !!(p.solstice || p.wantS); // a ticket, or registered for it
      rows.push([ATTENDEE_NAME_FIXES[p.name.trim()] || p.name, day, solstice ? 'True' : 'False']);
      tally(totals, day, solstice);
    });

    // Tickets left over belong to people we can't name; count them anyway.
    while (days.length || solsticeLeft > 0) {
      const day = days.shift() || 'None';
      const solstice = solsticeLeft > 0;
      if (solstice) solsticeLeft--;
      tally(totals, day, solstice);
      tally(unnamed, day, solstice);
    }
  });

  rows.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
  const out = attendeesSpreadsheet_();
  const sheet = out.getSheets()[0];
  sheet.setName('Attendees');
  sheet.clearContents();
  sheet.getRange(1, 1, 1, 3).setValues([['Name', 'Megameetup', 'Solstice']]).setFontWeight('bold');
  if (rows.length) sheet.getRange(2, 1, rows.length, 3).setValues(rows);
  sheet.setFrozenRows(1);

  Logger.log('Attendees spreadsheet: ' + out.getUrl());
  const line = (label, k) =>
    label + ': ' + totals[k] + (unnamed[k] ? ' (incl. ' + unnamed[k] + ' without a name, so not on the sheet)' : '');
  Logger.log(line('Saturday Megameetup', 'saturday'));
  Logger.log(line('Sunday Megameetup', 'sunday'));
  Logger.log(line('Solstice', 'solstice'));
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
