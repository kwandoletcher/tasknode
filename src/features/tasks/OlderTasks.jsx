import { useState } from "react";
import { requestJson } from "../../api.js";
import { TaskRow } from "./TaskRow.jsx";

const taskKey = (task = {}) => String(task.taskId || task.fullId || task.id || "");
const restoredFromOldSite = (task) => taskKey(task).startsWith("legacy_pftasks_task_");

// The live list wins over a stored copy of the same task. Tasks restored from the old site stay last.
export function withOlderTasks(current = [], stored = []) {
  const seen = new Set(current.map(taskKey));
  return [
    ...current.filter((task) => !restoredFromOldSite(task)),
    ...stored.filter((task) => !seen.has(taskKey(task))),
    ...current.filter(restoredFromOldSite),
  ];
}

// The refused or rewarded list of a member whose closed tasks go back further than the first page.
// Loaded only for them. Older pages live here and not in the shared app state, which every refresh
// replaces. The parent's key is the active wallet, which belongs to one account and one network, so a switch starts empty.
export default function OlderTasks({ current, older, onSelectTask, tab }) {
  const [tabs, setTabs] = useState({});
  const page = tabs[tab] || {};
  const cursor = page.tasks ? page.cursor : older[tab] > 0 ? older.cursor : null;
  const tasks = withOlderTasks(current, page.tasks);

  const load = async () => {
    const put = (change) => setTabs((now) => ({ ...now, [tab]: { ...now[tab], ...change } }));
    put({ loading: true, error: "" });
    const result = await requestJson(`/api/tasks?tab=${tab}&cursor=${encodeURIComponent(cursor)}`).catch(() => null);
    if (!result?.ok) { put({ loading: false, error: "Older tasks did not load. Try again." }); return; }
    // The rows on screen are kept too: new tasks push the oldest of them out of the next refresh.
    put({ loading: false, cursor: result.body.nextCursor, tasks: [...tasks.filter((task) => !restoredFromOldSite(task) && !task.clientActionPending), ...result.body.tasks] });
  };

  return (
    <>
      {tasks.length > 0 && (
        <div className="task-list task-entry-list">
          {tasks.map((task, index) => <TaskRow isFirst={index === 0} key={taskKey(task)} onClick={() => onSelectTask(task)} task={task} />)}
        </div>
      )}
      {cursor && (
        <div className="tasks-older">
          <button className="light-pill" disabled={page.loading} onClick={load} type="button">
            {page.loading ? "Loading older tasks…" : "Show older tasks"}
          </button>
          <span>{tasks.length.toLocaleString()} of {(current.length + older[tab]).toLocaleString()} shown</span>
          {page.error && <span role="alert">{page.error}</span>}
        </div>
      )}
    </>
  );
}
