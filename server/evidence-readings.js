// How each piece of evidence was read: one record, told to the reviewer and shown to the member.
// It lives in task_review_publications, in Postgres only. It is never pinned, signed or paid on.
import { query } from "./db/pool.js";
import { safeArray, safeObject, safeText, sha256 } from "./task-review-core.js";

// Rewards for network tasks come from the board, which does not use these readings, so none are kept for them.
export function keepsEvidenceReadings(row = {}) {
  const kind = row.task_kind || safeObject(safeObject(row.metadata_json).generatedTask).task_kind;
  return safeText(kind, 40).toLowerCase() === "personal";
}

const number = (value) => Number(value || 0).toLocaleString("en-US");
const opened = (artifact) => artifact.status === "extracted" || artifact.ok === true;
const isCut = (artifact) => Number(artifact.chars_total || 0) > Number(artifact.chars_read || 0);

function amountRead(artifact) {
  const part = artifact.chars_of ? ` of its ${artifact.chars_of}` : "";
  return `${number(artifact.chars_read)} of ${artifact.chars_total_is_minimum ? "at least " : ""}${number(artifact.chars_total)} characters${part}`;
}

const firstFileNote = "Only the gist's first file was read, because GitHub's API did not give the whole gist.";

// What the reviewer is told about an opened link beyond the fact that it opened.
export function readingNote(artifact = {}) {
  const first = artifact.first_reading;
  return [
    isCut(artifact) ? `Only ${amountRead(artifact)} are in the excerpt.` : "",
    artifact.first_file_only ? firstFileNote : "",
    first ? `It was read at ${first.read_at}. Opened again at ${first.tried_again_at}, it ${first.failure}, so this is the first reading.` : "",
  ].filter(Boolean).join(" ");
}

// A time-out, a rate limit or a server error says nothing about the evidence. Gone, private or refused does.
function passingFailure(artifact) {
  if (opened(artifact) || !artifact.submitted_url || artifact.refused || artifact.status === "blocked") return "";
  if (artifact.timed_out) return "did not answer in time";
  if (artifact.rate_limited) return "was over its rate limit";
  return Number(artifact.http_status) >= 500 ? `answered with a server error (${Number(artifact.http_status)})` : "";
}

const sameLink = (artifact) => (other) => other.item === artifact.item && other.submitted_url === artifact.submitted_url;

// The links of the submission are opened for the question and again for the reward. A second reading that works counts.
export function withFirstReadings(processed = {}, first = null) {
  const earlier = safeArray(first?.opened);
  return {
    ...processed,
    artifacts: safeArray(processed.artifacts).map((artifact) => {
      const failure = passingFailure(artifact);
      const kept = failure && earlier.find(sameLink(artifact));
      return kept ? { ...kept, first_reading: { read_at: first.readAt, tried_again_at: processed.read_at, failure } } : artifact;
    }),
  };
}

// Plain reasons only. An address that is not public and one that is not found get the same one, so the list says nothing
// about Task Node's network.
function failureNote(artifact) {
  if (artifact.refused) return "GitHub shows no public gist at this address.";
  if (artifact.timed_out) return "The address did not answer in time.";
  if (artifact.rate_limited) return "The site was over its rate limit.";
  if (artifact.status === "blocked") return "Task Node did not open this address. It is not a public web address, or it was not found.";
  if (artifact.status === "http_error") {
    const status = Number(artifact.http_status) || 0;
    return `The address answered ${status}.${status === 404 ? " It may be private or gone." : ""}`;
  }
  if (artifact.status === "fetch_failed") return "The address could not be reached.";
  return "The address redirected without reaching a page.";
}

function claimNote(artifact) {
  if (safeObject(artifact.source).file_name) return "An attached file. It counts as a claim, because there is no public link to open.";
  if (["text", ""].includes(artifact.artifact_type)) return "Your own text. It counts as a claim, because there is no public link to open.";
  return "No link that Task Node opens was found in this item, so it counts as a claim.";
}

const wholeNote = (artifact) => (Number(artifact.chars_total || 0) || artifact.chars_of ? "The reviewer got all of it." : "It opened, but no text was found on it.");

