// Only adapt the reference test's mocked stream factory and callback API.
import { openTranscriptReadStream } from "orca:transcript-stream";
import { transcriptCursor, transcriptLines } from "../src/transcript-lines.ts";

export async function consumeCompleteJsonlLines({ path, start, onLine, signal }) {
  const state = transcriptCursor(start);
  const stream = openTranscriptReadStream(path, { start, signal });
  for await (const line of transcriptLines(stream, state, signal)) onLine(line);
  return state;
}
