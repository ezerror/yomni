import { open } from "node:fs/promises";
import { readTranscriptRange } from "../src/transcript-range.ts";

// Orca transports the bytes through IPC. The plugin consumes a Buffer locally.
export async function readLocalLogTailRange(path, from, expectedIdentity) {
  const file = await open(path, "r");
  try {
    const {bytes,...result} = await readTranscriptRange(file,from,expectedIdentity);
    return {...result,contentBase64:bytes.toString("base64")};
  } finally {
    await file.close();
  }
}
