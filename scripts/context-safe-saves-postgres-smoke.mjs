// A newer Context text is never replaced by a save that was written from an older one: page, agent, Refine and Publish.
// Needs DATABASE_URL (a migrated test database). Made-up accounts, no AI model. Every stored text is read back from
// Postgres and printed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import * as contextRoutes from "../server/context-edit-actions.js";
import { contextDocumentPacket } from "../server/context-line-map.js";
import { closePool, query } from "../server/db/pool.js";
import { contextEditSave } from "../server/product-context-contracts.js";
import { createContextEditProposal, getContextEditProposal } from "../server/repositories/context-edit.js";
import { getContextDocument, saveContextDocument } from "../server/repositories/context.js";
import { CONTEXT_DOCUMENT_MAX_CHARS } from "../shared/context-budget.js";

const { contextEditProposalAction, handleContextDocumentRoute } = contextRoutes;
const wrong = [];
const check = (name, actual, wanted) => {
  try {
    assert.deepEqual(actual, wanted);
  } catch {
    wrong.push(`${name}: ${JSON.stringify(actual)}, should be ${JSON.stringify(wanted)}`);
  }
};
const say = (text) => console.log(text);
const result = (...parts) => console.log(`=> ${parts.join(" | ")}`);
const numbered = (lines) => lines.split("\n").map((line) => line.replace(" | ", " ")).join(" / ");
const run = randomUUID().slice(0, 8);
let accounts = 0;
const newAccount = () => `acct_safe_saves_${run}_${accounts += 1}`;

const stored = async (accountId) => {
  const { rows } = await query(
    "SELECT d.revision, d.title, r.body, (SELECT count(*)::int FROM context_revisions WHERE account_id = $1) AS kept FROM context_documents d JOIN context_revisions r ON r.id = d.current_revision_id WHERE d.account_id = $1",
    [accountId]
  );
  return rows[0] || null;
};
const page = (accountId, body, more = {}) => contextEditSave({ title: "Mine", body, ...more }, "POST", { accountId });
const brief = ({ status, body }) => ({ status, error: body.error, stored: body.document?.revision, body: body.document?.body });
const show = (row) => `version ${row.revision} ${JSON.stringify(row.body)}`;

say("Saves of the page");
{
  const accountId = newAccount();
  const seen = (await page(accountId, "<p>Base</p>")).body.document.revision;
  await page(accountId, "<p>Base</p><p>NOTE</p>", { revision: seen });
  say(`  stored before: ${show(await stored(accountId))}`);
  const answer = await page(accountId, "<p>Base!</p>", { revision: seen });
  const after = await stored(accountId);
  say(`  save of an older text, version sent ${seen}: ${answer.status} ${answer.body.error || answer.body.message}, the answer holds version ${answer.body.document?.revision} ${JSON.stringify(answer.body.document?.body)}`);
  say(`  stored after: ${show(after)}`);
  check("older text refused", brief(answer), { status: 409, error: "context_revision_conflict", stored: 2, body: "<p>Base</p><p>NOTE</p>" });
  check("newer text still stored", after.body, "<p>Base</p><p>NOTE</p>");
  check("no second draft kept", after.kept, 1);

  const same = await page(accountId, "<p>Base</p><p>NOTE</p>", { revision: seen });
  say(`  the stored text sent again with version ${seen}: ${same.status} ${same.body.message}, version ${same.body.document?.revision}`);
  check("same text is no conflict", brief(same), { status: 200, error: undefined, stored: 2, body: "<p>Base</p><p>NOTE</p>" });

  const title = await page(accountId, "<p>Base</p><p>NOTE</p>", { revision: seen, title: "Old title" });
  check("an older title is refused too", [title.status, (await stored(accountId)).title], [409, "Mine"]);

  const over = await page(accountId, "<p>Base!</p>", { revision: 2 });
  const again = await page(accountId, "<p>Other</p>", { revision: 2 });
  check("saving over the version shown works once", [over.status, over.body.document?.revision, again.status, again.body.document?.revision], [200, 3, 409, 3]);

  const { revision: last } = await stored(accountId);
  const plain = await page(accountId, "<p>No version</p>");
  say(`  a save without a version: ${plain.status} ${plain.body.message}, stored after: ${show(await stored(accountId))}`);
  check("a save without a version works as before", [plain.status, plain.body.document?.revision, (await stored(accountId)).body], [200, last + 1, "<p>No version</p>"]);
  check("a version from the future is refused", (await page(accountId, "<p>x</p>", { revision: 99 })).status, 409);
}

