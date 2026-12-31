import "./evidence-reading.css";

const STATES = { opened: "Opened", cut: "Opened, cut", failed: "Not opened", claimed: "Claim" };
const STAGES = { submission: "Submission", answer: "Answer" };
const count = (value) => Number(value || 0).toLocaleString("en-US");

// How the reviewer read each piece of the member's evidence. Undefined: this kind of task keeps no list.
// Null: the review is from before lists were kept.
export default function EvidenceReading({ reading }) {
  if (reading === undefined) return null;
  return (
    <div className="evidence-reading">
      <span>How your evidence was read</span>
      {reading ? (
        <ol>
          {reading.items.map((item) => (
            <li key={`${item.stage}-${item.item}`}>
              <div>
                <strong className={`is-${item.state}`}>{STATES[item.state] || item.state}</strong>
                <em>{STAGES[item.stage] || item.stage}, item {item.item}</em>
                {item.state === "cut" && <em>{count(item.charactersRead)} of {item.totalIsMinimum ? "at least " : ""}{count(item.charactersTotal)} characters</em>}
              </div>
              {item.address && <code>{item.address}</code>}
              <p>{item.note}</p>
            </li>
          ))}
        </ol>
      ) : <p>Not recorded for this review.</p>}
    </div>
  );
}
