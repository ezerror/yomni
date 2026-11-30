interface Position {
  line: number;
  character: number;
}

export interface FileSelection {
  start: Position;
  end: Position;
  text: string;
}

export function selectionDraft(
  path: string,
  { start, end, text }: FileSelection,
) {
  if (!text.trim()) return;
  const first = start.line + 1;
  const last = end.line + Number(end.line === start.line || end.character > 0);
  const range = first === last ? `${first}` : `${first}-${last}`;
  const source = path.replace(/\\/g, "/");
  let fenceLength = 3;
  for (const run of text.matchAll(/`+/g))
    fenceLength = Math.max(fenceLength, run[0].length + 1);
  const fence = "`".repeat(fenceLength);
  return `${source}:${range}\n\n${fence}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}`;
}