say("Two saves at the same moment, 20 pairs each: how many were stored, how many refused, how many of the stored texts are in the database");
{
  const refine = async (accountId, before, after) => {
    const packet = contextDocumentPacket(await getContextDocument({ accountId }));
    return createContextEditProposal({ accountId, conversationId: "c", assistantMessageId: "m", baseContextRevision: packet.revision, baseBodySha256: packet.bodySha256, operation: "replace_block", targetBefore: before, targetAfter: after });
  };
  const accept = async (accountId, proposal) => {
    const answer = await contextEditProposalAction({ action: "apply", proposalId: proposal.id, session: { accountId } });
    return { ok: answer.status === 200, status: answer.status };
  };
  const pairs = {
    "page and page": async (accountId) => [
      () => page(accountId, "<p>Alpha one</p><p>Beta</p>", { revision: 1 }).then((answer) => ({ ok: answer.body.ok, status: answer.status })),
      () => page(accountId, "<p>Alpha</p><p>Beta two</p>", { revision: 1 }).then((answer) => ({ ok: answer.body.ok, status: answer.status })),
    ],
    "page and agent": async (accountId) => [
      () => page(accountId, "<p>Alpha one</p><p>Beta</p>", { revision: 1 }).then((answer) => ({ ok: answer.body.ok, status: answer.status })),
      () => saveContextDocument({ accountId, title: "Mine", body: "<p>Alpha</p><p>Beta two</p>", expectedRevision: 1, source: "pfterminal" }),
    ],
    "two Refine edits": async (accountId) => {
      const [one, two] = [await refine(accountId, "Alpha", "Alpha one"), await refine(accountId, "Beta", "Beta two")];
      return [() => accept(accountId, one), () => accept(accountId, two)];
    },
    "two first saves": async (accountId) => [
      () => page(accountId, "<p>Alpha one</p>", { revision: 0 }).then((answer) => ({ ok: answer.body.ok, status: answer.status })),
      () => page(accountId, "<p>Beta two</p>", { revision: 0 }).then((answer) => ({ ok: answer.body.ok, status: answer.status })),
    ],
  };
  for (const [name, prepare] of Object.entries(pairs)) {
    const count = { stored: 0, refused: 0, "in the database": 0 };
    for (let round = 0; round < 20; round += 1) {
      const accountId = newAccount();
      if (name !== "two first saves") await page(accountId, "<p>Alpha</p><p>Beta</p>");
      const answers = await Promise.all((await prepare(accountId)).map((save) => save().catch((error) => ({ ok: false, status: error.message }))));
      const { body } = await stored(accountId);
      count.stored += answers.filter((answer) => answer.ok).length;
      count.refused += answers.filter((answer) => answer.status === 409).length;
      count["in the database"] += ["one", "two"].filter((mark, index) => answers[index].ok && body.includes(mark)).length;
    }
    say(`  ${name}: ${JSON.stringify(count)}`);
    check(name, count, { stored: 20, refused: 20, "in the database": 20 });
  }
}

