// What each paid task of one member was offered, paid and scored, with totals for the last 7 and 30 days.
// Only the member's own page and agent read this. The task list also feeds teammates, the chat and public pages,
// so scores stay out of it.
import { databaseEnabled, query } from "../db/pool.js";
import { taskRewardOutcome } from "../task-reward-outcome.js";
import { resolveDailyAirdropWalletCloud } from "./profile-daily-airdrop.js";
import { canonicalRewardedTaskProjectionSql, nonFixtureTaskProjectionSql } from "./task-projection-integrity.js";

const EVIDENCE_TO_FIX_BELOW = 85;
const FIX_CHARACTERS = 300;
const DAY_MS = 24 * 60 * 60 * 1000;

// A missing score is null and stays out of the averages. A recorded 0 is a score.
function scoreOf(value) {
  const text = String(value ?? "").trim();
  return text && Number.isFinite(Number(text)) ? Number(text) : null;
}

function startOf(text) {
  const characters = [...text];
  return characters.length > FIX_CHARACTERS ? `${characters.slice(0, FIX_CHARACTERS).join("").trimEnd()}…` : text;
}

function resultOf(row) {
  const payload = row.payload || {};
  const outcome = taskRewardOutcome({ timeline: [{ schema: "pf.reward.v1", rawPayload: payload }] });
  // A board's agent decides without scoring, and the review worker then writes 100 for both scores.
  const board = payload.generation?.provider === "board_manager_agent";
  const evidenceQuality = board ? null : scoreOf(outcome.evidenceQuality);
  const completion = board ? null : scoreOf(outcome.completion);
  const offeredPft = Number(row.reward_offer_pft);
  const paidPft = Number(row.reward_actual_pft);
  const belowOffer = paidPft < offeredPft;
  const { badge_cap_applied: capped, badge_reward_cap_pft: cap } = payload.reward_score || payload.score || {};
  return {
    taskId: row.task_id,
    offeredPft,
    paidPft,
    belowOffer,
    // Paid in full up to the member's badge limit. A cut by the reviewer can come on top, and then this is false.
    badgeLimit: belowOffer && capped === true && outcome.decision !== "partial_reward" && paidPft >= Number(cap),
    scores: board ? "board_decided" : evidenceQuality === null && completion === null ? "not_recorded" : "recorded",
    evidenceQuality,
    completion,
    whatToFix: belowOffer || (evidenceQuality !== null && evidenceQuality < EVIDENCE_TO_FIX_BELOW) ? startOf(outcome.userFeedback) : "",
  };
}

function average(values) {
  const known = values.filter((value) => value !== null);
  return known.length ? Number((known.reduce((sum, value) => sum + value, 0) / known.length).toFixed(1)) : null;
}

function summaryOf(rows, walletAddress) {
  const paid = rows.filter((row) => row.paid);
  return {
    paidTasks: paid.length,
    paidPft: Number(paid.reduce((sum, row) => sum + row.result.paidPft, 0).toFixed(6)),
    averageEvidenceQuality: average(paid.map((row) => row.result.evidenceQuality)),
    averageCompletion: average(paid.map((row) => row.result.completion)),
    tasksWithoutScores: paid.filter((row) => row.result.scores !== "recorded").length,
    paidBelowOffer: paid.filter((row) => row.result.belowOffer).length,
    closedWithoutPay: rows.length - paid.length,
    onOtherWallets: rows.filter((row) => row.subject_wallet !== walletAddress).length,
  };
}

// The results are the newest rewarded tasks of the wallet in use, in the order of the task list. The totals count the
// wallets, the paid tasks and the reward times that the daily airdrop counts.
export async function rewardedResults({ accountId = "", walletAddress = "", limit = 200, now = new Date() } = {}) {
  if (!accountId || !databaseEnabled()) return { results: [], summary: null };
  const { wallets } = await resolveDailyAirdropWalletCloud({ accountId });
  const daysAgo = (days) => new Date(now.getTime() - days * DAY_MS).toISOString();
  // Each event holds the task's whole proof, so only the rows in use are opened, and without that part.
  // An event whose payload is no object has no scores. It must not fail the read of all the others.
  const { rows } = await query(
    `WITH rewarded AS (
       SELECT p.task_id, p.subject_wallet, p.reward_offer_pft, p.reward_actual_pft, p.updated_at,
              r.id AS event_id,
              COALESCE(r.occurred_at, p.last_event_at, p.updated_at) AS rewarded_at,
              ${canonicalRewardedTaskProjectionSql("p")} AS paid,
              p.status = 'rewarded' AND p.reward_actual_pft = 0 AND ${nonFixtureTaskProjectionSql("p")} AS closed,
              p.status = 'rewarded' AND p.subject_wallet = $2 AS listed,
              row_number() OVER (PARTITION BY p.subject_wallet, p.status ORDER BY p.updated_at DESC, p.task_id DESC) AS place
         FROM task_projections p
         LEFT JOIN LATERAL (
           SELECT id, occurred_at
             FROM task_events
            WHERE task_id = p.task_id AND account_id = $1 AND event_type = 'pf.reward.v1'
            ORDER BY occurred_at DESC, created_at DESC, id DESC
            LIMIT 1
         ) r ON true
        WHERE p.account_id = $1 AND (p.status = 'rewarded' OR p.reward_actual_pft > 0)
     ), marked AS (
       SELECT *, listed AND place <= $3 AS on_page,
              (paid OR closed) AND subject_wallet = ANY($4::text[]) AND rewarded_at BETWEEN $5::timestamptz AND $6::timestamptz AS last_30,
              rewarded_at >= $7::timestamptz AS last_7
         FROM rewarded
     )
     SELECT marked.*,
            CASE WHEN jsonb_typeof(event.payload_json) = 'object'
              THEN event.payload_json - ARRAY['task_history', 'reward_forensics'] END AS payload
       FROM marked
       LEFT JOIN task_events event ON event.id = marked.event_id
      WHERE on_page OR last_30
      ORDER BY marked.updated_at DESC, marked.task_id DESC`,
    [accountId, walletAddress, limit, wallets.map((wallet) => wallet.address), daysAgo(30), now.toISOString(), daysAgo(7)]
  );
  for (const row of rows) row.result = resultOf(row);
  const last30 = rows.filter((row) => row.last_30);
  return {
    results: rows.filter((row) => row.on_page).map((row) => row.result),
    summary: {
      last7Days: summaryOf(last30.filter((row) => row.last_7), walletAddress),
      last30Days: summaryOf(last30, walletAddress),
    },
  };
}

// The same for an agent, beside the reward list it already gets. If the results cannot be read, that list still arrives.
// It holds rows of the newest 200 tasks, and the newest 200 results cover every rewarded one of them, whatever its limit.
export async function withRewardedResults(rewards, { accountId, walletAddress }) {
  try {
    const { results, summary } = await rewardedResults({ accountId, walletAddress });
    const byTask = new Map(results.map((result) => [result.taskId, result]));
    return { rewards: rewards.map((reward) => ({ ...reward, result: byTask.get(reward.taskId) })), summary };
  } catch (error) {
    console.warn("rewarded_results_read_failed", { message: error?.message });
    return { rewards, summary: null, notice: "Scores and totals could not be loaded. Try again." };
  }
}
