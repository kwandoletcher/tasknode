import { appendToHtml, appendToSectionInHtml, headingLinesOfHtml, editProblem, replaceTextInHtml } from "./context-edit-html.js";
import { contextBodyText, contextDocumentPacket, sha256Text } from "./context-line-map.js";
import { looksLikeContextHtml, normalizeContextBodyForStorage } from "../shared/context-html.js";

export const contextEditOperations = new Set([
  "replace_block",
  "replace_section",
  "append_to_section",
  "replace_document",
  "append_document",
]);

function cleanText(value = "", max = 24000) {
  return String(value || "").trim().slice(0, max);
}

function cleanInt(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(1, Math.trunc(parsed)) : null;
}

function problem(message, status = 400, code = "context_edit_invalid_proposal") {
  const error = new Error(code);
  error.status = status;
  error.userMessage = message;
  return error;
}

export function parseContextEditOutput(text = "") {
  let parsed;
  try {
    parsed = JSON.parse(String(text || ""));
  } catch {
    throw problem(
      "The context editor returned an invalid structured response. Retry the edit request.",
      502,
      "context_edit_invalid_json"
    );
  }

  const state = parsed?.state === "proposal" ? "proposal" : "needs_calibration";
  const response = cleanText(parsed?.response, 3000);
  const proposalInput = parsed?.proposal && typeof parsed.proposal === "object" ? parsed.proposal : null;
  if (state !== "proposal") return { response, state, proposal: null };
  if (!proposalInput) {
    throw problem("The context editor did not include a proposal to review.", 502);
  }

  const proposal = {
    operation: cleanText(proposalInput.operation, 80),
    anchorType: cleanText(proposalInput.anchor_type || proposalInput.anchorType, 80),
    lineStart: cleanInt(proposalInput.line_start ?? proposalInput.lineStart),
    lineEnd: cleanInt(proposalInput.line_end ?? proposalInput.lineEnd),
    targetHeading: cleanText(proposalInput.target_heading || proposalInput.targetHeading, 1000),
    targetBefore: cleanText(proposalInput.target_before || proposalInput.targetBefore, 12000),
    targetAfter: cleanText(proposalInput.target_after || proposalInput.targetAfter, 24000),
    rationale: cleanText(proposalInput.rationale, 2000),
    risk: ["low", "medium", "high"].includes(proposalInput.risk) ? proposalInput.risk : "low",
  };

  if (!contextEditOperations.has(proposal.operation)) {
    throw problem("The context editor proposed an unsupported edit operation.", 502);
  }
  if (!proposal.targetAfter) {
    throw problem("The context editor proposed an empty replacement.", 502);
  }
  if (["replace_block", "replace_section"].includes(proposal.operation) && !proposal.targetBefore) {
    throw problem("The context editor must include the exact current text before replacing it.", 502);
  }
  return { response, state, proposal };
}

