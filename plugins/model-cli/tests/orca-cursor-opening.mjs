import { AcpRuntime } from "../src/protocols/acp-runtime.ts";
import { cursorExtensions } from "../src/protocols/cursor-acp.ts";

// Translate Orca's opening fixture to the plugin's runtime. Its fake connection
// deliberately exits inside start(); no selected model or prompt is available.
export const CURSOR_LAUNCH_SPEC = { extensions: cursorExtensions };
export async function acpLaunchInstructions(_spec, _directory, { text }) {
  return { instructions: text };
}
export async function initializeAcpStructuredSession({
  launch,
  signal,
  connection,
}) {
  const rpc = {
    subscribe() {
      return () => {};
    },
    close() {},
    notify() {},
    async request(method, params) {
      if (method === "initialize") return connection.initialize(params);
      if (!["session/new", "session/load"].includes(method))
        throw new Error("Unexpected " + method);
      const result = await connection.start(params);
      if (connection.exited)
        throw new Error("ACP connection closed while starting");
      return result.response;
    },
  };
  const previous = {
    id: "previous",
    role: "user",
    content: "previous",
    createdAt: "",
  };
  const runtime = new AcpRuntime(
    () => rpc,
    {
      load: async () =>
        launch.resume
          ? { threadId: launch.resume.sessionId, lastMessageId: previous.id }
          : undefined,
      save: async () => {
        throw new Error("Unexpected delivery");
      },
      approve: async () => false,
    },
    { profileId: "fixture", model: "default", reasoningEffort: "none" },
    launch.spec,
    launch.instructions,
  );
  await runtime
    .run({
      sessionId: "local",
      runId: "run",
      tools: [],
      workspacePath: launch.cwd,
      signal,
      messages: [
        ...(launch.resume ? [previous] : []),
        { id: "new", role: "user", content: "new", createdAt: "" },
      ],
    })
    .next();
}