function memberItem(artifact, stage, earlier) {
  const base = { stage, item: artifact.item, type: artifact.artifact_type, address: artifact.submitted_url || safeText(safeObject(artifact.source).file_name, 240) };
  if (!artifact.submitted_url) return { ...base, state: "claimed", note: claimNote(artifact) };
  if (!opened(artifact)) {
    const before = earlier.some(sameLink(artifact)) ? " It did open for the reviewer's question." : "";
    return { ...base, state: "failed", note: failureNote(artifact) + before };
  }
  const first = artifact.first_reading;
  return {
    ...base,
    state: isCut(artifact) ? "cut" : "opened",
    charactersRead: Number(artifact.chars_read || 0),
    charactersTotal: Number(artifact.chars_total || 0),
    ...(artifact.chars_total_is_minimum ? { totalIsMinimum: true } : {}),
    note: [
      isCut(artifact) ? `The reviewer got ${amountRead(artifact)}.` : artifact.first_file_only ? "" : wholeNote(artifact),
      artifact.first_file_only ? firstFileNote : "",
      first ? `For the reward the address ${first.failure}, so the first reading was used.` : "",
    ].filter(Boolean).join(" "),
  };
}

const submissionDigest = (payload = {}) => sha256({ items: payload.evidence_items || null, single: payload.evidence || payload.submission || payload.response || null });

// groups: [["submission", processed], ["answer", processed]].
// keepFor is the submission whose opened text is held on to until the reward.
export function evidenceReading(groups, { first = null, keepFor = null } = {}) {
  const items = [];
  for (const [stage, processed] of groups) {
    const artifacts = safeArray(processed.artifacts);
    for (const artifact of artifacts) {
      const replaced = !artifact.submitted_url && artifacts.some((other) => other.submitted_url && other.item === artifact.item);
      if (!replaced) items.push(memberItem(artifact, stage, stage === "submission" ? safeArray(first?.opened) : []));
    }
  }
  const readAt = safeText(groups.at(-1)?.[1]?.read_at, 40);
  return { readAt, items, ...(keepFor ? {
    submission: submissionDigest(keepFor),
    opened: groups.flatMap(([, processed]) => safeArray(processed.artifacts).filter((artifact) => artifact.submitted_url && opened(artifact))),
  } : {}) };
}

// Postgres refuses a NUL and half of a split character pair, and page text can hold both.
const storable = (_key, value) => (typeof value === "string" ? value.toWellFormed().replaceAll("\u0000", "") : value);

// Losing the record is better than losing the review.
export async function saveEvidenceReading({ taskId, workerName, reading, logger = console }) {
  try {
    await query(
      `UPDATE task_review_publications
          SET metadata_json = COALESCE(metadata_json, '{}'::jsonb) || jsonb_build_object('evidence_reading', $3::jsonb)
        WHERE task_id = $1 AND worker_name = $2`,
      [taskId, workerName, JSON.stringify(reading, storable)]
    );
  } catch (error) {
    logger.warn?.("task_evidence_reading_not_saved", { taskId, workerName, code: safeText(error?.code, 40) });
  }
}

// The first reading of exactly this submission, or nothing.
export async function firstEvidenceReading(taskId, submission) {
  const { rows } = await query(
    "SELECT metadata_json->'evidence_reading' AS reading FROM task_review_publications WHERE task_id = $1 AND worker_name = 'verification_request'",
    [taskId]
  );
  const reading = rows[0]?.reading;
  return reading?.submission === submissionDigest(submission) ? reading : null;
}

// Once the reward is published only the list is kept.
export async function dropEvidenceText({ taskId, logger = console }) {
  await query(
    "UPDATE task_review_publications SET metadata_json = metadata_json #- '{evidence_reading,opened}' WHERE task_id = $1 AND worker_name = 'verification_request'",
    [taskId]
  ).catch((error) => logger.warn?.("task_evidence_text_not_dropped", { taskId, code: safeText(error?.code, 40) }));
}

// For the owner of the task: the list that belongs to the question, and the one that belongs to the result.
export async function memberEvidenceReadings(taskId) {
  const { rows } = await query(
    `SELECT worker_name, (metadata_json->'evidence_reading') - 'opened' - 'submission' AS reading
       FROM task_review_publications WHERE task_id = $1 AND worker_name IN ('verification_request', 'reward_scoring')`,
    [taskId]
  );
  const of = (name) => rows.find((row) => row.worker_name === name)?.reading || null;
  return { question: of("verification_request"), result: of("reward_scoring") };
}
