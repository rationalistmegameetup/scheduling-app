/**
 * Keeps an "ECRM participants" spreadsheet listing everyone taking part in the
 * Megameetup: anyone who registered for Megameetup day events, has a day
 * ticket, or has a room (they're expected to buy a day ticket later). People
 * with only a Solstice ticket aren't included. Columns: Name, Email address, Overnight?, and the answers
 * to the unconference, scheduled-activity and other-notes questions.
 *
 * Run `installParticipants` once: it creates the spreadsheet, fills it, and
 * sets it to refresh after every form submission and every 15 minutes (to pick
 * up new Shoprocket purchases). `writeParticipants` refreshes it by hand.
 *
 * Uses helpers from ticket-discrepancy-report.gs, so people are matched to
 * tickets the same way as in the discrepancy report: the Behalf, Matching
 * emails, Comped tickets, Additional registrations and Canceled registrations
 * tabs all apply, and there's one person per ticket.
 *
 * Who gets a row:
 * - Each registrant for Megameetup, and each day-ticket or room holder.
 * - Someone named on a registrant's form as "registering on behalf of" gets
 *   their own row (no email; the answers column says who registered them).
 * - Tickets that can't be matched to a known person (e.g. a buyer's second
 *   ticket for someone who never registered) get no row.
 *
 * Overnight? is "Yes" when the person has a bunk or private room (bought,
 * bought for them, or comped), else "No".
 */

const PARTICIPANT_QUESTIONS = [
  ['Unconference talk', 'Would you be interested in presenting anything at the unconference?'],
  ['Scheduled activity', 'Would you be interested in running a scheduled activity?'],
  ['Other notes', 'If you have any other notes or requests for the organizers'],
];
const NOT_REGISTERED = "(didn't register)";

/** Run once: creates the spreadsheet, fills it and installs the triggers. */
function installParticipants() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'writeParticipants')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('writeParticipants').forForm(FormApp.getActiveForm()).onFormSubmit().create();
  ScriptApp.newTrigger('writeParticipants').timeBased().everyMinutes(15).create();
  writeParticipants();
}

function writeParticipants() {
  // A form submission and the 15-minute refresh can land together; let one finish.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(60 * 1000)) return;
  try {
    const rows = participantRows_();
    const out = participantsSpreadsheet_();
    const sheet = out.getSheets()[0];
    sheet.setName('Participants');
    sheet.clearContents();
    const header = ['Name', 'Email address', 'Overnight?'].concat(PARTICIPANT_QUESTIONS.map((q) => q[0]));
    sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    if (rows.length) sheet.getRange(2, 1, rows.length, header.length).setValues(rows);
    sheet.setFrozenRows(1);
    Logger.log('%s participants: %s', rows.length, out.getUrl());
  } finally {
    lock.releaseLock();
  }
}

function participantRows_() {
  const ss = reportSpreadsheet_();
  const canonical = loadMatchingEmails_(ss);
  const registrations = loadRegistrations_(canonical);
  const purchases = loadPurchases_(canonical);
  const behalf = loadBehalf_(ss).map((b) => ({ forEmail: canonical(b.forEmail), byEmail: canonical(b.byEmail) }));
  applyComps_(purchases, loadComps_(ss, canonical));
  const canceled = loadCanceled_(ss, canonical);
  applyCancellations_(registrations, purchases, removeCanceledKinds_(registrations, canceled.byEmail));

  const fixName = (n) =>
    (typeof ATTENDEE_NAME_FIXES !== 'undefined' && ATTENDEE_NAME_FIXES[n.trim()]) || n;
  const answersOf = (reg) =>
    PARTICIPANT_QUESTIONS.map(([, start]) => {
      const title = Object.keys(reg.answers || {}).find((t) => normalize(t).startsWith(normalize(start)));
      return title ? String(reg.answers[title]) : '';
    });
  const rows = [];

  parties_(registrations, purchases, behalf).forEach((emails) => {
    const regs = emails.map((e) => registrations.get(e)).filter(Boolean);
    const buys = emails.map((e) => purchases.get(e)).filter(Boolean);
    // Tickets on an order repeating an earlier one exactly (repeatD, repeatO) go
    // only to registered people who'd otherwise have none.
    let dLeft = 0;
    let oLeft = 0;
    let repeatD = 0;
    let repeatO = 0;
    buys.forEach((p) => {
      const c = countsWithoutDuplicates_(p);
      dLeft += c.D;
      oLeft += c.O;
      repeatD += p.counts.D - c.D;
      repeatO += p.counts.O - c.O;
    });

    // Known people: registrants and the plus-ones they named, then buyers who
    // didn't register (they come last for tickets).
    const people = regs.flatMap((r) => {
          const me = {
            name: r.name, email: r.email,
            wantD: kindsInParty_(r, regs).has('D'), wantO: kindsInParty_(r, regs).has('O'),
            answers: answersOf(r),
          };
          if (!plusOne_(r, regs)) return [me];
          const guest = {
            name: r.onBehalf, email: '', wantD: r.kinds.has('D'), wantO: r.kinds.has('O'),
            answers: PARTICIPANT_QUESTIONS.map(() => '(registered by ' + r.name + ')'),
          };
          return [me, guest];
        })
      .concat(buys
          .filter((p) => (p.names.size || p.email) && !registrations.has(p.email))
          .map((p) => ({
            name: Array.from(p.names)[0] || p.email, email: p.email, wantD: false, wantO: false,
            answers: PARTICIPANT_QUESTIONS.map(() => NOT_REGISTERED),
          })));

    // Hand out tickets: first to people who registered for that thing, then to
    // the others (a room goes to someone with a day ticket before anyone else).
    people.filter((p) => p.wantD).concat(people.filter((p) => !p.wantD)).forEach((p) => {
      if (dLeft > 0) { p.hasD = true; dLeft--; }
    });
    const roomOrder = people.filter((p) => p.wantO)
      .concat(people.filter((p) => !p.wantO && p.hasD), people.filter((p) => !p.wantO && !p.hasD));
    roomOrder.forEach((p) => {
      if (oLeft > 0) { p.hasO = true; oLeft--; }
    });
    people.filter((p) => p.wantD && !p.hasD).forEach((p) => {
      if (repeatD > 0) { p.hasD = true; repeatD--; }
    });
    people.filter((p) => p.wantO && !p.hasO).forEach((p) => {
      if (repeatO > 0) { p.hasO = true; repeatO--; }
    });

    people.forEach((p) => {
      // Taking part: registered for day events, or holds a day ticket or a room
      // (room-only people are expected to buy a day ticket later).
      if (!p.hasD && !p.wantD && !p.hasO) return;
      rows.push([fixName(p.name), p.email, p.hasO ? 'Yes' : 'No'].concat(p.answers));
    });

  });

  rows.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
  return rows;
}

function participantsSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('PARTICIPANTS_SPREADSHEET_ID');
  if (id) {
    try {
      return SpreadsheetApp.openById(id);
    } catch (err) {
      // Deleted or inaccessible: make a new one.
    }
  }
  const ss = SpreadsheetApp.create('ECRM participants');
  props.setProperty('PARTICIPANTS_SPREADSHEET_ID', ss.getId());
  return ss;
}
