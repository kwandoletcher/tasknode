import "../../styles.css";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { requestJson } from "../../api.js";
import { TasksView } from "./TasksView.jsx";

// The real task page on the answers of the real routes. `window.show(member)` signs a member in, `window.refresh()` does
// what the app's own polling does, `window.opened` is the task the member opened last.
function Page() {
  const [state, setState] = useState(null);
  useEffect(() => {
    const read = async (member) => {
      window.member = member;
      const { body } = await requestJson("/api/tasks");
      setState({ member, tasks: body });
    };
    window.show = async (member) => { await requestJson(`/sign-in?${member.name}`); return read(member); };
    window.refresh = () => read(window.member);
    window.ready = true;
  }, []);
  if (!state) return null;
  return <TasksView accountId={state.member.accountId} linkedWalletAddress={state.member.wallet} onRequestSettled={() => {}} onSelectTask={(task) => { window.opened = task.taskId; }} tasks={state.tasks} />;
}

createRoot(document.getElementById("root")).render(<Page />);
