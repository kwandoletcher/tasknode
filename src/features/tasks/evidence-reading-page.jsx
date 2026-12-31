import "../../styles-theme.css";
import "../../styles-workspace.css";
import { createRoot } from "react-dom/client";
import { TaskDetailModal } from "./TaskDetailModal.jsx";

// The real task window on the answers of the real route, for evidence-reading-browser.mjs.
const { task, account, wallet } = document.body.dataset;
createRoot(document.getElementById("root")).render(
  <TaskDetailModal accountId={account} linkedWalletAddress={wallet} onClose={() => {}} task={{ taskId: task, title: "Report the test result" }} />
);
