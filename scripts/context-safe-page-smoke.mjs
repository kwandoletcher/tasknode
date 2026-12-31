// The parts of the safe Context page that need neither a browser nor a database: what the page remembers about its
// saves, the file store's version check, and where a Refine edit lands in stored HTML.
import assert from "node:assert/strict";
import { applyContextEditProposalToDocument } from "../server/context-edit-proposals.js";
import { contextBodyText, contextDocumentPacket } from "../server/context-line-map.js";
import { getContextDocument, saveContextDocument } from "../server/runtime-store.js";
import { normalizeContextBodyForStorage } from "../shared/context-html.js";
import { checkFromDesk, isSameText, leaveDesk, openDesk, saveFromDesk } from "../src/features/context/context-desk.js";

// A stand-in for the save route, with the server's rule.
function route(accountId, body = "<p>Base</p>") {
  const state = { stored: { id: "ctx", accountId, title: "Mine", body, revision: 1 }, versions: [], lose: 0, wait: 0 };
  const answer = (sent) => {
    const { stored } = state;
    if (stored.title === sent.title && stored.body === sent.body) return { ok: true, status: 200, body: { document: stored } };
    if (sent.revision !== stored.revision) return { ok: false, status: 409, body: { error: "context_revision_conflict", document: stored } };
    state.stored = { ...stored, title: sent.title, body: sent.body, revision: stored.revision + 1 };
    return { ok: true, status: 200, body: { document: state.stored } };
  };
  state.other = (text) => { state.stored = { ...state.stored, body: text, revision: state.stored.revision + 1 }; };
  state.send = async (sent) => {
    state.versions.push(sent.revision);
    const result = answer(sent);
    if (state.wait) await new Promise((resolve) => setTimeout(resolve, state.wait));
    if (!state.lose) return result;
    state.lose -= 1;
    return { ok: false, status: 0, body: { message: "Context save timed out. Try again." } };
  };
  return state;
}
let members = 0;
const start = (body) => {
  const accountId = `acct_desk_${members += 1}`;
  const server = route(accountId, body);
  const desk = openDesk(accountId);
  desk.base = server.stored;
  const save = (text, more = {}) => saveFromDesk(desk, { send: server.send, title: "Mine", body: text, ...more });
  return { accountId, desk, save, server };
};

