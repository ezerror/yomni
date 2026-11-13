export type MessageContentPart =
  | { text: string }
  | { tag: string; resource: string };

/** Generic message extensions are data; only an enabled plugin can render them. */
export function messageContentParts(content: string): MessageContentPart[] {
  const parts: MessageContentPart[] = [];
  let text = "",
    fence = "",
    count = 0;
  for (const line of content.split(/(?<=\n)/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        /^ {0,3}(?:`+|~+)\s*$/.test(line)
      )
        fence = "";
      text += line;
      continue;
    }
    const match =
      !fence &&
      count < 12 &&
      (/^:::yomni:([a-z][a-z0-9-]{0,50}) +(\{[^\r\n]*\})\s*$/.exec(
        line.trimEnd(),
      ) ??
        /^([a-z][a-z0-9-]{0,50})(\{[^\r\n]*\})\s*$/.exec(line.trimEnd()));
    if (match && match[2]!.length <= 4000) {
      try {
        JSON.parse(match[2]!);
        if (text) parts.push({ text });
        text = "";
        parts.push({ tag: match[1]!, resource: match[2]! });
        count++;
        continue;
      } catch {
        /* Partial directives remain text. */
      }
    }
    text += line;
  }
  if (text) parts.push({ text });
  return parts;
}
