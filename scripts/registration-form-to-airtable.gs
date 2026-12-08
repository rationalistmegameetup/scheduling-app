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
 * Only people registering for megameetup day events or an overnight room are
 * added (see MEGAMEETUP_OPTIONS), along with anyone named in the "on behalf of
 * someone else" question. Guests are matched by email, or by name for people
 * named in that question, so re-running `backfill` or
 * editing a response updates the existing record instead of creating a
 * duplicate. Removing a form response does not remove the guest from Airtable.
 */

const AIRTABLE_BASE_ID = 'appnUhmGRDs5DBARP';
const GUESTS_TABLE = 'Guests';

// Question titles on the "ECRM Registration 2026" form. Respondent emails are
// collected by the form itself (Settings > Responses > Collect email addresses).
// The form's name question has its explanation as a second line of the title.
const NAME_QUESTION = 'Name\nThe one you want on your name tag and to be addressed by.';
const ON_BEHALF_QUESTION = "If you're registering on behalf of someone else, what's their name?";
const REGISTERING_FOR_QUESTION = 'Which of the following are you registering for?';
// Only people registering for one of these get added (Solstice-only attendees
// can't host or RSVP to megameetup sessions). Set to [] to add everyone.
const MEGAMEETUP_OPTIONS = ['NYC Megameetup Day Events', 'NYC Megameetup Overnight Room'];

// Answers to the on-behalf question that mean "nobody else".
const NOT_ON_BEHALF = /^(n\/?a|no|none|nope|-+|\.|me|myself|self|just me)$/i;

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
  upsertGuests(guestsFromResponse(e.response));
}

/** Troubleshooting: logs each question's exact title and the first response's answers. */
function listQuestions() {
  const form = FormApp.getActiveForm();
  form.getItems().forEach((item) => {
    Logger.log('%s %s -> "%s"', item.getType(), JSON.stringify(item.getTitle()), normalize(item.getTitle()));
  });
  const first = form.getResponses()[0];
  if (first) {
    first.getItemResponses().forEach((r) => {
      Logger.log('answered %s', JSON.stringify(r.getItem().getTitle()));
    });
  }
}

/** Copies every existing response into Guests. Safe to re-run. */
function backfill() {
  const byKey = new Map();
  FormApp.getActiveForm().getResponses().forEach((response) => {
    guestsFromResponse(response).forEach((guest) => {
      // Later responses from the same person win.
      byKey.set(guest.Email || 'name:' + normalize(guest.Name), guest);
    });
  });
  const guests = Array.from(byKey.values());
  upsertGuests(guests);
  Logger.log('Synced %s guests to Airtable.', guests.length);
}

// Compares question titles and choices ignoring case, punctuation, extra or
// invisible whitespace and zero-width characters, so small differences in how
// a title was typed don't break the matching.
function normalize(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Returns the guests a response registers: the respondent and any plus-one. */
function guestsFromResponse(response) {
  const answers = {};
  response.getItemResponses().forEach((r) => {
    answers[normalize(r.getItem().getTitle())] = r.getResponse();
  });
  const answer = (title) => answers[normalize(title)];

  if (MEGAMEETUP_OPTIONS.length) {
    const chosen = [].concat(answer(REGISTERING_FOR_QUESTION) || []).map(normalize);
    if (!chosen.some((c) => MEGAMEETUP_OPTIONS.map(normalize).includes(c))) return [];
  }

  const guests = [];
  const name = String(answer(NAME_QUESTION) || '').trim();
  const email = String(response.getRespondentEmail() || '').trim().toLowerCase();
  if (name) {
    const guest = { Name: name };
    if (email) guest.Email = email;
    guests.push(guest);
  } else {
    // The schedule only lists guests that have a name.
    Logger.log('Skipped a response with no name (%s).', email || 'no email');
  }

  // People use this question both for registering someone else and for
  // plus-ones, so whoever filled in the form is added too (above). The other
  // person gets no email: it belongs to the registrant, and storing it would
  // merge the two records.
  const onBehalf = String(answer(ON_BEHALF_QUESTION) || '').trim();
  if (onBehalf && !NOT_ON_BEHALF.test(onBehalf) && normalize(onBehalf) !== normalize(name)) {
    guests.push({ Name: onBehalf });
  }
  return guests;
}

function upsertGuests(guests) {
  const withEmail = guests.filter((g) => g.Email);
  const withoutEmail = guests.filter((g) => !g.Email);
  upsertBatches(withEmail, ['Email']);
  // Name-only guests (plus-ones) go one at a time: a name shared by several
  // existing guests makes Airtable reject the upsert, and that shouldn't stop
  // everyone else from syncing.
  withoutEmail.forEach((guest) => {
    try {
      upsertBatches([guest], ['Name']);
    } catch (err) {
      Logger.log('Could not add "%s": %s', guest.Name, err.message);
    }
  });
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
