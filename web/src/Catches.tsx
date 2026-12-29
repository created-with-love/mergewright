import type { Catch } from "../../src/core/catches.js";

type Props = { catches: Catch[]; final: boolean; onShow: (runId: string) => void };

/** What the gates stopped on this task. Each entry opens the run that is the evidence for it. */
export function Catches({ catches, final, onShow }: Props) {
  if (catches.length === 0) {
    return <p>{final ? "The gates caught nothing on this task." : "Nothing caught so far."}</p>;
  }
  return (
    <div>
      <p>{catches.length === 1 ? "1 problem" : `${catches.length} problems`} caught by the gates</p>
      <ul className="catches">
        {catches.map((c, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: one review can repeat a title
          <li key={`${c.runId}${i}`}>
            <button type="button" className="link" onClick={() => onShow(c.runId)}>
              {c.gate === "check"
                ? `Checks, attempt ${c.attempt}: ${c.title} failed`
                : `Review, attempt ${c.attempt}: ${c.title}`}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
