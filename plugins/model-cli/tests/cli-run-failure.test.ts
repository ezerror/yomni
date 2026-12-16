import { expect, it } from "vitest";
import { CLI_RUN_ERRORS, diagnosticCode } from "@yomni/contracts";
import { cliRunFailure } from "../src/cli-run-failure";
import { RpcRequestError } from "../src/transport/stdio-rpc";
import { cliExitError, cliSpawnError, CliTransportError } from "../src/transport/cli-transport-error";
import {
  AcpAgentError, AcpConnectionClosedError, AcpFrameTooLargeError, AcpInvalidResponseError,
  AcpRequestTimeoutError,
} from "../src/transport/acp/acp-errors";

const secret = "NOTION_TOKEN=private_fixture_value";
const result = (error: unknown, adapter = "codex") => {
  const failure = cliRunFailure(error, adapter);
  expect(failure.error).toBeInstanceOf(Error);
  const text = (failure.error as Error).message;
  expect(diagnosticCode(text)).toBe(text);
  expect(failure.event.code).toBe(text);
  expect(JSON.stringify({ ...failure, text })).not.toMatch(/private_fixture|NOTION_TOKEN|my-project|my-thread/);
  return failure.event;
};

it.each([
  [new Error("socket closed"), "CLI_SESSION_DISCONNECTED"],
  ["disconnected", "CLI_SESSION_DISCONNECTED"],
  [new AcpConnectionClosedError(secret), "CLI_SESSION_DISCONNECTED"],
  [{ code: "timeout", message: "Host did not answer." }, "CLI_SESSION_TIMEOUT"],
  [Object.assign(new Error(secret), { code: "ECONNRESET" }), "CLI_SESSION_DISCONNECTED"],
  [new Error("CLI request timed out: initialize"), "CLI_SESSION_TIMEOUT"],
] as const)("recognizes a closed session from an error, a string or a structured cause %#", (error, code) => {
  expect(result(error)).toMatchObject({ code, level: "error" });
});

it.each(["initialize", "thread/start", "thread/resume", "session/new", "session/load"])(
  "keeps unknown startup refusals actionable and redacted for %s", method => {
    const cause = new RpcRequestError(method, -32603, "host crashed: " + secret);
    expect(result(cause)).toMatchObject({
      operation: "cli.codex." + (method === "initialize" ? "initialize" : /resume|load/.test(method) ? "resume" : "open"),
      code: "CLI_SESSION_OPEN_FAILED", causes: ["RpcRequestError"], rpcCode: -32603,
    });
  },
);

it.each([undefined, null, "", new Error("")])("does not show a detail when the transport gives no cause %#", cause => {
  const event = result(cause);
  expect(event.code).toBe("CLI_SESSION_FAILED");
  expect(event).not.toHaveProperty("message");
  expect(event).not.toHaveProperty("detail");
  expect(event.status).toBeUndefined();
  expect(event.rpcCode).toBeUndefined();
});

it.each(["", " ", "\n"])("omits nonexistent refusal details without inventing status or exit evidence %#", message => {
  const event = result(new RpcRequestError("thread/start", null, message));
  expect(event.code).toBe("CLI_SESSION_OPEN_FAILED");
  for (const field of ["status", "message", "detail", "rpcCode", "exitCode", "reason"])
    expect(event[field as keyof typeof event]).toBeUndefined();
});

it.each(["Model gpt-x is not available.", "Provider error:\nmodel gpt-x is not available"])(
  "reports an unavailable model once regardless of nested provider wording %#", message => {
    expect(result(new RpcRequestError("turn/start", -32602, message))).toMatchObject({
      code: "CLI_MODEL_UNAVAILABLE", operation: "cli.codex.submit", rpcCode: -32602,
    });
  },
);

it("keeps local exit status, RPC numbers and HTTP status independent", () => {
  expect(result(cliExitError("Claude CLI disconnected", 23).forRequest("initialize"), "claude"))
    .toMatchObject({ operation: "cli.claude.initialize", code: "CLI_SESSION_DISCONNECTED", exitCode: 23 });
  const failed = new AcpAgentError(-32602, "HTTP 400: " + secret, { content: secret });
  failed.method = "session/prompt";
  const entry = result(failed, "kiro");
  expect(entry).toMatchObject({
    operation: "cli.kiro.submit", status: 400, rpcCode: -32602, code: "CLI_REQUEST_REFUSED",
  });
  expect(entry.exitCode).toBeUndefined();
  expect(result(new AcpAgentError(-32000, secret), "kimi").code).toBe("CLI_SESSION_AUTH");
  expect(result(new RpcRequestError("thread/start", 1e12, secret)).rpcCode).toBeUndefined();
});

it("retains a safe timeout or launch cause without exporting the command, path, method or content", () => {
  const failure = cliSpawnError(Object.assign(new Error("/my-project/" + secret), { code: "EACCES", syscall: "spawn" }));
  expect(result(failure)).toMatchObject({ operation: "cli.codex.launch", code: "CLI_COMMAND_NOT_RUNNABLE", causes: ["EACCES"] });
  expect(result(new AcpRequestTimeoutError("session/load", 500), "kimi")).toMatchObject({
    operation: "cli.kimi.resume", code: "CLI_SESSION_TIMEOUT", reason: "timeout",
  });
  expect(result(new CliTransportError("CLI_SESSION_TIMEOUT", secret, "my-thread"), "pi"))
    .toMatchObject({ code: "CLI_SESSION_TIMEOUT", operation: "cli.pi.run" });
  for (const cause of [new AcpFrameTooLargeError("my-thread", 99, 10), new AcpInvalidResponseError(secret, { secret })])
    expect(result(cause).code).toBe("CLI_PROTOCOL_INVALID");
});

it("preserves the checkpoint guard and does not change unrelated domain failures", () => {
  expect(result(new Error("Previous CLI result is unconfirmed; inspect the CLI session before sending another turn.")))
    .toMatchObject({ operation: "cli.codex.preflight", code: "CLI_RESULT_UNCONFIRMED" });
  const domain = new Error("This input has already been delivered to the CLI session.");
  expect(cliRunFailure(domain, "codex").error).toBe(domain);
  for (const code of CLI_RUN_ERRORS) expect(diagnosticCode(code)).toBe(code);
});
