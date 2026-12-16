/**
 * Writes a separate "ECRM attendees" spreadsheet (Name, Attending) and logs
 * how many people are coming to Solstice only, Megameetup only, and both. Run
 * `writeAttendees`. Uses helpers from ticket-discrepancy-report.gs.
 *
 * The first run creates the spreadsheet in your Drive and remembers it in the
 * ATTENDEES_SPREADSHEET_ID script property; later runs overwrite it.
 *
 * An attendee has a Solstice ticket, has a Megameetup ticket, or registered for
 * Megameetup. People are matched to tickets the same way as in the report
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
  const unnamed = { Solstice: 0, Megameetup: 0, Both: 0 };

  parties_(registrations, purchases, behalf).forEach((emails) => {
    const regs = emails.map((e) => registrations.get(e)).filter(Boolean);
    const buys = emails.map((e) => purchases.get(e)).filter(Boolean);
    const counts = { S: 0, D: 0 };
    buys.forEach((p) => {
      const c = countsWithoutDuplicates_(p);
      counts.S += c.S;
      counts.D += c.D;
    });

    // The people we know by name: registrants and the plus-ones they named, or
    // if nobody in the party registered, the buyers.
    const people = regs.length
      ? regs.flatMap((r) => {
          const me = { name: r.name, wantS: r.kinds.has('S'), wantM: r.kinds.has('D') };
          return r.onBehalf ? [me, { name: r.onBehalf, wantS: me.wantS, wantM: me.wantM }] : [me];
        })
      : buys.filter((p) => p.names.size).map((p) => ({ name: Array.from(p.names)[0], wantS: false, wantM: false }));

    // Hand out tickets: first to people who registered for that event, then to anyone else.
    let sLeft = counts.S;
    let dLeft = counts.D;
    people.filter((p) => p.wantS).concat(people.filter((p) => !p.wantS)).forEach((p) => {
      if (sLeft > 0) { p.S = true; sLeft--; }
    });
    people.filter((p) => p.wantM).concat(people.filter((p) => !p.wantM)).forEach((p) => {
      if (dLeft > 0) { p.M = true; dLeft--; }
    });

    people.forEach((p) => {
      const m = p.M || p.wantM; // registering for Megameetup counts even without a ticket
      if (!p.S && !m) return;
      rows.push([ATTENDEE_NAME_FIXES[p.name.trim()] || p.name, p.S && m ? 'Both' : p.S ? 'Solstice' : 'Megameetup']);
    });

    // Tickets left over belong to people we can't name.
    const both = Math.min(sLeft, dLeft);
    unnamed.Both += both;
    unnamed.Solstice += sLeft - both;
    unnamed.Megameetup += dLeft - both;
  });

  rows.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
  const out = attendeesSpreadsheet_();
  const sheet = out.getSheets()[0];
  sheet.setName('Attendees');
  sheet.clearContents();
  sheet.getRange(1, 1, 1, 2).setValues([['Name', 'Attending']]).setFontWeight('bold');
  if (rows.length) sheet.getRange(2, 1, rows.length, 2).setValues(rows);
  sheet.setFrozenRows(1);

  const total = { Solstice: unnamed.Solstice, Megameetup: unnamed.Megameetup, Both: unnamed.Both };
  rows.forEach((r) => total[r[1]]++);
  Logger.log('Attendees spreadsheet: ' + out.getUrl());
  ['Solstice', 'Megameetup', 'Both'].forEach((k) => {
    Logger.log(k + ': ' + total[k] + (unnamed[k] ? ' (' + unnamed[k] + ' without a name, so not on the sheet)' : ''));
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