say("Refine, with edits written by hand, without an AI model");
const RICH = "<h1>Goals</h1><p>Ship a <strong>lending</strong> tool.</p><h2>Limits</h2><p>Evenings only</p><h2>Contacts</h2><table><tbody><tr><td>Ann</td><td>Audit</td></tr></tbody></table>";
const refine = async (body, edit) => {
  const accountId = newAccount();
  await page(accountId, body);
  const before = await stored(accountId);
  const packet = contextDocumentPacket(await getContextDocument({ accountId }));
  const proposal = await createContextEditProposal({ accountId, conversationId: "c", assistantMessageId: "m", baseContextRevision: packet.revision, baseBodySha256: packet.bodySha256, ...edit });
  const answer = await contextEditProposalAction({ action: "apply", proposalId: proposal.id, session: { accountId } });
  const after = await stored(accountId);
  return {
    accountId,
    before: before.body,
    after: after.body,
    lines: contextDocumentPacket(before).lineNumberedText,
    linesAfter: contextDocumentPacket(after).lineNumberedText,
    answer: answer.status === 200 ? "saved" : answer.body.error,
    message: answer.body.message,
    unchanged: after.body === before.body && after.revision === before.revision,
    proposal: (await getContextEditProposal({ accountId, proposalId: proposal.id })).state,
  };
};
const tags = (html) => `${(html.match(/<h[1-3]>/g) || []).length} headings, ${(html.match(/<strong>/g) || []).length} bold, ${(html.match(/<table>/g) || []).length} table`;
{
  const body = "<h2>Project A</h2><p>Status: open</p><p>Owner: me</p><h2>Project B</h2><p>Owner: me</p><p>Status: open</p>";
  const edit = { operation: "replace_block", targetBefore: "Status: open", targetAfter: "Status: closed" };
  const right = await refine(body, { ...edit, lineStart: 6, lineEnd: 6 });
  result("5a. Refine, the wrong line", 'the edit names line 6: "Status: open" to "Status: closed"', `before: ${numbered(right.lines)}`, `after: ${numbered(right.linesAfter)}`);
  check("line 6 is changed and nothing else", right.after, body.replace(/open<\/p>$/, "closed</p>"));
  const none = await refine(body, edit);
  result("The same edit without a line number", none.answer, none.message, `stored text unchanged: ${none.unchanged}, proposal: ${none.proposal}`);
  check("an unclear place is refused", [none.answer, none.unchanged, none.proposal], ["context_edit_ambiguous", true, "pending"]);
}
{
  const one = await refine(RICH, { operation: "replace_block", targetBefore: "Evenings only", targetAfter: "Weekends only" });
  result("5b. Refine, lost formatting", 'one line changes, "Evenings only" to "Weekends only"', `before: ${tags(one.before)} ${one.before}`, `after: ${tags(one.after)} ${JSON.stringify(one.after)}`);
  check("the rest is stored byte for byte", one.after, RICH.replace("Evenings only", "Weekends only"));
}
{
  const body = "<h2>Goals</h2><p>First goal</p><h2>Contacts</h2><p>Ann</p>";
  const added = await refine(body, { operation: "append_to_section", targetHeading: "Goals", targetAfter: "Second goal" });
  result("5c. Refine, the end of a section", '"Second goal" is added to Goals', `before: ${numbered(added.lines)}`, `after: ${numbered(added.linesAfter)}`);
  check("added text goes before the next heading", added.after, "<h2>Goals</h2><p>First goal</p><p>Second goal</p><h2>Contacts</h2><p>Ann</p>");
}
{
  const cell = await refine(RICH, { operation: "replace_block", targetBefore: "Audit", targetAfter: "Design" });
  result("A cell of a stored table", cell.answer, cell.message, `stored text unchanged: ${cell.unchanged}, proposal: ${cell.proposal}`);
  check("a table cell is refused", [cell.answer, cell.unchanged, cell.proposal], ["context_edit_table", true, "pending"]);
  const markdown = await refine("## Contacts\n| Name | Role |\n| Ann | Audit |\n\n## Notes\nStatus: open", { operation: "replace_block", targetBefore: "| Ann | Audit |", targetAfter: "| Ann | Design |" });
  check("a table typed as Markdown is edited as text", markdown.after, "## Contacts\n| Name | Role |\n| Ann | Design |\n\n## Notes\nStatus: open");
  const line = await refine("## A\nStatus: open\n\n## B\nStatus: open", { operation: "replace_block", targetBefore: "Status: open", targetAfter: "Status: closed", lineStart: 5, lineEnd: 5 });
  result("A Markdown document, line 5", `before: ${JSON.stringify(line.before)}`, `after: ${JSON.stringify(line.after)}`);
  check("the right line in a Markdown document", line.after, "## A\nStatus: open\n\n## B\nStatus: closed");
  const whole = await refine(RICH, { operation: "replace_document", targetAfter: "# New\nAll new" });
  check("a rewrite of the whole document works as before", whole.after, "# New\nAll new");
  const near = `<p>Start</p><p>${"x".repeat(CONTEXT_DOCUMENT_MAX_CHARS - 60)}</p><p>THE END</p>`;
  const long = await refine(near, { operation: "replace_block", targetBefore: "Start", targetAfter: "A longer start that would push the end out" });
  check("an edit never cuts off the end", [long.answer, long.unchanged], ["context_edit_too_long", true]);
}
{
  const accountId = newAccount();
  await page(accountId, "<p>Alpha</p>");
  const packet = contextDocumentPacket(await getContextDocument({ accountId }));
  const proposal = await createContextEditProposal({ accountId, conversationId: "c", assistantMessageId: "m", baseContextRevision: packet.revision, baseBodySha256: packet.bodySha256, operation: "replace_block", targetBefore: "Alpha", targetAfter: "Beta" });
  await page(accountId, "<p>Alpha</p><p>NOTE</p>");
  const late = await contextEditProposalAction({ action: "apply", proposalId: proposal.id, session: { accountId } });
  check("an edit of an older document is refused", [late.status, late.body.error, (await stored(accountId)).body], [409, "context_edit_stale", "<p>Alpha</p><p>NOTE</p>"]);
}

