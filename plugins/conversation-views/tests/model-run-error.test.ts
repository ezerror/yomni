import { describe, expect, it } from "vitest";
import {
  MODEL_INPUT_IMAGE_BUDGET,
  MODEL_INPUT_MEDIA_LIMIT,
  MODEL_NO_VISIBLE_RESPONSE,
  MODEL_RESPONSE_REFUSED,
} from "@yomni/contracts";
import { modelRunError } from "../ui/features/chat/model-run-error";

describe("model run error presentation", () => {

  it.each([
    ["CLI_COMMAND_NOT_RUNNABLE", "CLI_COMMAND_NOT_RUNNABLE"],
    ["RemoteHostError: CLI_SESSION_TIMEOUT", "CLI_SESSION_TIMEOUT"],
    ["Error: CLI_SESSION_DISCONNECTED", "CLI_SESSION_DISCONNECTED"],
    ["CLI_MODEL_UNAVAILABLE", "CLI_MODEL_UNAVAILABLE"],
    ["CLI_RESULT_UNCONFIRMED", "CLI_RESULT_UNCONFIRMED"],
    ["Previous CLI result is unconfirmed; inspect the CLI session before sending another turn.", "CLI_RESULT_UNCONFIRMED"],
  ])("keeps the CLI cause across service boundaries (%s)", (message, expected) => {
    expect(modelRunError(message)).toBe(expected);
  });

  it("does not infer a CLI error from arbitrary provider or user content", () => {
    expect(modelRunError("User printed CLI_SESSION_TIMEOUT in stdout")).toBeUndefined();
    expect(modelRunError("Unknown: CLI_FUTURE_CODE")).toBeUndefined();
  });
  it("localizes the actionable message when the model finished without a visible reply", () => {
    expect(modelRunError(MODEL_NO_VISIBLE_RESPONSE)).toBe("MODEL_NO_VISIBLE_RESPONSE");
    expect(modelRunError(`Error: ${MODEL_NO_VISIBLE_RESPONSE}`)).toBe("MODEL_NO_VISIBLE_RESPONSE");
  });
  it("keeps a rejected image request distinct from a general model configuration error", () => {
    expect(modelRunError(MODEL_INPUT_MEDIA_LIMIT)).toBe(MODEL_INPUT_MEDIA_LIMIT);
    expect(modelRunError(`MODEL_REQUEST_REJECTED: ${MODEL_INPUT_MEDIA_LIMIT}`))
      .toBe(MODEL_INPUT_MEDIA_LIMIT);
  });
  it("localizes the local context budget error for required images", () => {
    expect(modelRunError(MODEL_INPUT_IMAGE_BUDGET)).toBe(MODEL_INPUT_IMAGE_BUDGET);
    expect(modelRunError(`Error: ${MODEL_INPUT_IMAGE_BUDGET}`))
      .toBe(MODEL_INPUT_IMAGE_BUDGET);
  });
  it("recognizes a saved API rejection with duplicate wrappers and a provider JSON body", () => {
    const message =
      'MODEL_REQUEST_REJECTED: MODEL_REQUEST_REJECTED: 402: {"message":"Insufficient Balance (request_id: test)","type":"insufficient_balance_error","code":"invalid_request_error"}';
    expect(modelRunError(message)).toBe("MODEL_CONNECTION_BALANCE");
  });

  it("localizes the terminal reason for an explicit structured refusal", () => {
    expect(modelRunError(MODEL_RESPONSE_REFUSED)).toBe(MODEL_RESPONSE_REFUSED);
    expect(modelRunError(`Error: ${MODEL_RESPONSE_REFUSED}`)).toBe(MODEL_RESPONSE_REFUSED);
    expect(modelRunError("The fixture model declines this request.")).toBeUndefined();
  });

  it.each([
    [401, "MODEL_CONNECTION_AUTH"],
    [403, "MODEL_CONNECTION_AUTH"],
    [404, "MODEL_CONNECTION_MODEL"],
    [422, "MODEL_CONNECTION_REQUEST"],
    [429, "MODEL_CONNECTION_RATE_LIMIT"],
    [503, "MODEL_CONNECTION_UNAVAILABLE"],
  ])("uses the existing presentation for API status %i", (status, code) => {
    expect(modelRunError(`MODEL_REQUEST_REJECTED: HTTP ${status}: {private detail}`)).toBe(code);
  });

  it("uses safe fallbacks for model errors with no recognizable status", () => {
    expect(modelRunError("MODEL_REQUEST_REJECTED: provider-specific reason"))
      .toBe("MODEL_CONNECTION_REQUEST");
    expect(modelRunError("MODEL_REQUEST_ACCEPTANCE_UNKNOWN: connection closed"))
      .toBe("MODEL_CONNECTION_UNAVAILABLE");
  });

  it("still renders the compatibility codes and leaves unrelated errors alone", () => {
    expect(modelRunError("MODEL_CONNECTION_BALANCE")).toBe("MODEL_CONNECTION_BALANCE");
    expect(modelRunError("Error: MODEL_CONNECTION_BALANCE")).toBe("MODEL_CONNECTION_BALANCE");
    expect(modelRunError("Permission denied when opening a file (402)")).toBeUndefined();
    expect(modelRunError()).toBeUndefined();
  });
});
