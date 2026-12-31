import "../../styles-theme.css";
import "../../styles-workspace.css";
import { createRoot } from "react-dom/client";
import { HiveGroupChat } from "./HiveGroupChat.jsx";
import { HiveView } from "./HiveView.jsx";

// The real Hive pages on the answers of the real routes, for hive-history-browser.mjs.
const nothing = () => {};
createRoot(document.getElementById("root")).render(window.location.pathname === "/boards"
  ? <HiveView onOpenChat={nothing} />
  : <HiveGroupChat accountId={document.body.dataset.account} navigateToView={nothing} onLoginRequired={nothing} onOpenMessages={nothing} onUnreadChange={nothing} onWalletUnlock={nothing} walletSecret={null} />);
