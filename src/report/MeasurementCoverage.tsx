import type { MeasurementCoverage as Row, MeasurementStatus } from "../api/client.ts";

const STATUS_LABEL: Record<MeasurementStatus, string> = {
  measured: "Measured",
  approximate: "Estimate",
  unavailable: "Not measured",
};

/** Grade tokens double as the status palette, so this follows every theme and the
 *  colour-blind palette with no colours of its own. */
const STATUS_STYLE: Record<MeasurementStatus, { color: string; background: string }> = {
  measured: { color: "var(--grade-green-on)", background: "var(--grade-green-container)" },
  approximate: { color: "var(--grade-yellow-on)", background: "var(--grade-yellow-container)" },
  unavailable: { color: "var(--grade-missing-on)", background: "var(--grade-missing-container)" },
};

/**
 * "What this report measured" — one row per measurement, each saying whether the
 * figure is a real measurement, an estimate, or something the browser did not measure
 * at all (and why). A report that prints a number is making a claim; this is where it
 * says how strong each claim is, so a missing measurement can never pass for a good one.
 */
export function MeasurementCoverage({ rows }: { rows: Row[] | undefined }) {
  if (!rows || rows.length === 0) return null;
  return (
    <details className="note-list-details" data-testid="measurement-coverage" open>
      <summary>What this report measured</summary>
      <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gap: 8 }}>
        {rows.map((r) => (
          <li
            key={r.key}
            data-status={r.status}
            style={{ display: "flex", gap: 10, alignItems: "flex-start" }}
          >
            <span
              style={{
                ...STATUS_STYLE[r.status],
                flex: "0 0 auto",
                minWidth: 92,
                textAlign: "center",
                padding: "2px 8px",
                borderRadius: 999,
                fontSize: "0.75rem",
                fontWeight: 600,
              }}
            >
              {STATUS_LABEL[r.status]}
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <strong style={{ fontSize: "0.85rem" }}>{r.label}</strong>
              <span className="hint" style={{ display: "block", margin: 0 }}>
                {r.detail}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
