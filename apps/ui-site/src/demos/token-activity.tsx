import { TokenActivity } from "@anypal/ui/agent";
const end = Date.UTC(2026, 8, 23);
const days = Array.from({ length: 365 }, (_, i) => {
  const date = new Date(end - (364 - i) * 86400000).toISOString().slice(0, 10);
  const active = i % 11 !== 0 && i % 7 !== 2;
  return { date, tokens: active ? Math.round((Math.sin(i * 1.83) + 1.3) * 14200 + i * 26) : 0, runs: active ? i % 8 + 1 : 0 };
});
export default function Example() { return <TokenActivity days={days} endDate="2026-09-23" />; }
