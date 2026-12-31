import {
  applyContextEditProposal,
  rejectContextEditProposal,
} from "./context-edit-chat.js";
import { contextRevisionConflict, contextRevisionIsStale } from "./context-revision.js";
import { getContextDocument } from "./repositories/context.js";

function body(status, payload = {}) {
  return {
    status,
    body: {
      ok: status >= 200 && status < 300,
      ...payload,
    },
  };
}

export async function contextEditProposalAction({ action = "", method = "POST", proposalId = "", session = null } = {}) {
  if (method !== "POST") {
    return body(405, {
      error: "context_edit_method_not_allowed",
      message: "Context edit proposal actions require POST.",
    });
  }
  if (!session?.accountId) {
    return body(401, {
      error: "context_login_required",
      message: "Sign in before applying context edits.",
    });
  }
  if (action !== "apply" && action !== "reject") {
    return body(404, {
      error: "context_edit_action_not_found",
      message: "Unknown context edit proposal action.",
    });
  }

  try {
    const result = action === "reject"
      ? await rejectContextEditProposal({ accountId: session.accountId, proposalId })
      : await applyContextEditProposal({ accountId: session.accountId, proposalId });
    return body(200, {
      action: action === "reject" ? "context_edit_reject" : "context_edit_apply",
      message: action === "reject" ? "Context edit rejected." : "Context updated.",
      ...result,
    });
  } catch (error) {
    const status = error?.status || 500;
    return body(status, {
      error: error?.message || "context_edit_action_failed",
      message: error?.userMessage || "Context edit action failed.",
      actionRequired: status === 409
        ? "Regenerate the edit against the latest context document."
        : "Retry the action or reload the current context document.",
    });
  }
}

// The member's own Context document as the database holds it now. The copy in the app state can be older, because each
// web server keeps its own. With ?revision=N a newer text is answered with the refusal a save from version N would get,
// and nothing is stored: the page asks this before it publishes.
export async function handleContextDocumentRoute({ json, req, res, session, url }) {
  const reads = url.pathname === "/api/context/document";
  // The page names the account its text belongs to. Another tab can have switched the browser to another one since.
  const owner = req.headers["x-tasknode-account"];
  if ((reads || url.pathname === "/api/context/edit/save") && owner && session?.accountId && owner !== session.accountId) {
    json(res, 409, {
      ok: false,
      error: "context_account_changed",
      message: "This browser is signed in to another account now. Nothing was saved. Copy your text and reload the page.",
    });
    return true;
  }
  if (!reads) return false;
  const document = await getContextDocument({ accountId: session.accountId });
  const asked = url.searchParams.get("revision");
  const conflict = Boolean(asked) && contextRevisionIsStale(Number(asked), document.revision);
  json(res, conflict ? 409 : 200, { ...(conflict ? contextRevisionConflict() : { ok: true }), document }, { "cache-control": "private, no-store" });
  return true;
}
