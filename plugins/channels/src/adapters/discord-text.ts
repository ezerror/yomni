// Adapted from octop-gateway 1.0.0 channels/discord.py (MIT).
// Copyright (c) 2026 Octop; see ../../THIRD_PARTY_NOTICES.
/** Preserve text while balancing code fences within Discord's UTF-16 budget. */
export function splitDiscordText(text: string, limit = 2000): string[] {
  if (limit < 32) throw new Error("Discord chunk limit must be at least 32.");
  if (text.length <= limit) return text ? [text] : [];
  const chunks: string[] = [];
  let current = "",
    opener = "",
    marker = "";
  const closing = (value: string) => (value ? `\n${value}` : "");
  for (let line of text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? []) {
    if (!line) continue;
    let nextOpener = opener,
      nextMarker = marker;
    const match = line.match(/^(`{3,}|~{3,})([^\r\n]*)/);
    if (match) {
      const [, candidate, info] = match;
      if (
        marker &&
        candidate[0] === marker[0] &&
        candidate.length >= marker.length &&
        !info.trim()
      ) {
        nextOpener = "";
        nextMarker = "";
      } else if (!marker && (candidate[0] !== "`" || !info.includes("`"))) {
        const header = line.replace(/[\r\n]+$/, "") + "\n";
        if (header.length + closing(candidate).length < Math.floor(limit / 2)) {
          nextOpener = header;
          nextMarker = candidate;
        }
      }
    }
    while (line) {
      let room = limit - current.length - closing(nextMarker).length;
      if (line.length <= room) {
        current += line;
        break;
      }
      if (current && current !== opener) {
        chunks.push(current + closing(marker));
        current = opener;
        continue;
      }
      room = limit - current.length - closing(marker).length;
      let cut = 0;
      for (const character of line) {
        if (cut + character.length > room) break;
        cut += character.length;
      }
      current += line.slice(0, cut);
      line = line.slice(cut);
      chunks.push(current + closing(marker));
      current = opener;
    }
    opener = nextOpener;
    marker = nextMarker;
  }
  if (current) chunks.push(current + closing(marker));
  return chunks;
}
