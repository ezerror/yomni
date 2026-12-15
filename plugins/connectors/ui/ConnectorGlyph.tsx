import { useId, type ReactNode } from "react";

// Manifest symbols, shared across cards, list rows and the connection header.
// Each silhouette is drawn on a 32-unit canvas with a separate foreground layer.
const marks: Record<string, [string, string, ReactNode]> = {
  bot: [
    "#aa94ff",
    "#5149d8",
    <>
      <path d="M15 9V5h2v4M2 14h28v8H2z" />
      <circle cx="16" cy="5" r="2.7" />
      <rect x="4" y="8" width="24" height="20" rx="8" />
      <rect x="7" y="12" width="18" height="11" rx="5.5" fill="#201950" />
      <path d="M12 16v3m8-3v3" stroke="#a3ffed" strokeWidth="2.6" />
    </>,
  ],
  user: [
    "#ff9eaf",
    "#cf407b",
    <>
      <circle cx="21.5" cy="11" r="5.5" fill="#ffb859" />
      <path fill="#ffb859" d="M14 24a8 8 0 0 1 16 0q-8 4-16 0" />
      <circle cx="11.5" cy="11" r="7" />
      <path d="M1.5 25a10 8 0 0 1 20 0q0 4-10 4t-10-4" />
      <path d="M9 12q2.5 3 5 0" stroke="white" fill="none" />
    </>,
  ],
  compass: [
    "#47d9fe",
    "#2363ea",
    <>
      <circle cx="16" cy="16" r="14" />
      <circle
        cx="16"
        cy="16"
        r="11"
        stroke="white"
        opacity=".55"
        fill="none"
        strokeWidth="1"
      />
      <path fill="white" d="M7 25l5-13 13-5-5 13z" />
      <path fill="#ff6e50" d="M12 12l13-5-5 13z" />
      <circle fill="#27488a" cx="16" cy="16" r="2" />
    </>,
  ],
  monitor: [
    "#5bdfcf",
    "#117b9e",
    <>
      <rect x="1" y="4" width="29" height="21" rx="4" />
      <rect x="3.5" y="6.5" width="24" height="14" rx="2" fill="#123853" />
      <path d="M12 24h6l1 3h3v2H8v-2h3z" />
      <path
        d="M15 11l14 8-6 1 4 7-3 2-4-7-4 4z"
        stroke="#155066"
        strokeWidth="1"
        fill="#c6fff7"
      />
    </>,
  ],
  blocks: [
    "#ffa753",
    "#e55032",
    <>
      <path d="M16 1l7 4v8l-7 4-7-4V5zM8 14l7 4v8l-7 4-7-4v-8z" />
      <path fill="#fe7464" d="M24 14l7 4v8l-7 4-7-4v-8z" />
      <path
        fill="#fff"
        opacity=".42"
        d="M16 1l7 4-7 4-7-4zM8 14l7 4-7 4-7-4zM24 14l7 4-7 4-7-4z"
      />
      <path
        fill="#852109"
        opacity=".28"
        d="M16 9l7-4v8l-7 4zM8 22l7-4v8l-7 4zM24 22l7-4v8l-7 4z"
      />
    </>,
  ],
  folder: [
    "#75d9ff",
    "#2584f1",
    <>
      <path fill="#2776c6" d="M2 24V8q0-3 3-3h7l3 3h11q3 0 3 3v13z" />
      <rect x="5" y="10" width="21" height="13" rx="2" fill="#e5f6ff" />
      <path d="M2 14h12l3-2h11q3 0 2.6 3l-1.3 10Q29 28 26 28H6q-3 0-3.3-3z" />
    </>,
  ],
  message: [
    "#4de7bf",
    "#029c86",
    <>
      <path
        fill="#3281ef"
        d="M30 20q0 3-2 5l2 5-7-2H17a8 8 0 0 1 0-16h5a8 8 0 0 1 8 8"
      />
      <path d="M1 13A10 10 0 0 1 11 3h5a10 10 0 0 1 0 20h-5l-9 4 2-7q-3-2-3-7" />
      <path d="M7 11h13M7 15h8" stroke="white" />
    </>,
  ],
  book: [
    "#ffcd62",
    "#e16f15",
    <>
      <path d="M1 6q8-2 15 2 7-4 15-2v21q-8-2-15 2-7-4-15-2z" />
      <path
        fill="#fff6d8"
        d="M4 4q6-1 11 3v18q-5-3-11-2zM28 4q-6-1-11 3v18q5-3 11-2z"
      />
      <path fill="#ff6546" d="M21 4l5-1v14l-2.5-2-2.5 3z" />
      <path d="M7 10l5 1m-5 3 5 1" stroke="#ffa636" strokeWidth="1.6" />
    </>,
  ],
  brain: [
    "#ffa8d1",
    "#c0479d",
    <>
      <path d="M15 6a5 5 0 0 0-10 2q-5 3-2 9-4 6 3 9 5 7 9 1zm2 0a5 5 0 0 1 10 2q5 3 2 9 4 6-3 9-5 7-9 1z" />
      <path
        stroke="#ffe3ef"
        fill="none"
        d="M7 9q5 1 4 6m-6 2q5 0 5 6m16-13q-5 1-5 6m6 1q-5 0-5 6"
      />
    </>,
  ],
  bell: [
    "#ffda70",
    "#ee8617",
    <>
      <circle cx="16" cy="26" r="4" fill="#e18019" />
      <path d="M13 6a3 3 0 0 1 6 0q7 2 7 12l3 5q1 2-3 2H6q-4 0-3-2l3-5Q6 8 13 6" />
      <path d="M10 15q0-4 3-5" fill="none" stroke="#fff3bf" />
      <circle
        cx="25"
        cy="7"
        r="5"
        fill="#ff5966"
        stroke="#fff0bd"
        strokeWidth="1.4"
      />
    </>,
  ],
  puzzle: [
    "#ffb654",
    "#ee6142",
    <>
      <path d="M3 10q0-3 3-3h5a4 4 0 1 1 7 0h5q2 0 2 2v5a4 4 0 1 1 0 7v5q0 3-3 3h-5a4 4 0 1 0-7 0H6q-3 0-3-3v-5a4 4 0 1 0 0-7z" />
      <path d="M7 10h9" stroke="#ffeacf" opacity=".85" />
    </>,
  ],
  clock: [
    "#ffc556",
    "#ed663d",
    <>
      <path d="M4 12A5.5 5.5 0 0 1 12 4zM20 4a5.5 5.5 0 0 1 8 8zM4 30l3-6h18l3 6h-4l-2-3H10l-2 3z" />
      <circle cx="16" cy="17" r="13" />
      <circle cx="16" cy="17" r="10" fill="#fff8e4" />
      <path d="M16 10v7l5 3" fill="none" stroke="#9f4a24" strokeWidth="2.4" />
    </>,
  ],
  search: [
    "#7ddffa",
    "#2969dd",
    <>
      <path d="M4 3h13l6 6v17q0 3-3 3H4q-2 0-2-2V5q0-2 2-2" />
      <path d="M16 3v7h7M6 10h6M6 14h4" stroke="#d7faff" fill="none" />
      <path d="M23 22l6 6" stroke="#4e54b3" strokeWidth="5" />
      <circle
        cx="19"
        cy="18"
        r="8"
        fill="#e2f7ff"
        stroke="#3960b0"
        strokeWidth="2.6"
      />
      <path d="M15 18q0-3 3-4" fill="none" stroke="#76c3ff" />
    </>,
  ],
  sparkles: [
    "#ef9efd",
    "#884feb",
    <>
      <path d="M14 3Q16 15 27 16 16 17 14 30 12 17 1 16 12 15 14 3" />
      <path fill="#ffba49" d="M25 1q1 6 7 7-6 1-7 7-1-6-7-7 6-1 7-7" />
      <path fill="#f679a3" d="M25 20q1 4 5 5-4 1-5 5-1-4-5-5 4-1 5-5" />
      <path d="M14 10l2 6-2 7-2-7z" fill="#fff" opacity=".6" />
    </>,
  ],
  terminal: [
    "#9586ed",
    "#5549bc",
    <>
      <rect x="1" y="4" width="30" height="24" rx="5" />
      <rect x="3" y="10" width="26" height="16" rx="3" fill="#242344" />
      <path d="M6 7h.1m3.4 0h.1" stroke="#fff" />
      <path d="M8 14l4 4-4 4m8 0h7" fill="none" stroke="#8cffe1" />
    </>,
  ],
  tasks: [
    "#70e6ce",
    "#19918d",
    <>
      <rect x="4" y="4" width="24" height="26" rx="5" />
      <rect x="10" y="1" width="12" height="7" rx="3" fill="#157774" />
      <path
        d="M8 13l2 2 4-4m-6 9 2 2 4-4m3-5h6m-6 7h6"
        fill="none"
        stroke="#fff"
      />
    </>,
  ],
  "chart-column": [
    "#ffbb53",
    "#ec6b39",
    <>
      <rect x="3" y="20" width="7" height="10" rx="2" />
      <rect x="13" y="15" width="7" height="15" rx="2" />
      <rect x="23" y="10" width="7" height="20" rx="2" />
      <path
        d="M3 15l8-7 5 2 10-8"
        stroke="#ff825c"
        fill="none"
        strokeWidth="2.6"
      />
      <circle cx="11" cy="8" r="3" fill="#ffb842" />
    </>,
  ],
  globe: [
    "#5dd9ff",
    "#286ce3",
    <>
      <circle cx="16" cy="16" r="14" />
      <path
        fill="#71edbb"
        d="M4 9L9 4l8-2 1 3-6 3 1 4-4 3-1 3-4-2zM10 18l6-2 6 5-5 7h-3l1-5zM20 10l4-5q6 4 6 13l-4-3-2 2-4-3z"
      />
      <path
        d="M3 15C-5 31 25 20 30 9"
        stroke="#e2f9ff"
        opacity=".9"
        fill="none"
      />
    </>,
  ],
  workflow: [
    "#b1a0ff",
    "#6652d8",
    <>
      <path
        d="M6 8v15q0 2 2 2h16V10"
        stroke="#937deb"
        strokeWidth="3"
        fill="none"
      />
      <rect x="1" y="2" width="11" height="11" rx="3" />
      <path d="M24 1l7 7-7 7-7-7z" />
      <rect x="12" y="20" width="18" height="10" rx="4" fill="#38bfab" />
      <path fill="#fff" d="M19 22l5 3-5 3z" />
    </>,
  ],
  "git-branch": [
    "#4de1c4",
    "#069685",
    <>
      <path
        d="M8 7v19m0-2c0-10 16-1 16-16"
        fill="none"
        stroke="#28bb9d"
        strokeWidth="3.5"
      />
      <circle cx="8" cy="6" r="5" />
      <circle cx="8" cy="26" r="5" />
      <circle cx="24" cy="8" r="6" fill="#539aff" />
      <path d="M8 6h.01M8 26h.01M24 8h.01" stroke="white" strokeWidth="3.5" />
    </>,
  ],
};

export function ConnectorGlyph({
  symbol,
  fallback,
}: {
  symbol?: string | undefined;
  fallback: ReactNode;
}) {
  const id = useId();
  if (!symbol || !Object.hasOwn(marks, symbol)) return fallback;
  const [start, end, shape] = marks[symbol]!;
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      className="connector-glyph"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <defs>
        <linearGradient id={id} x2=".3" y2="1">
          <stop stopColor={start} />
          <stop offset="1" stopColor={end} />
        </linearGradient>
      </defs>
      <g fill={"url(#" + id + ")"}>{shape}</g>
    </svg>
  );
}
