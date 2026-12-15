import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import * as orca from "orca:original";
import { antigravityNotice, executorFailure } from "../src/protocols/antigravity-notices.ts";

// Compare classification, HTTP code and key rejection only. The plugin emits
// redacted diagnostics, so Google's full message is deliberately not compared.
export function antigravityExecutorErrorWords(line) {
  const expected = orca.antigravityExecutorErrorWords(line);
  const actual = executorFailure(line);
  assert.equal(!!actual, !!expected);
  if (expected) {
    assert.equal(actual.status, Number(/Error (\d+),/.exec(expected.failureFrame)[1]));
    assert.equal(actual.operation === "cli.antigravity.auth.key",
      expected.failureDetail.startsWith("Google rejected the API key:"));
  }
  const outcome = antigravityNotice(line);
  assert.equal(outcome?.level, "error");
  assert.ok(!("failureFrame" in outcome));
  appendFileSync(__YOMNI_INPUT_PROOF__, (actual?.status ?? "other") + "\n");
  return expected;
}
