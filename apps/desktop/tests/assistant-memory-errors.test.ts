import { describe, expect, it } from "vitest";
import { ModelLimitError } from "@anypal/contracts";
import { memoryFailure } from "../src/main/services/assistant-memory-errors";

describe("memory failure diagnostics", () => {
  it("retains the failure category without retaining secrets or response bodies", () => {
    expect(
      memoryFailure(
        new Error(
          'HTTP 400: {"error":{"code":"unsupported_parameter","param":"max_tokens","message":"Unsupported parameter max_tokens. Use max_completion_tokens. Private source text and secret-key"}}',
        ),
      ),
    ).toEqual({
      reason: "unsupported_parameters",
      httpStatus: 400,
      parameter: "max_tokens",
    });
    expect(
      memoryFailure(new Error("HTTP 401: invalid API key secret-key")),
    ).toEqual({ reason: "credentials", httpStatus: 401 });
  });
  it("distinguishes model limits, malformed output, timeouts and transport failures", () => {
    expect(memoryFailure(new ModelLimitError("output", "limit"))).toEqual({
      reason: "output_limit",
    });
    expect(memoryFailure(new ModelLimitError("context", "limit"))).toEqual({
      reason: "context_limit",
    });
    expect(memoryFailure("Could not parse JSON")).toEqual({
      reason: "invalid_response",
    });
    expect(memoryFailure(new Error("MODEL_HEADERS_TIMEOUT"))).toEqual({
      reason: "timeout",
    });
    expect(memoryFailure(new Error("fetch failed"))).toEqual({
      reason: "connection",
    });
    expect(
      memoryFailure(
        new Error(
          "Error while decrypting the ciphertext provided to safeStorage.decryptString.",
        ),
      ),
    ).toEqual({ reason: "credentials" });
  });
});
