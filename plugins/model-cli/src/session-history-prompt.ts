import type { HistoryPanelView } from "./session-history-panel";

type Request = { key: string; version: string; offset: number };

/** Resolve the exact original only for the user's copy action. Fail closed on a rescan. */
export async function readOriginalPrompt(
  details: NonNullable<HistoryPanelView["details"]>,
  read: (request: Request) => Promise<HistoryPanelView["promptChunk"]>,
): Promise<string> {
  if (!details.firstPromptShortened && details.firstPrompt)
    return details.firstPrompt;
  const version = details.window?.version;
  if (!version) throw new Error("Original prompt unavailable");
  const chunks: string[] = [];
  let total: number | undefined;
  let offset = 0;
  do {
    const chunk = await read({ key: details.entry.key, version, offset });
    if (
      !chunk?.text ||
      chunk.version !== version ||
      chunk.offset !== offset ||
      !Number.isSafeInteger(chunk.total) ||
      chunk.total < offset + chunk.text.length ||
      (total !== undefined && chunk.total !== total)
    ) {
      throw new Error("Original prompt changed");
    }
    total = chunk.total;
    chunks.push(chunk.text);
    offset += chunk.text.length;
  } while (offset < total);
  const text = chunks.join("");
  if (!text.startsWith(details.firstPrompt ?? ""))
    throw new Error("Original prompt changed");
  return text;
}
