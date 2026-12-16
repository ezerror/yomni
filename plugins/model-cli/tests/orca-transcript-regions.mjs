// Orca also tests synchronous file reads. Drive the same Yomni byte-range
// iterator synchronously for those cases. Product reads always use async I/O.
import { openSync, closeSync, readSync, fstatSync } from "node:fs";
import { transcriptRegions } from "../src/transcript-regions.ts";
export { scanFileRegionsBackwardAsync } from "../src/transcript-regions.ts";

export function scanFileRegionsBackward(path, limits, visit) {
  const fd = openSync(path, "r");
  try {
    const steps = transcriptRegions(fstatSync(fd).size, limits, visit);
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      const { bytes, position } = step.value;
      if (readSync(fd, bytes, 0, bytes.length, position) !== bytes.length) throw new Error("Incomplete fixture");
    }
  } finally {
    closeSync(fd);
  }
}
