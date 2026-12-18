/**
 * Keeps an "ECRM participants" spreadsheet listing everyone taking part in the
 * Megameetup: anyone who registered for Megameetup day events or has a ticket
 * that includes them. Columns: Name, Email address, Overnight?, and the answers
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
 * - Each registrant for Megameetup, and each Megameetup ticket-holder.
 * - Someone named on a registrant's form as "registering on behalf of" gets
 *   their own row (no email; the answers column says who registered them).
 * - A ticket that can't be matched to anyone (e.g. a buyer's second ticket for
 *   someone who never registered) gets an "Unknown" row with the buyer's name
 *   and email, so every expected person is on the list.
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
    let dLeft = 0;
    let oLeft = 0;
    buys.forEach((p) => {
      const c = countsWithoutDuplicates_(p);
      dLeft += c.D;
      oLeft += c.O;
    });

    // Known people: registrants and the plus-ones they named, or, if nobody in
    // this group registered, the buyers.
    const people = regs.length
      ? regs.flatMap((r) => {
          const me = {
            name: r.name, email: r.email, wantD: r.kinds.has('D'), wantO: r.kinds.has('O'),
            answers: answersOf(r),
          };
          if (!r.onBehalf) return [me];
          const guest = {
            name: r.onBehalf, email: '', wantD: me.wantD, wantO: me.wantO,
            answers: PARTICIPANT_QUESTIONS.map(() => '(registered by ' + r.name + ')'),
          };
          return [me, guest];
        })
      : buys
          .filter((p) => p.names.size || p.email)
          .map((p) => ({
            name: Array.from(p.names)[0] || p.email, email: p.email, wantD: false, wantO: false,
            answers: PARTICIPANT_QUESTIONS.map(() => NOT_REGISTERED),
          }));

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

    people.forEach((p) => {
      if (!p.hasD && !p.wantD) return; // not taking part in the Megameetup
      rows.push([fixName(p.name), p.email, p.hasO ? 'Yes' : 'No'].concat(p.answers));
    });

    // Day tickets nobody could be matched to: one "Unknown" row each.
    const buyer = buys.find((p) => p.names.size) || buys[0];
    const buyerName = buyer ? Array.from(buyer.names)[0] || buyer.email : '';
    for (let i = 0; i < dLeft; i++) {
      const overnight = oLeft > 0;
      if (overnight) oLeft--;
      rows.push([
        'Unknown (ticket bought by ' + buyerName + ')', buyer ? buyer.email : '', overnight ? 'Yes' : 'No',
      ].concat(PARTICIPANT_QUESTIONS.map(() => NOT_REGISTERED)));
    }
  });

  rows.sort((a, b) =>
    Number(a[0].startsWith('Unknown')) - Number(b[0].startsWith('Unknown')) ||
    a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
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