check("the page has its own read from the database", typeof handleContextDocumentRoute, "function");
if (handleContextDocumentRoute) {
  say("The page's read from the database");
  const accountId = newAccount(), other = newAccount();
  await page(accountId, "<p>Mine</p>");
  await page(other, "<p>Not mine</p>");
  await page(accountId, "<p>Mine, newer</p>");
  const ask = async (path, owner = accountId) => {
    let answer = null;
    const handled = await handleContextDocumentRoute({
      json: (_res, status, body, headers) => { answer = { status, error: body.error, text: body.document?.body, cache: headers?.["cache-control"] }; },
      req: { headers: { "x-tasknode-account": owner } },
      res: null,
      session: { accountId },
      url: new URL(path, "http://127.0.0.1"),
    });
    return handled ? answer : null;
  };
  const before = await stored(accountId);
  check("read", await ask("/api/context/document"), { status: 200, error: undefined, text: "<p>Mine, newer</p>", cache: "private, no-store" });
  check("check before publishing, newest version", (await ask("/api/context/document?revision=2")).status, 200);
  check("check before publishing, older version", await ask("/api/context/document?revision=1"), { status: 409, error: "context_revision_conflict", text: "<p>Mine, newer</p>", cache: "private, no-store" });
  check("the check stores nothing", await stored(accountId), before);
  check("a tab of another account reads nothing", await ask("/api/context/document", other), { status: 409, error: "context_account_changed", text: undefined, cache: undefined });
  check("a tab of another account saves nothing", (await ask("/api/context/edit/save", other)).error, "context_account_changed");
  check("other saves pass by", await ask("/api/context/edit/save"), null);
  say(`  own text, newest version: 200. Publish from version 1: 409, nothing stored. Asked by a tab of another account: 409, no text`);
}

{
  // What a save without a version answers and stores, and what an edit does to plain Markdown: a file of its own, so
  // that two versions of the code can be compared byte for byte.
  const accountId = newAccount();
  const answers = [];
  const note = (body, row) => answers.push({ ok: body.ok, message: body.message, error: body.error, title: row.title, revision: row.revision, body: row.body.length > 500 ? `${row.body.length} characters` : row.body, kept: row.kept });
  for (const [title, body] of [["One", "<p>a</p>"], ["One", "<p>a</p>"], ["  Two   words ", "<p>a</p>"], ["Two words", "# Plain\n- text & <"], ["Two words", "<p onclick=\"x\">b<script>c</script></p>"], ["Two words", ""], ["Two words", "y".repeat(CONTEXT_DOCUMENT_MAX_CHARS + 50)]]) {
    note((await page(accountId, body, { title })).body, await stored(accountId));
  }
  const markdown = "# Goals\nAlpha\n\n## Next\n- one\n- two";
  for (const edit of [
    { operation: "replace_block", targetBefore: "Alpha", targetAfter: "Beta\nGamma" },
    { operation: "replace_section", targetBefore: "## Next\n- one", targetAfter: "## Later\n- 1" },
    { operation: "append_to_section", targetHeading: "Goals", targetAfter: "- more" },
    { operation: "append_to_section", targetHeading: "## Next", targetAfter: "- three" },
    { operation: "append_document", targetAfter: "The end" },
    { operation: "replace_document", targetAfter: "# All\nnew" },
  ]) answers.push({ edit: edit.operation, after: (await refine(markdown, edit)).after });
  if (process.env.CONTEXT_WITHOUT_VERSION) await writeFile(process.env.CONTEXT_WITHOUT_VERSION, `${JSON.stringify(answers, null, 1)}\n`);
}

await closePool();
if (wrong.length) {
  console.log(`${wrong.length} wrong:\n- ${wrong.join("\n- ")}`);
  assert.fail("a save written from an older text must not replace a newer one, and an edit must change only the lines it names");
}
console.log("context safe saves ok: older texts refused, edits stay on their lines");
