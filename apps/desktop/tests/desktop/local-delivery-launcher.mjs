// Faults are confined to the isolated Electron acceptance process. Only hold
// the selected preparation or reply. The model, journal and UI remain live.
import { app, ipcMain } from "electron";
import { once } from "node:events";

if (!process.env.YOMNI_TEST_DATA) throw new Error("Missing test profile");
const register = ipcMain.handle.bind(ipcMain);
const receipt = { count: 0, phase: "ready" };
app.testRunReceipt = receipt;
ipcMain.handle = (channel, handler) =>
  register(channel, async (event, ...args) => {
    if (
      (app.testHoldTerminal === true || app.testHoldTerminal === "held") &&
      channel === "plugins:host-panel-call" &&
      args[0]?.operation === "terminal-attach"
    ) {
      app.testHoldTerminal = "held";
      await once(app, "test:terminal-forward", {
        signal: AbortSignal.timeout(45000),
      });
      app.testHoldTerminal = "released";
    }
    if (!app.testRunScenario) return handler(event, ...args);
    const request = args[0]?.request;
    const call = request?.operation === "service" ? request.request : undefined;
    if (
      channel === "plugins:slot-call" &&
      call?.alias === "composerQuery" &&
      call.method === "list" &&
      ["ready", "preparing"].includes(receipt.phase) &&
      ["prepare", "escape", "restore"].includes(app.testRunScenario)
    ) {
      receipt.phase = "preparing";
      await once(app, "test:release-preparation", {
        signal: AbortSignal.timeout(60000),
      });
      receipt.phase = "prepared";
      return handler(event, ...args);
    }
    if (
      channel !== "plugins:slot-call" ||
      call?.operation !== "call" ||
      call.alias !== "runsCommands" ||
      call.method !== "start"
    )
      return handler(event, ...args);
    if (app.testRunScenario === "resume" && call.input.args[0].resumeRunId) {
      const input = call.input.args[0];
      if (input.content !== "" || !input.submissionId || input.submissionId === app.testResumeId)
        throw new Error("Invalid continuation identity");
      app.testResumeId = input.submissionId;
      receipt.count++;
      if (receipt.count === 1) {
        input.selection.model = "fixture-withdrawn-model";
        receipt.phase = "refused";
        return handler(event, ...args);
      }
      receipt.phase = "held";
      await once(app, "test:resume-start", { signal: AbortSignal.timeout(60000) });
      await handler(event, ...args);
      receipt.phase = "forwarded";
      throw new Error("Test delivery closed after continuation");
    }
    if (app.testRunScenario === "refusal" && (app.testRefusals ?? 0) < 2) {
      app.testRefusals = (app.testRefusals ?? 0) + 1;
      if (app.testRefusals === 2) {
        receipt.phase = "refusal-held";
        await once(app, "test:release-refusal", { signal: AbortSignal.timeout(60000) });
      }
      // Simulate a model disappearing after selection. The real run service
      // must reject it before any request reaches the provider.
      call.input.args[0].selection.model = "fixture-withdrawn-model";
      const result = await handler(event, ...args);
      receipt.phase = "refused-" + app.testRefusals;
      return result;
    }
    receipt.count++;
    if (receipt.count === 2 && app.testRunScenario === "repeat") {
      receipt.phase = "stopping";
      await once(app, "test:release-stop", { signal: AbortSignal.timeout(20000) });
      receipt.phase = "released";
      throw new Error("Test delivery closed before forwarding");
    }
    if (receipt.count > 1) return handler(event, ...args);
    app.testSubmissionId = call.input.args[0].submissionId;
    app.testSessionId = call.input.args[0].sessionId;
    if (app.testRunScenario === "deadline") {
      const input = call.input.args[0];
      app.testPendingContext = {
        attachments: input.attachmentIds?.length,
        skill: input.content.includes("skill=fixture.review"),
        model: input.selection?.model,
        effort: input.selection?.reasoningEffort,
      };
      receipt.phase = "in-flight";
      await once(app, "test:forward-start", { signal: AbortSignal.timeout(60000) });
    }
    const result = await handler(event, ...args);
    if (app.testRunScenario === "early") {
      receipt.phase = "released";
      throw new Error("Test delivery closed after acceptance");
    }
    receipt.phase = "held";
    const [action] = await once(app, "test:release-receipt", {
      signal: AbortSignal.timeout(60000),
    });
    receipt.phase = "released";
    if (action === "lost" || action === "late")
      throw new Error("Test delivery closed after acceptance");
    return result;
  });
await import("./bootstrap.mjs");