function headingText(value = "") {
  return String(value || "").replace(/^#{1,6}\s+/, "").trim();
}

// One candidate is used as it is, because a model can number a line wrongly. Of several, the line number has to name one.
function theOnly(candidates, { lineStart, lineEnd }, what) {
  if (candidates.length === 1) return candidates[0];
  const named = lineStart
    ? candidates.filter((candidate) => candidate.first <= (lineEnd || lineStart) && candidate.last >= lineStart)
    : [];
  if (named.length === 1) return named[0];
  const lines = candidates.slice(0, 5).map((candidate) => candidate.first);
  throw editProblem(
    `${what} stands in ${candidates.length} places (${lines.length < candidates.length ? "among them " : ""}lines ${lines.join(", ")}), and the edit does not say which one. Nothing was changed. Ask again and name the line.`,
    409,
    "context_edit_ambiguous"
  );
}

function findBlock(bodyText, proposal) {
  const targetBefore = proposal.targetBefore || "";
  const candidates = [];
  const more = targetBefore.split("\n").length - 1;
  let first = 1, at = 0;
  for (let index = targetBefore ? bodyText.indexOf(targetBefore) : -1; index !== -1; index = bodyText.indexOf(targetBefore, index + 1)) {
    for (; at < index; at += 1) if (bodyText[at] === "\n") first += 1;
    candidates.push({ index, first, last: first + more });
  }
  if (!candidates.length) {
    throw problem(
      "The proposed edit is stale because the target text no longer exists in the current context document.",
      409,
      "context_edit_stale"
    );
  }
  return theOnly(candidates, proposal, "This text").index;
}

// The heading's line and the line of the next heading, both counted from 0.
function findSection(lines, isHeading, proposal) {
  const target = headingText(proposal.targetHeading);
  const matches = target ? lines.flatMap((line, index) => (headingText(line) === target ? [index] : [])) : [];
  if (!matches.length) {
    throw problem(
      "The proposed edit is stale because the target section no longer exists in the current context document.",
      409,
      "context_edit_stale"
    );
  }
  const headings = matches.filter(isHeading);
  const endOf = (heading) => {
    const next = lines.findIndex((_line, index) => index > heading && isHeading(index));
    return next === -1 ? lines.length : next;
  };
  const candidates = (headings.length ? headings : matches).map((index) => ({ index, first: index + 1, last: endOf(index) }));
  const { index, last } = theOnly(candidates, proposal, "This heading");
  return { heading: index, end: last };
}

function editHtml(body, proposal) {
  const html = normalizeContextBodyForStorage(body);
  const bodyText = contextBodyText(html);
  const text = proposal.targetAfter;
  if (!bodyText) return text;
  if (proposal.operation === "append_document") return appendToHtml({ html, text });
  if (proposal.operation === "append_to_section") {
    const headings = headingLinesOfHtml(html);
    const section = findSection(bodyText.split("\n"), (index) => headings[index], proposal);
    return appendToSectionInHtml({ html, headingLine: section.heading, text });
  }
  const start = findBlock(bodyText, proposal);
  return replaceTextInHtml({ html, start, end: start + proposal.targetBefore.length, text });
}

// Plain text and Markdown. White space around the document and blank lines elsewhere stay as they are stored.
function editText(body, proposal) {
  const bodyText = contextBodyText(body);
  const text = proposal.targetAfter;
  if (!bodyText) return text;
  const lead = body.slice(0, body.indexOf(bodyText));
  const rest = body.slice(lead.length + bodyText.length);
  if (proposal.operation === "append_document") return `${lead}${bodyText}\n\n${text}${rest}`;
  if (proposal.operation === "append_to_section") {
    const lines = bodyText.split("\n");
    const isHeading = (index) => lines[index].trim().startsWith("#") && Boolean(headingText(lines[index].trim()));
    const { end } = findSection(lines, isHeading, proposal);
    const head = lines.slice(0, end).join("\n"), tail = lines.slice(end).join("\n");
    return `${lead}${head}${head.endsWith("\n") ? "\n" : "\n\n"}${text.replace(/\n{3,}/g, "\n\n")}${tail ? `\n${tail}` : ""}${rest}`;
  }
  const start = findBlock(bodyText, proposal);
  return `${lead}${bodyText.slice(0, start)}${text}${bodyText.slice(start + proposal.targetBefore.length)}${rest}`;
}

export function applyContextEditProposalToDocument({ document = {}, proposal = {} } = {}) {
  const packet = contextDocumentPacket(document);
  const baseRevision = Number(proposal.baseContextRevision || 0);
  const baseHash = String(proposal.baseBodySha256 || "");

  if (baseRevision !== packet.revision || baseHash !== packet.bodySha256) {
    throw problem(
      "The context document changed after this proposal was generated. Regenerate the edit against the latest document.",
      409,
      "context_edit_stale"
    );
  }

  const storedBody = String(document?.body || "");
  if (!contextEditOperations.has(proposal.operation)) throw problem("The proposal operation is not supported.", 400);
  const patched = proposal.operation === "replace_document"
    ? proposal.targetAfter.trim()
    : looksLikeContextHtml(storedBody) ? editHtml(storedBody, proposal) : editText(storedBody, proposal);
  // Storage reads a text with a tag in it as HTML and would rewrite the rest of a Markdown document.
  if (proposal.operation !== "replace_document" && normalizeContextBodyForStorage(patched) !== patched) {
    throw editProblem("This edit holds an HTML tag or makes your document too long, which would change the rest of it. Nothing was changed.");
  }

  return {
    title: document?.title || "Task Node Context",
    body: patched,
    bodySha256: sha256Text(contextBodyText(patched)),
  };
}