{
  const { desk, save, server } = start();
  await save("<p>One</p>");
  await save("<p>Two</p>");
  assert.deepEqual([server.versions, server.stored.body, desk.base.revision], [[1, 2], "<p>Two</p>", 3], "each save names the version its text came from");
}
{
  const { desk, save, server } = start();
  server.wait = 20;
  await Promise.all([save("<p>One</p>"), save("<p>One and two</p>"), save("<p>One, two and three</p>")]);
  assert.deepEqual([server.versions, server.stored.body, desk.conflict], [[1, 2, 3], "<p>One, two and three</p>", null], "saves wait for each other");
}
{
  const { desk, save, server } = start();
  server.other("<p>Newer</p>");
  const refused = await save("<p>Mine</p>");
  await save("<p>Mine, more</p>");
  assert.deepEqual([refused.status, server.versions.length, desk.conflict.body, desk.base.revision, server.stored.body], [409, 1, "<p>Newer</p>", 1, "<p>Newer</p>"], "a refusal stops the saves and does not move the version");
  assert.equal((await checkFromDesk(desk, { title: "Mine", body: "<p>Mine</p>", read: () => assert.fail("no question while the choice is open") })).ok, false, "publishing waits for the choice");
  server.other("<p>Newest</p>");
  assert.deepEqual([(await save("<p>Mine</p>", { keepMine: true })).status, desk.conflict.body], [409, "<p>Newest</p>"], "a third save in between is refused again");
  assert.deepEqual([(await save("<p>Mine</p>", { keepMine: true })).status, desk.conflict, server.stored.body], [200, null, "<p>Mine</p>"]);
}
{
  const { desk, save, server } = start();
  server.lose = 1;
  await save("<p>Slow</p>");
  const same = await save("<p>Slow</p>");
  assert.deepEqual([same.status, desk.conflict, desk.base.revision], [200, null, 2], "a lost answer, then the same text: saved");
  server.lose = 2;
  await save("<p>Slower</p>");
  await save("<p>Slower still</p>");
  const more = await save("<p>Slower still, and more</p>");
  assert.deepEqual([more.status, desk.conflict, server.stored.body], [200, null, "<p>Slower still, and more</p>"], "a lost answer, then more text: still no conflict with its own text");
  server.lose = 40;
  for (let attempt = 0; attempt < 40; attempt += 1) await save(`<p>Offline ${Math.floor(attempt / 2)}</p>`);
  assert.equal(desk.unanswered.length, 10, "a long time without an answer does not fill the memory");
  await save("<p>Offline 19, and online again</p>");
  server.lose = 1;
  await save("<p>Lost</p>");
  server.other("<p>Someone else</p>");
  assert.deepEqual([(await save("<p>Lost and more</p>")).status, server.stored.body], [409, "<p>Someone else</p>"], "a lost answer does not hide a text from elsewhere");
}
{
  const { desk, server } = start();
  await leaveDesk(desk, { send: server.send, title: "Mine", html: "<p>Quick</p>" });
  assert.deepEqual([server.versions, server.stored.body, desk.draft], [[1], "<p>Quick</p>", null], "leaving right after typing: saved, with its version");
}
{
  const { accountId, desk, save, server } = start();
  server.wait = 20;
  const running = save("<p>First</p>");
  const leaving = leaveDesk(desk, { send: server.send, title: "Mine", html: "<p>First and second</p>" });
  assert.equal(desk.draft.html, "<p>First and second</p>");
  await Promise.all([running, leaving]);
  assert.deepEqual([server.stored.body, desk.draft, desk.base.revision], ["<p>First and second</p>", null, 3], "leaving during a save: the rest is saved after it");
  server.other("<p>Newer</p>");
  await leaveDesk(desk, { send: server.send, title: "Mine", html: "<p>Unsaved</p>" });
  assert.deepEqual([server.stored.body, desk.draft.html, desk.conflict.body], ["<p>Newer</p>", "<p>Unsaved</p>", "<p>Newer</p>"], "leaving with a refused save: the text is kept with the choice");
  assert.equal(openDesk(accountId).draft.html, "<p>Unsaved</p>");
  const next = openDesk("acct_somebody_else");
  assert.deepEqual([next.draft, next.base, next.conflict], [null, null, null], "another account finds nothing");
  assert.equal(openDesk(accountId).draft, null, "and the text is gone for the first one too");
}
{
  const { desk, save } = start();
  let sent = 0;
  const send = async () => { sent += 1; return { ok: false, status: 409, body: { error: "context_account_changed", message: "another account" } }; };
  await saveFromDesk(desk, { send, title: "Mine", body: "<p>x</p>" });
  await saveFromDesk(desk, { send, title: "Mine", body: "<p>xy</p>" });
  assert.deepEqual([sent, (await save("<p>xyz</p>")).status], [1, 409], "after another account signed in nothing more is sent");
}
{
  const { save, server } = start();
  server.lose = 1;
  await save("<p>Slow</p>");
  server.stored = { ...server.stored, title: "Renamed elsewhere", revision: server.stored.revision + 1 };
  assert.deepEqual([(await save("<p>Slow, and more</p>")).status, server.stored.title], [409, "Renamed elsewhere"], "a title from elsewhere is a text from elsewhere");
}
{
  const { desk } = start();
  await leaveDesk(desk, { send: async () => { throw new Error("no connection"); }, title: "Mine", html: "<p>Offline words</p>" });
  assert.deepEqual([desk.draft?.html, desk.conflict], ["<p>Offline words</p>", null], "leaving without a connection: the text is kept");
  const failed = await checkFromDesk(desk, { title: "Mine", body: "<p>Base</p>", read: async () => ({ ok: false, status: 0, body: null }) });
  assert.deepEqual([failed.ok, failed.body.message], [false, "The stored text could not be checked. Nothing was published."], "publishing stops when the check gets no answer");
}
assert.equal(isSameText({ title: "A  b", body: "# One\n- two" }, { title: " A b ", body: "<h1>One</h1><ul><li>two</li></ul>" }), true, "a Markdown document and the page's form of it are one text");

