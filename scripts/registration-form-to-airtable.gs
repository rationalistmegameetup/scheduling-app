/**
 * Keeps the Airtable "Guests" table (used by schedule.rationalistmegameetup.com)
 * in sync with responses to the ECRM registration Google Form.
 *
 * Setup (needs edit access to the form):
 *  1. Open the form in edit mode -> ⋮ menu -> Apps Script. Replace the editor's
 *     contents with this file and save.
 *  2. Project Settings (gear icon) -> Script properties -> Add property:
 *       AIRTABLE_TOKEN = an Airtable personal access token with the
 *       data.records:read and data.records:write scopes on base appnUhmGRDs5DBARP.
 *  3. In the editor, choose the `install` function and click Run. Approve the
 *     permissions prompt. This copies every existing response into Guests and
 *     sets up a trigger so each new (or edited) response is copied automatically.
 *
 * Guests are matched by email (or by name when a response has no email), so
 * re-running `backfill` or editing a response updates the existing record
 * instead of creating a duplicate. Removing a form response does not remove
 * the guest from Airtable.
 */

const AIRTABLE_BASE_ID = 'appnUhmGRDs5DBARP';
const GUESTS_TABLE = 'Guests';

// Exact question titles on the form. Leave blank to detect them automatically:
// the name question is the one titled like "Name", "Full name" or "Your name…"
// (else the first other question mentioning "name", ignoring ones about
// plus-ones, emergency contacts, etc.); the email question is the first
// mentioning "email". If the form collects respondent emails automatically,
// that address is used when there is no email question.
const NAME_QUESTION = '';
const EMAIL_QUESTION = '';

/** Run once: backfill existing responses and install the submit trigger. */
function install() {
  const form = FormApp.getActiveForm();
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'onRegistrationSubmit')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onRegistrationSubmit').forForm(form).onFormSubmit().create();
  backfill();
}

/** Trigger handler for each new or edited form response. */
function onRegistrationSubmit(e) {
  const guest = guestFromResponse(e.response);
  if (guest) upsertGuests([guest]);
}

/** Copies every existing response into Guests. Safe to re-run. */
function backfill() {
  const byKey = new Map();
  FormApp.getActiveForm().getResponses().forEach((response) => {
    const guest = guestFromResponse(response);
    if (!guest) return;
    // Later responses from the same person win.
    byKey.set((guest.Email || guest.Name).toLowerCase(), guest);
  });
  const guests = Array.from(byKey.values());
  upsertGuests(guests);
  Logger.log('Synced %s guests to Airtable.', guests.length);
}

function guestFromResponse(response) {
  let name = '';
  let email = response.getRespondentEmail ? response.getRespondentEmail() : '';
  const items = response.getItemResponses();
  const titles = items.map((r) => r.getItem().getTitle().trim());

  const nameIdx = NAME_QUESTION
    ? titles.indexOf(NAME_QUESTION)
    : firstIndex(
        titles,
        [
          /^(full |your |your full |first and last )?name\s*(\(.*\))?\s*[:?*]?$/i, // "Name", "Full name (for badge)"
          /^(full |your |your full |first and last )name\b/i, // "Your name, as it should appear…"
          /name/i,
        ],
        /e-?mail|plus|guest|emergency|contact|user ?name|child|kid|partner/i
      );
  const emailIdx = EMAIL_QUESTION
    ? titles.indexOf(EMAIL_QUESTION)
    : firstIndex(titles, [/e-?mail/i]);

  if (nameIdx >= 0) name = String(items[nameIdx].getResponse() || '').trim();
  if (emailIdx >= 0) email = String(items[emailIdx].getResponse() || '').trim() || email;
  email = (email || '').trim().toLowerCase();

  if (!name) return null; // The schedule only lists guests that have a name.
  const guest = { Name: name };
  if (email) guest.Email = email;
  return guest;
}

function firstIndex(titles, patterns, exclude) {
  for (const pattern of patterns) {
    const i = titles.findIndex((t) => pattern.test(t) && !(exclude && exclude.test(t)));
    if (i >= 0) return i;
  }
  return -1;
}

function upsertGuests(guests) {
  const withEmail = guests.filter((g) => g.Email);
  const withoutEmail = guests.filter((g) => !g.Email);
  upsertBatches(withEmail, ['Email']);
  upsertBatches(withoutEmail, ['Name']);
}

function upsertBatches(guests, mergeOn) {
  const token = PropertiesService.getScriptProperties().getProperty('AIRTABLE_TOKEN');
  if (!token) throw new Error('Set the AIRTABLE_TOKEN script property first.');
  const url =
    'https://api.airtable.com/v0/' + AIRTABLE_BASE_ID + '/' + encodeURIComponent(GUESTS_TABLE);
  for (let i = 0; i < guests.length; i += 10) {
    const body = {
      performUpsert: { fieldsToMergeOn: mergeOn },
      records: guests.slice(i, i + 10).map((fields) => ({ fields })),
      typecast: true,
    };
    const res = UrlFetchApp.fetch(url, {
      method: 'patch',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify(body),
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() >= 300) {
      throw new Error('Airtable error ' + res.getResponseCode() + ': ' + res.getContentText());
    }
    Utilities.sleep(250); // Stay under Airtable's 5 requests/second limit.
  }
}
