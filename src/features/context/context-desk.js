import { requestJson } from "../../api.js";
import { contextTextToHtml, looksLikeContextHtml, sanitizeContextHtml } from "../../../shared/context-html.js";

// What the Context page keeps in this tab's memory for one account, and nowhere else:
//   base        the stored document the text in the editor came from. Its version goes with every save.
//   draft       text that is not saved yet, kept while the member is on another page of the app
//   conflict    the stored document of a refused save. Nothing is saved until the member has chosen.
//   running     the save on its way. The next one waits for it, because it needs the new version.
//   unanswered  the last ten texts that were sent and got no answer. They may have arrived.
//   foreign     the browser is signed in to another account now, so nothing is sent any more
const emptyDesk = (accountId) => ({ accountId, base: null, draft: null, conflict: null, running: null, unanswered: [], foreign: null });

let desk = emptyDesk("");

// Another account, or none, starts with an empty desk.
export function openDesk(accountId = "") {
  if (desk.accountId !== accountId) desk = emptyDesk(accountId);
  return desk;
}

const conflictOf = (result) => (result?.status === 409 && result.body?.error === "context_revision_conflict" ? result.body.document : null);
const cleanTitle = (title) => String(title || "Task Node Context").trim().replace(/\s+/g, " ").slice(0, 120);
const cleanBody = (body = "") => (looksLikeContextHtml(body) ? sanitizeContextHtml(body) : contextTextToHtml(body));

export function isSameText(document, text) {
  return cleanTitle(document.title) === cleanTitle(text.title) && cleanBody(document.body) === cleanBody(text.body);
}

// A refusal that shows a text this page wrote itself is no conflict: take its version and go on.
function takeOwn(desk, stored, texts) {
  if (!texts.some((text) => isSameText(stored, text))) return false;
  Object.assign(desk, { base: stored, conflict: null, unanswered: [] });
  return true;
}

async function sendText(desk, { send, title, body, revision }) {
  let result = null;
  try {
    result = await send({ title, body, revision });
  } finally {
    const known = desk.unanswered.some((text) => text.title === title && text.body === body);
    if (!known && (!result?.status || result.status >= 500)) desk.unanswered = [...desk.unanswered.slice(-9), { title, body }];
  }
  const stored = conflictOf(result);
  if (result.ok && result.body?.document) Object.assign(desk, { base: result.body.document, conflict: null, unanswered: [] });
  else if (result.body?.error === "context_account_changed") desk.foreign = result;
  else if (stored) {
    if (takeOwn(desk, stored, desk.unanswered)) return sendText(desk, { send, title, body, revision: stored.revision });
    desk.conflict = stored;
  }
  return result;
}

async function afterRunning(desk, work) {
  while (desk.running) await desk.running;
  const run = work();
  desk.running = run.then(() => null, () => null);
  try {
    return await run;
  } finally {
    desk.running = null;
  }
}

const waiting = (message) => ({ ok: false, status: 409, body: { message } });

// Saves a text with the version it came from. `keepMine` saves over the document shown in the open conflict, and is
// refused again if yet another save came in between.
export function saveFromDesk(desk, { send, title, body, keepMine = false }) {
  return afterRunning(desk, async () => {
    if (desk.foreign) return desk.foreign;
    if (desk.conflict && !keepMine) return waiting("Not saved. Choose which text to keep.");
    return sendText(desk, { send, title, body, revision: Number((desk.conflict || desk.base)?.revision || 0) });
  });
}

// The page is closing. What is not saved yet stays on the desk and is saved from here. If that fails or is refused,
// the page shows it again on return.
export async function leaveDesk(desk, { send, title, html }) {
  const draft = { title, html };
  desk.draft = draft;
  try {
    const result = await saveFromDesk(desk, { send, title, body: sanitizeContextHtml(html) });
    if (result.ok && desk.draft === draft) desk.draft = null;
  } catch {
    // The text stays on the desk.
  }
}

// Before publishing: is the text on this page still the stored one? Asks the database and stores nothing.
export function checkFromDesk(desk, { title, body, read = (revision) => readStoredContext(desk, revision) }) {
  return afterRunning(desk, async () => {
    if (desk.foreign) return desk.foreign;
    if (desk.conflict) return waiting("Choose which text to keep, then publish.");
    const result = await read(Number(desk.base?.revision || 0));
    const stored = conflictOf(result);
    if (stored && takeOwn(desk, stored, [{ title, body }, ...desk.unanswered])) return { ok: true, status: 200, body: { document: stored } };
    if (stored) desk.conflict = stored;
    return result.status ? result : waiting("The stored text could not be checked. Nothing was published.");
  });
}

// Goes with every request, because another tab can have switched this browser to another account.
export const accountHeader = (desk) => ({ "x-tasknode-account": desk.accountId });

// The document as the database holds it now. With a version, an older one gets the refusal a save would get.
export async function readStoredContext(desk, revision) {
  try {
    return await requestJson(`/api/context/document${revision === undefined ? "" : `?revision=${revision}`}`, {
      headers: accountHeader(desk),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, status: 0, body: null };
  }
}
