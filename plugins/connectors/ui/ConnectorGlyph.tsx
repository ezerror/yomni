import type { ReactNode } from "react";

// Drawn on the same 24-unit grid. The secondary planes share a theme-derived
// ink so the silhouettes work in both monochrome and tinted settings cards.
const marks: Record<string, ReactNode> = {
  bot: (
    <>
      <path className="plane" d="M12 1.5 21.5 7v10L12 22.5 2.5 17V7z" />
      <path d="M12 1.5 21.5 7v10L12 22.5 2.5 17V7z" />
      <path
        className="solid"
        d="M12 5.2c.95 4.36 2.34 5.75 6.7 6.8-4.36.95-5.75 2.34-6.7 6.8-1.05-4.46-2.44-5.85-6.8-6.8 4.36-1.05 5.75-2.44 6.8-6.8Z"
      />
    </>
  ),
  user: (
    <>
      <path className="plane" d="M2 20c0-7 9-9 13-3l1 3z" />
      <circle cx="8.5" cy="8" r="4.25" />
      <path d="M2 20c0-3.6 3-6 6.5-6s6.5 2.4 6.5 6zM15.5 4.5a3.75 3.75 0 0 1 0 7.5m1 2c3 0 5.5 2.5 5.5 6h-3.5" />
    </>
  ),
  compass: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path className="plane" d="m6.5 17.5 3-8 5 5z" />
      <path className="solid" d="M9.5 9.5 18 6l-3.5 8.5z" />
      <path d="m9.5 9.5-3 8 8-3" />
    </>
  ),
  monitor: (
    <>
      <path className="plane" d="M2 13h8l2 4H3z" />
      <path d="M11 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16q2 0 2 2v6M8 21h4m-2-4v4" />
      <path
        className="solid"
        d="m12 9.2 10.7 5.1-4.3 1.4 3.3 4-1.9 1.6-3.2-4.1-2.3 3.8z"
      />
    </>
  ),
  blocks: (
    <>
      <rect x="2.5" y="3" width="7.5" height="7.5" rx="1.7" />
      <rect
        className="plane"
        x="2.5"
        y="14"
        width="7.5"
        height="7.5"
        rx="1.7"
      />
      <rect x="14" y="14" width="7.5" height="7.5" rx="1.7" />
      <path className="solid" d="m17.8 1 5.2 5.2-5.2 5.3-5.3-5.3z" />
    </>
  ),
  folder: (
    <>
      <path className="plane" d="M2 10h8l2-2h10l-2.5 12H2z" />
      <path d="M2 18.5V5.2Q2 3.5 4 3.5h5l2 2h7q2 0 2 2M2 18.5Q2 20 4 20h14.2q1.5 0 1.9-1.6l2.1-8Q22.5 9 21 9H7q-1.5 0-2 1.4z" />
    </>
  ),
  message: (
    <>
      <path className="plane" d="M8 15q1 4 6 4h2l4 3v-4q3-2 2-6-1-3-4-3z" />
      <path d="M3 18v-5a6.5 6.5 0 0 1 5-10.5h3a6.5 6.5 0 0 1 0 13H7zM20.5 10q3.5 4-.5 8v3.5L16 19h-3" />
      <path d="M6 7.5h7M6 11h4" />
    </>
  ),
  book: (
    <>
      <path className="plane" d="M12 6Q17 3 22 4v15q-5-1-10 2z" />
      <path d="M2 4q5-1 10 2 5-3 10-2v15q-5-1-10 2-5-3-10-2zM12 6v15" />
      <path className="solid" d="M15 5l4-1v9l-2-1.6L15 13z" />
    </>
  ),
  brain: (
    <>
      <path d="M5 19A10 10 0 1 1 22 12M9 22a10 10 0 0 0 12.2-6M5.5 12a6.5 6.5 0 1 1 6.5 6.5M5.5 15.5a7 7 0 0 0 3 3" />
      <path className="solid" d="M9 12a3 3 0 1 1 6 0 3 3 0 0 1-6 0" />
    </>
  ),
  bell: (
    <>
      <path
        className="plane"
        d="M4 17q1.5-2 1.5-6a6.5 6.5 0 0 1 6-7q-2 3-1 7t-1 6z"
      />
      <path d="M13 4a6.6 6.6 0 0 0-7.5 7q0 4-2.4 6.5h17.8Q18 14 18.5 11M9.5 21a4 4 0 0 0 5 0" />
      <circle className="solid" cx="18.5" cy="5" r="3.2" />
    </>
  ),
  puzzle: (
    <>
      <path
        className="plane"
        d="M3 6h6a3 3 0 1 1 5 0h4v4a3 3 0 1 1 0 5v6h-4a3 3 0 1 0-5 0H3v-6a3 3 0 1 0 0-5z"
      />
      <path d="M3 6h6a3 3 0 1 1 5 0h4v4a3 3 0 1 1 0 5v6h-4a3 3 0 1 0-5 0H3v-6a3 3 0 1 0 0-5z" />
    </>
  ),
  clock: (
    <>
      <path className="plane" d="M12 2a10 10 0 0 1 8.66 15L12 12z" />
      <path d="M3 7a10 10 0 1 1-.8 7M2 3v5h5M12 6v6l4.5 2.5" />
    </>
  ),
  search: (
    <>
      <path d="M8 21H4q-1.5 0-1.5-1.5v-16Q2.5 2 4 2h10l4 4v1M6.5 6h4m-4 4h2" />
      <circle className="plane" cx="14.7" cy="14" r="5.3" />
      <circle cx="14.7" cy="14" r="5.3" />
      <path strokeWidth="2.4" d="m18.5 18 3.5 3.5" />
    </>
  ),
  sparkles: (
    <>
      <path
        className="solid"
        d="M10 2c1.6 7.7 2.8 9 9 10.5-6.2 1.5-7.4 2.8-9 10.5-1.6-7.7-2.8-9-9-10.5C7.2 11 8.4 9.7 10 2Z"
      />
      <path d="M19 2v6m-3-3h6M19 17v4m-2-2h4" />
    </>
  ),
  terminal: (
    <>
      <rect x="1.75" y="3.5" width="20.5" height="17" rx="3" />
      <path className="plane" d="M2 8V5l2-1.5h16L22 5v3z" />
      <path d="M2 8h20m-16 3.5 3.5 3L6 17.5m6.5-.5H18" />
    </>
  ),
  tasks: (
    <>
      <rect x="3.5" y="3" width="17" height="18.5" rx="3" />
      <rect className="solid" x="8" y="1" width="8" height="5" rx="1.5" />
      <path d="m7 10 1.5 1.6 2.5-3M14 10h3M7 16l1.5 1.6 2.5-3M14 16h3" />
    </>
  ),
  "chart-column": (
    <>
      <rect x="2" y="11" width="4.5" height="10" rx="1" />
      <rect className="solid" x="9.75" y="3" width="4.5" height="18" rx="1" />
      <rect className="plane" x="17.5" y="7" width="4.5" height="14" rx="1" />
      <rect x="17.5" y="7" width="4.5" height="14" rx="1" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="10" />
      <ellipse cx="12" cy="12" rx="4.7" ry="10" transform="rotate(35 12 12)" />
      <path d="M3.8 6.3 20.2 17.7M2.5 12q8 1.7 12 9.5M9.5 2.5Q14 10 22 12" />
    </>
  ),
  workflow: (
    <>
      <path d="M5.5 9v6q0 3 3 3H13m5-4v-4q0-4-4-4h-4" />
      <rect className="solid" x="1.5" y="2" width="8" height="8" rx="2" />
      <path d="m17.5 13 5 5-5 5-5-5z" />
    </>
  ),
  "git-branch": (
    <>
      <path d="M6 8v8q0-4 6-4t6-4" />
      <circle cx="6" cy="5" r="3" />
      <circle cx="6" cy="19" r="3" />
      <circle className="solid" cx="18" cy="5" r="3.6" />
    </>
  ),
};

export function ConnectorGlyph({
  symbol,
  fallback,
}: {
  symbol?: string | undefined;
  fallback: ReactNode;
}) {
  if (!symbol || !Object.hasOwn(marks, symbol)) return fallback;
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="connector-glyph"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {marks[symbol]}
    </svg>
  );
}
