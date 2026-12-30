import "../../styles-theme.css";
import "../../styles-workspace.css";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { requestJson } from "../../api.js";
import { EMPTY_TASKS } from "../../app/app-shell-shared.jsx";
import { TasksView } from "./TasksView.jsx";

// The real task page on the answers of the real route. `window.show(member)` signs another member in,
// `window.refresh()` does what the app's own polling does.
function Page() {
  const [state, setState] = useState({ member: null, tasks: EMPTY_TASKS });
  useEffect(() => {
    const read = async (member) => {
      const { body } = await requestJson("/api/tasks", { headers: { "x-member": member.accountId } });
      setState({ member, tasks: body });
    };
    window.show = (member) => { window.member = member; return read(member); };
    window.refresh = () => read(window.member);
    window.ready = true;
  }, []);
  if (!state.member) return null;
  return <TasksView accountId={state.member.accountId} linkedWalletAddress={state.member.wallet} onRequestSettled={() => {}} onSelectTask={() => {}} tasks={state.tasks} />;
}

createRoot(document.getElementById("root")).render(<Page />);
