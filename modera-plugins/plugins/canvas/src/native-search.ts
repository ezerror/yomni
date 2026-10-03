import { nativeTurnTitle, type NativeTurn } from "./native-turns";

export interface NativeSearchResult {
  readonly turn: NativeTurn;
  readonly title: string;
  readonly excerpt: string;
  readonly field: "question" | "answer" | "attachment" | "model" | "actor";
}

/** Search only the current host-derived projection, never private reasoning or tool payloads. */
export function searchNativeTurns(turns: readonly NativeTurn[], query: string): { results: NativeSearchResult[]; total: number } {
  if (query.length > 200) return { results: [], total: 0 };
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
  const tokens = normalize(query.trim()).split(/\s+/).filter(Boolean);
  const matches: NativeSearchResult[] = [];
  for (const turn of [...turns].reverse()) {
    const fields: { field: NativeSearchResult["field"]; text: string }[] = [
      { field: "question", text: turn.question }, { field: "answer", text: turn.answer },
      { field: "attachment", text: (turn.attachments ?? []).map(item => item.name).join(", ") },
      { field: "model", text: (turn.models ?? []).join(", ") }, { field: "actor", text: turn.actor?.name ?? "" },
    ];
    const indexed = fields.map(item => ({ ...item, normalized: normalize(item.text) }));
    if (!tokens.every(token => indexed.some(item => item.normalized.includes(token)))) continue;
    const matched = indexed.find(item => item.text && tokens.some(token => item.normalized.includes(token))) ?? indexed.find(item => item.text);
    const text = matched?.text.replace(/\s+/g, " ").trim() ?? "";
    // Normalize before slicing too: Unicode compatibility forms may change string length.
    const displayText = text.normalize("NFKC");
    const normalizedText = normalize(displayText);
    const firstMatch = tokens.length ? Math.min(...tokens.map(token => normalizedText.indexOf(token)).filter(index => index >= 0)) : 0;
    const start = Number.isFinite(firstMatch) ? Math.max(0, firstMatch - 40) : 0;
    const excerpt = `${start ? "..." : ""}${displayText.slice(start, start + 180)}${displayText.length > start + 180 ? "..." : ""}`;
    matches.push({ turn, title: nativeTurnTitle(turn), excerpt, field: matched?.field ?? "question" });
  }
  return { results: matches.slice(0, 50), total: matches.length };
}
