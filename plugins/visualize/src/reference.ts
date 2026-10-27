export interface VisualizationReference {
  path: string;
  title?: string;
  mode?: "wide";
}
export type VisualizationPart =
  | { text: string }
  | { reference: VisualizationReference };
export const VISUALIZATION_MAX_BYTES = 1024 * 1024;
export const VISUALIZATION_MAX_STATE = 16 * 1024;

export function visualizationDirective(
  reference: VisualizationReference,
): string {
  return `visualize${JSON.stringify(reference)}`;
}

/** Only complete standalone references outside fenced code can become executable content. */
export function visualizationParts(content: string): VisualizationPart[] {
  const parts: VisualizationPart[] = [];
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
      /^visualize(\{[^\r\n]*\})\s*$/.exec(line.trimEnd());
    if (match) {
      try {
        const value = JSON.parse(match[1]!) as Record<string, unknown>;
        const path = value.path ?? value.file;
        if (
          typeof path === "string" &&
          path.length > 0 &&
          path.length <= 2000 &&
          /\.html?$/i.test(path) &&
          !/[\x00-\x1f]/.test(path)
        ) {
          if (text) parts.push({ text });
          text = "";
          parts.push({
            reference: {
              path,
              ...(typeof value.title === "string"
                ? { title: value.title.slice(0, 200) }
                : {}),
              ...(value.mode === "wide" ? { mode: "wide" as const } : {}),
            },
          });
          count++;
          continue;
        }
      } catch {
        /* Incomplete or malformed references remain ordinary text. */
      }
    }
    text += line;
  }
  if (text) parts.push({ text });
  return parts;
}
