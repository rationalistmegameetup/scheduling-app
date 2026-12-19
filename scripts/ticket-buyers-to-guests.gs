/**
 * Adds people who have a Megameetup day ticket but never registered on the
 * form to the Airtable "Guests" table (so they can host and RSVP on the
 * schedule site), under the name on their Shoprocket order.
 *
 * Who counts is decided the same way as the "ECRM attendees" sheet: a buyer
 * who isn't registered is added if one of their party's day tickets is left
 * for them (so someone who only bought tickets for others isn't added).
 * Guests already in Airtable with that email are left alone, so a name fixed
 * by hand there stays fixed. When it adds anyone, it has the schedule site
 * refresh its cache so they show up right away.
 *
 * Needs ticket-discrepancy-report.gs, attendees.gs and
 * registration-form-to-airtable.gs in the same project, and the AIRTABLE_TOKEN
 * script property. Run `installTicketBuyerGuests` once: it adds everyone now
 * and then checks again every 15 minutes.
 */

function installTicketBuyerGuests() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'syncTicketBuyersToGuests')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncTicketBuyersToGuests').timeBased().everyMinutes(15).create();
  syncTicketBuyersToGuests();
}

function syncTicketBuyersToGuests() {
  const ss = reportSpreadsheet_();
  const canonical = loadMatchingEmails_(ss);
  const registrations = loadRegistrations_(canonical);
  const purchases = loadPurchases_(canonical);
  const behalf = loadBehalf_(ss).map((b) => ({ forEmail: canonical(b.forEmail), byEmail: canonical(b.byEmail) }));
  applyComps_(purchases, loadComps_(ss, canonical));
  const canceled = loadCanceled_(ss, canonical);
  applyCancellations_(registrations, purchases, removeCanceledKinds_(registrations, canceled.byEmail));

  const existing = existingGuestEmails_();
  const toAdd = attendeePeople_(registrations, purchases, behalf).people.filter((p) =>
    p.day !== 'None' && p.email && p.name && !registrations.has(p.email) && !existing.has(p.email));
  const seen = new Set();
  const guests = toAdd
    .filter((p) => !seen.has(p.email) && seen.add(p.email))
    .map((p) => ({ Name: p.name, Email: p.email }));
  if (guests.length) {
    upsertBatches(guests, ['Email']);
    refreshScheduleCache_();
  }
  Logger.log('Added ' + guests.length + ' ticket holders to Guests' +
    (guests.length ? ': ' + guests.map((g) => g.Name + ' <' + g.Email + '>').join(', ') : ''));
}

// Has the schedule site reload Airtable now instead of within its cache time.
// The site allows one refresh a minute; if one just happened (perhaps before
// our change), wait it out and ask again.
function refreshScheduleCache_() {
  const url = 'https://schedule.rationalistmegameetup.com/api/refresh-cache';
  let res = UrlFetchApp.fetch(url, { method: 'post', muteHttpExceptions: true });
  if (res.getResponseCode() === 429) {
    const wait = Number((res.getContentText().match(/(\d+) seconds/) || [])[1]) || 60;
    Utilities.sleep(Math.min(wait + 2, 65) * 1000);
    res = UrlFetchApp.fetch(url, { method: 'post', muteHttpExceptions: true });
  }
  if (res.getResponseCode() >= 300) {
    Logger.log('Could not refresh the schedule cache (' + res.getResponseCode() + '): ' + res.getContentText());
  }
}

// Lower-cased emails of everyone already in Guests.
function existingGuestEmails_() {
  const token = PropertiesService.getScriptProperties().getProperty('AIRTABLE_TOKEN');
  if (!token) throw new Error('Set the AIRTABLE_TOKEN script property first.');
  const emails = new Set();
  let offset = '';
  do {
    const url = 'https://api.airtable.com/v0/' + AIRTABLE_BASE_ID + '/' + encodeURIComponent(GUESTS_TABLE) +
      '?fields%5B%5D=Email&pageSize=100' + (offset ? '&offset=' + encodeURIComponent(offset) : '');
    const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
    if (res.getResponseCode() >= 300) {
      throw new Error('Airtable error ' + res.getResponseCode() + ': ' + res.getContentText());
    }
    const body = JSON.parse(res.getContentText());
    body.records.forEach((r) => {
      const email = String(r.fields.Email || '').trim().toLowerCase();
      if (email) emails.add(email);
    });
    offset = body.offset || '';
  } while (offset);
  return emails;
}
