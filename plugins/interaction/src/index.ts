import manifest from "../pal-manifest.json";
import { definePlugin, type PluginModule } from "@anypal/plugin-sdk";
import { declaredTool } from "@anypal/plugin-sdk/agent";
import { normalizeQuestion, Questions } from "./questions";
const definition = declaredTool(manifest, "ask_user_question");
export const activate: PluginModule["activate"] = async (host) => {
  const questions = new Questions(host);
  const tools: import("@anypal/plugin-sdk/agent").ToolContribution[] = [
    {
      definition,
      async prepare(input) {
        return {
          input: normalizeQuestion(input),
          preview: null,
          executionTimeoutMs: 1800000,
        };
      },
      execute: (input, context) => questions.ask(input, context),
    },
  ];
  const registered = await definePlugin((pal) => {
    for (const slot of manifest.declarations.consumes.slots)
      pal.slots.contribute(slot);
    for (const declaration of manifest.declarations.provides.commands)
      pal.command.register({
        ...declaration,
        visibility: declaration.visibility as "private",
        inputSchema: declaration.inputSchema,
        async run(input, execution) {
          if (declaration.id === "pal.interaction.question.ask")
            return tools[0]!.execute(input, execution.context);
          const { request, context } = execution;
          if (
            !request.toolCallId ||
            !request.tool ||
            request.tool.name !== "ask_user_question" ||
            request.approvalId
          )
            throw new Error("Interaction presentation binding required");
          const snapshot = questions.snapshot(request.toolCallId, context);
          if (declaration.id.endsWith(".respond")) {
            if (request.tool.result !== undefined)
              throw new Error("Interaction is no longer pending");
            const action = input as { action: string; value?: string };
            if (!["answer", "cancel"].includes(action.action))
              throw new Error("Invalid question action");
            questions.respond(
              request.toolCallId,
              action.value,
              context,
              action.action === "cancel",
            );
            return { ok: true };
          }
          const answer = request.tool.result
            ? JSON.parse(request.tool.result)
            : snapshot?.answer;
          if (!snapshot && !answer)
            throw new Error("Question is no longer available");
          return {
            question:
              snapshot?.question ?? normalizeQuestion(request.tool.input),
            ...(answer ? { answer } : {}),
          };
        },
      });
  }).activate(host);
  return {
    ...registered,
    services: {
      ...registered?.services,
      "pal.interaction.questions": {
        contract: "pal.run.questions",
        apiVersion: 1,
        methods: {
          list: {
            requiredPermissions: ["pal.runs.interact"],
            async call(input, context) {
              const value = input as { sessionId?: unknown; runId?: unknown };
              if (
                !context.projectId ||
                !context.sessionId ||
                value?.sessionId !== context.sessionId ||
                typeof value.runId !== "string"
              )
                throw new Error("Bound run scope required");
              return questions.relayList(
                context.projectId,
                context.sessionId,
                value.runId,
              );
            },
          },
          respond: {
            requiredPermissions: ["pal.runs.interact"],
            async call(input, context) {
              const value = input as {
                sessionId?: unknown;
                runId?: unknown;
                id?: unknown;
                value?: unknown;
              };
              if (
                !context.projectId ||
                !context.sessionId ||
                value?.sessionId !== context.sessionId ||
                typeof value.runId !== "string" ||
                typeof value.id !== "string" ||
                (!["boolean", "string"].includes(typeof value.value) &&
                  value.value !== null)
              )
                throw new Error("Bound run response required");
              questions.relayRespond(
                context.projectId,
                context.sessionId,
                value.runId,
                value.id,
                value.value as boolean | string | null,
                context.signal,
              );
            },
          },
        },
      },
    },
    tools: tools.map((tool) => ({
      ...tool,
      execute: (input, context) => {
        if (!host.command)
          throw new Error("Host command dispatcher unavailable");
        return host
          .command(context)
          .execute("pal.interaction.question.ask", input);
      },
    })),
  };
};
