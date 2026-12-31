// The version rule of the Context document, shared by the database save, the file store, the page, Refine and agents.
export const CONTEXT_REVISION_CONFLICT = "context_revision_conflict";

export function contextRevisionGiven(value) {
  return Number.isInteger(value) && value >= 0;
}

export function contextRevisionIsStale(expected, current) {
  return contextRevisionGiven(expected) && expected !== Number(current || 0);
}

export function contextRevisionConflict() {
  return {
    ok: false,
    status: 409,
    error: CONTEXT_REVISION_CONFLICT,
    message: "Your Context document has newer text than this one. Nothing was saved.",
  };
}
