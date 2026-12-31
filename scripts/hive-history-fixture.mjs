// Made-up Hive history for the two Hive history checks: a room with 335 messages and boards that were archived.
// Rows go in by SQL, so the same file runs on any version of the readers.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { query } from "../server/db/pool.js";
import { getOrCreateProviderAccount } from "../server/repositories/accounts.js";
import { ensureHiveGroupChannel } from "../server/repositories/hive-group.js";

process.env.NODE_ENV = "test"; // allows the closed local relay address below
process.env.TASKNODE_HIVE_NOSTR_SECRET_KEY ||= randomBytes(32).toString("hex");
export const run = randomUUID().slice(0, 8);
export const ROOM_SIZE = 335;
export const LATE_POST = 300;
const START = Date.parse("2026-12-05T08:00:00Z") / 1000;
const STEP = Math.floor((25 * 86_400) / ROOM_SIZE);
const hex = (text) => createHash("sha256").update(`${run}:${text}`).digest("hex");

// Message n of a room. Sequences rise with gaps, as on the live site. One post reached the relays weeks late,
// so its sequence is new and its date is old.
export function message(room, n, { state = "delivered", accountId = "" } = {}) {
  const at = START + (n === LATE_POST ? 1 : n) * STEP;
  const author = { pubkey: hex(`author ${n % 7}`), handle: `made-up-${n % 7}`, displayName: "", nip05: "", ...(accountId ? { accountId } : {}) };
  const id = hex(`${room} ${n}`);
  return {
    id, room, accountId, author, state, at, sequence: state === "delivered" ? 1_000 + n * 27 + (room === "main" ? 0 : 13) : null,
    event: { id, kind: 1, pubkey: author.pubkey, created_at: at, content: `${room} message ${n}`, tags: [["e", hex(`root ${room}`), "", "root"]], sig: "0".repeat(128) },
  };
}

export async function insertMessages(channelIds, messages) {
  await query(
    `INSERT INTO hive_group_messages (id, channel_id, sequence, account_id, author_pubkey, author_json, event_json, delivery_state, next_publish_at, created_at)
     SELECT item->>'id', $2::jsonb->>(item->>'room'), (item->>'sequence')::bigint, item->>'accountId', item->'author'->>'pubkey', item->'author', item->'event',
            item->>'state', now() + interval '1 day', to_timestamp((item->>'at')::bigint)
     FROM jsonb_array_elements($1::jsonb) item`,
    [JSON.stringify(messages), JSON.stringify(channelIds)]
  );
}

export const several = (room, from, to) => Array.from({ length: to - from + 1 }, (_, index) => message(room, from + index));

// The main room, and a small second room. No relay is contacted: the only address is a closed local port.
export async function seedRooms(count = ROOM_SIZE) {
  const main = await ensureHiveGroupChannel();
  const channelIds = { main: main.id, side: `gov-${run}` };
  await query("DELETE FROM hive_group_messages WHERE channel_id=$1", [main.id]);
  await query("UPDATE hive_group_channels SET relays='[\"ws://127.0.0.1:9\"]'::jsonb, published_at=now() WHERE id=$1", [main.id]);
  await query(
    `INSERT INTO hive_group_channels SELECT (jsonb_populate_record(channel, jsonb_build_object('id', $2::text, 'title', 'Side room'))).*
     FROM hive_group_channels channel WHERE id=$1`, [main.id, channelIds.side]
  );
  await insertMessages(channelIds, [...several("main", 1, count), ...several("side", 1, 5)]);
  return channelIds;
}

export async function signUp(label) {
  const username = `hive_history_${label}_${run}`;
  const account = await getOrCreateProviderAccount({ provider: "github", providerUserId: `gh_${username}`, username, displayName: username });
  return account.id || account.accountId;
}

// Three operators did these tasks. Two were paid, one refused an offer. A fourth person is listed on the board only.
// A fifth was taken off the board, and one board row still names an old wallet. Neither is an operator.
const WORK = [
  ["rewarded", "One", 100, 100], ["rewarded", "One", 250.5, 300], ["rewarded", "Two", 40, 40],
  ["refused", "Three", 0, 999], ["cancelled", "Two", 0, 500], ["accepted", "One", 0, 70],
];
export const BOARDS = {
  archived: { status: "archived", metadata: { archived_at: "2026-11-01T00:00:00Z" }, work: WORK, listed: "Four" },
  locked: { status: "active", metadata: { archive_lock_source: "made-up", archive_lock_applied_at: "2026-11-02T00:00:00Z" }, work: [WORK[0], WORK[3]] },
  listedOnly: { status: "archived", metadata: { archived_at: "2026-11-03T00:00:00Z" }, work: [], listed: "Four" },
  hidden: { status: "archived", metadata: { hive_hidden: true }, work: WORK },
  active: { status: "active", metadata: {}, work: WORK, listed: "Four" },
};
export const boardId = (name) => `history_${name}_${run}`;

export async function seedBoards() {
  for (const [name, board] of Object.entries(BOARDS)) {
    await query(
      `INSERT INTO network_projects (id, type, title, summary, status, priority, metadata_json)
       VALUES ($1, 'protocol_development', $2, 'Made up for a test.', $3, 1, $4::jsonb)`,
      [boardId(name), `Made-up ${name} board`, board.status, JSON.stringify(board.metadata)]
    );
    if (board.listed) await query("INSERT INTO network_project_contributors (project_id, wallet_address, status) VALUES ($1, $2, 'active'), ($1, $3, 'archived')",
      [boardId(name), `rHistory${board.listed}${run}`, `rHistoryFive${run}`]);
    for (const [index, [status, who, paid, offer]] of board.work.entries()) {
      const taskId = `task_${run}_${name}_${index}`, wallet = `rHistory${who}${run}`;
      await query(
        `INSERT INTO task_projections (task_id, account_id, subject_wallet, status, title, task_kind, reward_offer_pft, reward_actual_pft, source, updated_at)
         VALUES ($1, '', $2, $3, $4, 'network', $5, $6, 'direct_write', now())`,
        [taskId, wallet, status, `Made-up task ${index}`, offer, paid]
      );
      await query("INSERT INTO network_project_task_refs (id, project_id, task_id, title, state, assignee_wallet, reward_pft) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [`ref_${taskId}`, boardId(name), taskId, `Made-up task ${index}`, status, index === 2 ? `rHistoryOld${run}` : wallet, offer]);
    }
  }
}

export async function removeAll(channelIds) {
  await query("DELETE FROM hive_group_messages WHERE channel_id=ANY($1)", [Object.values(channelIds)]);
  await query("DELETE FROM hive_group_channels WHERE id=$1", [channelIds.side]);
  await query("DELETE FROM network_projects WHERE id LIKE $1", [`history\\_%\\_${run}`]);
  await query("DELETE FROM task_projections WHERE task_id LIKE $1", [`task\\_${run}\\_%`]);
}
