// One member's task list for one wallet: the newest rows, every open task however old,
// totals over all rows, and older closed tasks one page at a time.
// Keeping older open tasks beside the window follows citadelculture's pull request #314.
import { query } from "../db/pool.js";
import { TASK_STATUS, normalizeTaskStatus, taskIsTerminal, taskStatusTab } from "../../shared/task-lifecycle.js";
import { countTaskProjectionRows, emptyTaskCounts } from "./task-projection-contract.js";

export const TASK_LIST_WINDOW = 200;
export const OLDER_TASK_PAGE = 100;

// reward_decided shows under Rewarded but still changes, so it counts as open here.
const closedStatuses = Object.values(TASK_STATUS).filter(taskIsTerminal);
const statusesInTab = (tab, statuses) => statuses.filter((status) => taskStatusTab(status) === tab);
const pagedTabs = ["refused", "rewarded"];

// The time travels as database text: a JavaScript date would drop its microseconds.
// The wallet travels too: the account may have switched networks since the first page was read.
const encodeCursor = (row) => Buffer.from(JSON.stringify({ at: row.cursor_updated_at, id: row.task_id, wallet: row.subject_wallet })).toString("base64url");

function badRequest(message, code) {
  return Object.assign(new Error(message), { status: 400, code });
}

function decodeCursor(cursor, walletAddress) {
  try {
    const { at, id, wallet } = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
    if (wallet !== walletAddress || !Number.isFinite(Date.parse(at))) throw new Error("invalid");
    if (typeof id !== "string" || !id || id.length > 240 || id.includes("\0") || typeof at !== "string" || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d)?$/.test(at)) throw new Error("invalid");
    return { at, id };
  } catch {
    throw badRequest("Task page cursor is invalid.", "task_cursor_invalid");
  }
}

function tabTotals(byStatus = {}) {
  const totals = emptyTaskCounts();
  for (const [status, count] of Object.entries(byStatus || {})) totals[taskStatusTab(normalizeTaskStatus(status))] += Number(count);
  return totals;
}

export async function readTaskWindow({ accountId = "", walletAddress = "", limit = TASK_LIST_WINDOW } = {}) {
  // One statement, so the rows and the totals describe the same moment.
  const result = await query(
    `
      WITH mine AS NOT MATERIALIZED (
        SELECT * FROM task_projections
        WHERE subject_wallet = $1 AND ($2::text = '' OR account_id = $2)
      ), newest AS (
        SELECT task_id AS newest_id FROM mine ORDER BY updated_at DESC, task_id DESC LIMIT $3
      ), totals AS (
        SELECT jsonb_object_agg(status, tasks) AS by_status
        FROM (SELECT status, count(*) AS tasks FROM mine GROUP BY status) counted
      )
      SELECT mine.*, mine.updated_at::text AS cursor_updated_at, newest_id IS NOT NULL AS in_window, by_status
      FROM mine LEFT JOIN newest ON newest_id = task_id CROSS JOIN totals
      WHERE newest_id IS NOT NULL OR status <> ALL($4::text[])
      ORDER BY updated_at DESC, task_id DESC
    `,
    [walletAddress, accountId || "", limit, closedStatuses]
  );
  const counts = tabTotals(result.rows[0]?.by_status);
  const loaded = countTaskProjectionRows(result.rows);
  const older = { refused: counts.refused - loaded.refused, rewarded: counts.rewarded - loaded.rewarded };
  const edge = result.rows.findLast((row) => row.in_window);
  return {
    rows: result.rows.map(({ cursor_updated_at: _at, in_window: _inWindow, by_status: _byStatus, ...row }) => row),
    counts,
    // total counts the loaded rows and the older ones together.
    older: older.refused + older.rewarded > 0
      ? { ...older, total: result.rows.length + older.refused + older.rewarded, cursor: encodeCursor(edge) }
      : null,
  };
}

export async function readOlderTasks({ accountId = "", walletAddress = "", tab = "", cursor = "", limit = OLDER_TASK_PAGE } = {}) {
  if (!pagedTabs.includes(tab)) throw badRequest("Only refused and rewarded tasks have older pages. Open tasks are always listed in full.", "task_tab_not_paged");
  const after = decodeCursor(cursor, walletAddress);
  const result = await query(
    `
      SELECT *, updated_at::text AS cursor_updated_at
      FROM task_projections
      WHERE subject_wallet = $1
        AND ($2::text = '' OR account_id = $2)
        AND status = ANY($3::text[])
        AND (updated_at, task_id) < ($4::timestamptz, $5::text)
      ORDER BY updated_at DESC, task_id DESC
      LIMIT $6
    `,
    [walletAddress, accountId || "", statusesInTab(tab, closedStatuses), after.at, after.id, limit + 1]
  );
  const page = result.rows.slice(0, limit);
  return {
    nextCursor: result.rows.length > limit ? encodeCursor(page.at(-1)) : null,
    rows: page.map(({ cursor_updated_at: _at, ...row }) => row),
  };
}

export async function readNewestInTab({ accountId = "", walletAddress = "", tab = "rewarded", limit = 10 } = {}) {
  const result = await query(
    `
      SELECT * FROM task_projections
      WHERE subject_wallet = $1 AND ($2::text = '' OR account_id = $2) AND status = ANY($3::text[])
      ORDER BY updated_at DESC, task_id DESC
      LIMIT $4
    `,
    [walletAddress, accountId || "", statusesInTab(tab, Object.values(TASK_STATUS)), limit]
  );
  return result.rows;
}
