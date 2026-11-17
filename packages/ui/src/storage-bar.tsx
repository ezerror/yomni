import type { CSSProperties } from "react";

export interface StorageBarSegment {
  id: string;
  label: string;
  value: number;
  formattedValue: string;
  color: string;
}

/** A segmented proportion bar with a text legend, including zero-valued segments. */
export function StorageBar({
  segments,
  label,
}: {
  segments: readonly StorageBarSegment[];
  label: string;
}) {
  const total = segments.reduce(
    (sum, item) => sum + Math.max(0, item.value),
    0,
  );
  return (
    <div className="yomni-storage-bar">
      <div className="yomni-storage-bar-track" role="img" aria-label={label}>
        {segments
          .filter((item) => item.value > 0)
          .map((item) => (
            <span
              key={item.id}
              className="yomni-storage-bar-segment"
              style={
                {
                  width: `${total ? (item.value / total) * 100 : 0}%`,
                  background: item.color,
                } as CSSProperties
              }
            />
          ))}
      </div>
      <ul className="yomni-storage-bar-legend">
        {segments.map((item) => (
          <li key={item.id}>
            <span className="yomni-storage-bar-label">
              <span
                aria-hidden="true"
                className="yomni-storage-bar-dot"
                style={{ background: item.color }}
              />
              {item.label}
            </span>
            <span className="yomni-storage-bar-value">{item.formattedValue}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