// The file store
{
  const accountId = "acct_safe_page_file_store";
  const save = (body, expectedRevision, title = "Mine") => saveContextDocument({ accountId, title, body, expectedRevision });
  const first = save("Base", 0).document.revision;
  save("Newer", first);
  const old = save("Older", first);
  assert.deepEqual([old.ok, old.status, old.error, old.document.body, getContextDocument({ accountId }).body], [false, 409, "context_revision_conflict", "Newer", "Newer"]);
  assert.equal(save("Newer", first).ok, true, "the stored text is no conflict");
  const { revision } = getContextDocument({ accountId });
  assert.deepEqual([saveContextDocument({ accountId, title: "Mine", body: "No version" }).document.revision, getContextDocument({ accountId }).body], [revision + 1, "No version"], "without a version as before");
}

// Refine in stored HTML
const edit = (body, proposal) => {
  const document = { title: "Mine", revision: 1, body };
  assert.equal(normalizeContextBodyForStorage(body), body, "the example is in its stored form");
  try {
    return applyContextEditProposalToDocument({ document, proposal: { baseContextRevision: 1, baseBodySha256: contextDocumentPacket(document).bodySha256, ...proposal } }).body;
  } catch (error) {
    return `refused: ${error.message}`;
  }
};
const replace = (targetBefore, targetAfter, lineStart = null, lineEnd = lineStart) => ({ operation: "replace_block", targetBefore, targetAfter, lineStart, lineEnd });
const list = "<h2>Rules</h2><ul><li>Evenings</li><li>No <strong>custody</strong></li></ul><p>End &amp; out</p>";
for (const [name, body, proposal, wanted] of [
  ["a list item keeps its form", list, replace("- Evenings", "- Weekends"), list.replace("Evenings", "Weekends")],
  ["also without the dash", list, replace("Evenings", "Weekends"), list.replace("Evenings", "Weekends")],
  ["bold words around a change stay", list, replace("- No custody", "- No custody at all"), list.replace("</strong>", "</strong> at all")],
  ["a heading keeps its level", list, replace("Rules", "# House rules"), list.replace("Rules", "House rules")],
  ["one item becomes three", list, replace("- Evenings", "- Mornings\n- Evenings\n- Nights"), list.replace("<li>Evenings</li>", "<li>Mornings</li><li>Evenings</li><li>Nights</li>")],
  ["a paragraph after a list stays outside it", list, replace("- No custody", "- No custody\nThat is all."), list.replace("</ul>", "</ul><p>That is all.</p>")],
  ["a removed heading does not pass its form on", list, replace("Rules\n- Evenings", "- Evenings"), list.replace("<h2>Rules</h2>", "")],
  ["nor when the line below it changes too", list, replace("Rules\n- Evenings", "- Weekends"), list.replace("<h2>Rules</h2>", "").replace("Evenings", "Weekends")],
  ["special characters", list, replace("End & out", "a < b & c"), list.replace("End &amp; out", "a &lt; b &amp; c")],
  ["lines within one paragraph", "<p>one<br>two<br>three</p>", replace("two", "2\n2b"), "<p>one<br>2<br>2b<br>three</p>"],
  ["an added list item joins the list", list.replace("<p>", "<h2>Next</h2><p>"), { operation: "append_to_section", targetHeading: "Rules", targetAfter: "- No leverage" }, list.replace("</ul><p>", "<li>No leverage</li></ul><h2>Next</h2><p>")],
  ["text at the end of the document", list, { operation: "append_document", targetAfter: "## New\n1. a\n2. b" }, `${list}<h2>New</h2><ol><li>a</li><li>b</li></ol>`],
  ["added before the next heading, not at the end", `${list}<h2>Next</h2><p>x</p>`, { operation: "append_to_section", targetHeading: "Rules", targetAfter: "More" }, `${list}<p>More</p><h2>Next</h2><p>x</p>`],
  ["two sections of one name", "<h2>A</h2><p>1</p><h2>A</h2><p>2</p>", { operation: "append_to_section", targetHeading: "A", targetAfter: "x" }, "refused: context_edit_ambiguous"],
  ["two sections of one name, line 3", "<h2>A</h2><p>1</p><h2>A</h2><p>2</p>", { operation: "append_to_section", targetHeading: "A", targetAfter: "x", lineStart: 3 }, "<h2>A</h2><p>1</p><h2>A</h2><p>2</p><p>x</p>"],
  ["a line number that fits no place", "<p>a</p><p>b</p><p>a</p>", replace("a", "c", 2), "refused: context_edit_ambiguous"],
  ["the last line of a place names it too", "<p>b</p><p>c</p><p>x</p><p>b</p><p>c</p>", replace("b\nc", "b\nd", 5), "<p>b</p><p>c</p><p>x</p><p>b</p><p>d</p>"],
  ["a wrong line number for the only place", "<p>a</p><p>b</p>", replace("b", "c", 1), "<p>a</p><p>c</p>"],
  ["a range that names both places", "<p>a</p><p>b</p><p>a</p>", replace("a", "c", 1, 3), "refused: context_edit_ambiguous"],
  ["inside one table cell", "<table><tbody><tr><td>Ann</td><td>Audit</td></tr></tbody></table>", replace("Audit", "Design"), "refused: context_edit_table"],
  ["across table cells", "<table><tbody><tr><td>Ann</td><td>Audit</td></tr></tbody></table>", replace("AnnAudit", "Bo"), "refused: context_edit_table"],
  ["a list item rewritten together with the list nested in it", "<ul><li>a<ul><li>b</li></ul></li></ul>", replace("- a- b", "- x\n- y"), "refused: context_edit_not_placed"],
  ["a line that would land below lines it does not name", "<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>", replace("- a- b", "- a- b\n- more"), "refused: context_edit_not_placed"],
  ["a tag in a Markdown document", "# A\nb & c", replace("b & c", "<name>"), "refused: context_edit_not_placed"],
  ["blank lines and edges of a Markdown document", "\n# A\n\n\n\nb\n## C\nd\n", { operation: "append_to_section", targetHeading: "A", targetAfter: "x" }, "\n# A\n\n\n\nb\n\nx\n## C\nd\n"],
]) assert.equal(edit(body, proposal), wanted, name);

