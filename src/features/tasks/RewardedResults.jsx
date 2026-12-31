import { useEffect, useState } from "react";
import { requestJson } from "../../api.js";
import { TaskRow } from "./TaskRow.jsx";

const taskKey = (task) => task.taskId || task.fullId || task.id;
const plural = (count, one, many) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

// Tasks restored from the old site were imported without scores. A row that is still pending, or newer than the last
// read, has no result and gets nothing.
const resultFor = (task, byTask) => (task.legacyReadOnly ? { scores: "not_recorded" } : byTask.get(taskKey(task)));

function RowResult({ result }) {
  const { badgeLimit, belowOffer, completion, evidenceQuality, offeredPft, paidPft, scores, whatToFix } = result;
  const review = {
    board_decided: "Decided by the board, not scored",
    not_recorded: "No scores recorded",
    recorded: `Evidence quality ${evidenceQuality ?? "not recorded"} · Completion ${completion ?? "not recorded"}`,
  }[scores];
  return (
    <div className="task-result">
      <p>
        {belowOffer && <><strong>{paidPft.toLocaleString()} of {offeredPft.toLocaleString()} PFT</strong>{badgeLimit && " (your badge limit)"} · </>}
        {review}
      </p>
      {whatToFix && <p><strong>What to fix:</strong> {whatToFix}</p>}
    </div>
  );
}

function Summary({ last7Days, last30Days }) {
  const rows = [
    ["Paid tasks", "paidTasks"],
    ["PFT paid", "paidPft"],
    ["Average evidence quality", "averageEvidenceQuality"],
    ["Average completion", "averageCompletion"],
    ["Paid below offer", "paidBelowOffer"],
    ["Closed without pay", "closedWithoutPay"],
  ];
  const { onOtherWallets, tasksWithoutScores } = last30Days;
  return (
    <div className="paid-summary">
      <table aria-label="Your paid tasks">
        <thead><tr><td /><th scope="col">Last 7 days</th><th scope="col">Last 30 days</th></tr></thead>
        <tbody>
          {rows.map(([label, key]) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              {[last7Days, last30Days].map((totals, index) => <td key={index}>{totals[key]?.toLocaleString() ?? "No scores"}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {onOtherWallets > 0 && <p>The last 30 days include {plural(onOtherWallets, "task", "tasks")} on your other wallets or network, not listed below.</p>}
      {tasksWithoutScores > 0 && <p>{plural(tasksWithoutScores, "paid task has", "paid tasks have")} no scores and {tasksWithoutScores === 1 ? "is" : "are"} left out of the averages.</p>}
    </div>
  );
}

function Results({ children, onSelectTask, state }) {
  const tasks = state.rewarded;
  const [answer, setAnswer] = useState(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState("all");
  const paidTasks = tasks.filter((task) => task.statusKey === "rewarded").map(taskKey).sort().join();

  // Read when the tab opens and when another task is paid, not on every refresh of the list.
  useEffect(() => {
    let current = true;
    requestJson("/api/tasks/results").catch(() => null).then((response) => {
      if (!current) return;
      const loaded = Boolean(response?.ok && response.body?.summary);
      setFailed(!loaded);
      if (loaded) setAnswer(response.body);
    });
    return () => { current = false; };
  }, [paidTasks]);

  const failure = answer ? "The latest scores and totals could not be loaded. These may be out of date." : "Scores and totals could not be loaded. Your tasks are listed as usual.";
  const note = failed ? failure : answer ? "" : "Loading scores and totals…";
  const status = tasks.length > 0 && note && <p className="paid-note" role="status">{note}</p>;
  if (!answer) return <>{status}{children}</>;

  const byTask = new Map(answer.results.map((result) => [result.taskId, result]));
  const all = tasks.map((task) => ({ task, result: resultFor(task, byTask) }));
  const below = all.filter(({ result }) => result?.belowOffer);
  const evidence = ({ result }) => result?.evidenceQuality ?? Infinity;
  const views = [
    ["all", "All", all],
    ["below", `Below offer or unpaid (${below.length})`, below],
    // Rows without a score keep their order, at the end.
    ["evidence", "Lowest evidence first", [...all].sort((left, right) => (evidence(left) === evidence(right) ? 0 : evidence(left) - evidence(right)))],
  ];
  const [shown, , rows] = views.find(([key, , list]) => key === view && list.length) || views[0];
  const { last7Days, last30Days } = answer.summary;
  return (
    <>
      {status}
      {(tasks.length > 0 || last30Days.paidTasks + last30Days.closedWithoutPay > 0) && <Summary last7Days={last7Days} last30Days={last30Days} />}
      {rows.length > 0 ? (
        <>
          <div aria-label="Rows to show" className="paid-views" role="group">
            {views.map(([key, label, list]) => (
              <button aria-pressed={key === shown} className={key === shown ? "dark-pill" : "light-pill"} disabled={!list.length} key={key} onClick={() => setView(key)} type="button">{label}</button>
            ))}
          </div>
          <div className="task-list task-entry-list">
            {rows.map(({ result, task }, index) => (
              <div key={taskKey(task)}>
                <TaskRow isFirst={index === 0} onClick={() => onSelectTask(task)} task={task} />
                {result && <RowResult result={result} />}
              </div>
            ))}
          </div>
        </>
      ) : children}
    </>
  );
}

// The Rewarded tab with what each task was offered, paid and scored. `children` is the plain list, shown until the
// results arrive and when they cannot be read. Another account or another network starts empty.
export default function RewardedResults({ accountId, ...props }) {
  return <Results key={`${accountId} ${props.state.sync?.walletAddress}`} {...props} />;
}
