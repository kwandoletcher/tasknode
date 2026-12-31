import { useMemo } from "react";
import { contextBodyText } from "../../../shared/context-line-map.js";
import { contextBodyToHtml, formatContextTimestamp } from "./context-view-state.js";

const linesOf = (body) => contextBodyText(contextBodyToHtml(body)).split("\n");

// Lines the other text does not have are marked.
function TextPane({ label, title, lines, others }) {
  const known = new Set(others.map((line) => line.trim()));
  return (
    <section className="ctx-conflict-pane" aria-label={label}>
      <header>
        <strong>{label}</strong>
        <span>{title}</span>
      </header>
      <div className="ctx-conflict-text">
        {lines.map((line, index) => (
          line.trim() && !known.has(line.trim())
            ? <mark key={index}>{line}</mark>
            : <span key={index}>{line || " "}</span>
        ))}
      </div>
    </section>
  );
}

// Shown after a refused save or publish. Both texts stay until the member chooses one.
export function ContextConflict({ html, onChoose, saving = false, stored, title }) {
  const mine = useMemo(() => linesOf(html), [html]);
  const theirs = useMemo(() => linesOf(stored.body || ""), [stored.body]);
  return (
    <section aria-label="Two texts to choose from" className="ctx-conflict" role="alert">
      <p>
        <strong>Your Context document was changed somewhere else after this page read it.</strong>{" "}
        Nothing was overwritten. Choose which text to keep. To keep parts of both, copy them into the editor below first,
        then keep the text on this page.
      </p>
      <div className="ctx-conflict-panes">
        <TextPane label="On this page" lines={mine} others={theirs} title={title} />
        <TextPane label={`Stored, ${formatContextTimestamp(stored.updatedAt)}`} lines={theirs} others={mine} title={stored.title} />
      </div>
      <div className="ctx-conflict-actions">
        <button className="ctx-ghost ctx-ghost-accent" disabled={saving} onClick={() => onChoose(true)} type="button">
          Keep the text on this page
        </button>
        <button className="ctx-ghost" disabled={saving} onClick={() => onChoose(false)} type="button">
          Use the stored text
        </button>
      </div>
    </section>
  );
}