// Every single line of a longer document can be changed, and only that line changes.
{
  const body = `<h1>Goals</h1><p>Ship a <strong>lending</strong> tool.</p><p><br></p><h2>Rules</h2><ol><li>Evenings</li><li>No custody &amp; no leverage</li></ol><div>In a box</div><blockquote>Quoted</blockquote><h3>Contacts</h3>${"<table><tbody><tr><td>Ann</td><td>Audit</td></tr></tbody></table>"}<p>first<br>second</p><p>caf\u00e9\u00a0and \u{1f680}</p>`;
  const lines = contextBodyText(body).split("\n");
  let changed = 0;
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    const after = edit(body, replace(line, `${line} new`, index + 1));
    if (line === "AnnAudit") {
      assert.equal(after, "refused: context_edit_table");
      return;
    }
    const wanted = [...lines];
    wanted[index] = `${line} new`;
    assert.equal(contextBodyText(after), wanted.join("\n"));
    assert.equal(after.replace(" new", ""), body, "and the rest is the same bytes");
    changed += 1;
  });
  assert.equal(changed, 11);
}

// The same short line many times: the place is found without counting the lines anew for each one.
{
  const body = `<p>${"a<br>".repeat(23_000)}</p>`;
  const started = process.cpuUsage();
  const after = edit(body, replace("a", "b", 20_000));
  const { user, system } = process.cpuUsage(started);
  assert.equal(contextBodyText(after).split("\n").indexOf("b"), 19_999);
  assert.ok(user + system < 3_000_000, "a long document does not hold up the server (processor time, not the clock)");
}

console.log("context safe page smoke ok");
