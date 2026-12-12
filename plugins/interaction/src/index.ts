import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import manifest from "../yomni-manifest.json";
import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import { declaredTool } from "@yomni/plugin-sdk/agent";
import { normalizeQuestion, Questions } from "./questions";
import { NOTIFICATION_REQUESTS } from "@yomni/contracts/notifications-entry";
const definition = declaredTool(manifest, "ask_user_question");
const activateContributions: PluginModule["activate"] = async (host) => {
  const questions = new Questions(host);
  const tools: import("@yomni/plugin-sdk/agent").ToolContribution[] = [
    {
      definition,
      async prepare(input) {
        return {
          input: normalizeQuestion(input),
          preview: null,
          executionTimeoutMs: 1800000,
        };
      },
      async execute(input, context) {
        const answer = await questions.ask(input, context);
        const userAttachments = answer.responses.flatMap(response => response.attachments ?? []);
        return userAttachments.length ? { ...answer, userAttachments } : answer;
      },
    },
  ];
  const registered = await definePlugin((yomni) => {
    for (const slot of manifest.declarations.consumes.slots)
      yomni.slots.contribute(slot);
    for (const declaration of manifest.declarations.provides.commands)
      yomni.command.register({
        ...declaration,
        visibility: declaration.visibility as "private",
        inputSchema: declaration.inputSchema,
        async run(input, execution) {
          const { request, context } = execution;
          if (
            !request.toolCallId ||
            !request.tool ||
            request.tool.name !== "ask_user_question" ||
            request.approvalId
          )
            throw new Error("Interaction presentation binding required");
          const presentationContext = questions.presentationContext(
            request.toolCallId,
            context,
          );
          const snapshot = questions.snapshot(
            request.toolCallId,
            presentationContext,
          );
          if (declaration.id.endsWith(".pick-files") || declaration.id.endsWith(".draft")) {
            const { draftId } = input as { draftId: string };
            if (request.tool.result !== undefined || !snapshot?.question.questions.some(q => q.attachmentDraftId === draftId))
              throw new Error("This question has ended.");
            if (declaration.id.endsWith(".draft"))
              return questions.draft(draftId, (input as {answer?:unknown}).answer);
            return questions.pickFiles(draftId, () => execution.command.execute("yomni.picker.files", { multiple: true }));
          }
          if (declaration.id.endsWith(".respond")) {
            if (request.tool.result !== undefined)
              throw new Error("Interaction is no longer pending");
            const action = input as { action: string; value?: string };
            if (!["answer", "cancel"].includes(action.action))
              throw new Error("Invalid question action");
            await questions.respond(
              request.toolCallId,
              action.value,
              presentationContext,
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
      "yomni.interaction.question-files": {
        contract: "yomni.questions.attachments", apiVersion: 1,
        methods: { draft: {
          requiredPermissions: ["yomni.fs.read", "yomni.fs.write"],
          async call(input) {
            const {draftId, answer} = input as {draftId:string; answer?:unknown};
            return questions.draft(draftId,answer);
          }
        }, pick: {
          requiredPermissions: ["yomni.fs.read", "yomni.fs.write"],
          async call(input) {
            const { draftId } = input as { draftId?: string };
            if (typeof draftId !== "string" || !host.command) throw new Error("Choose files in the active question.");
            return questions.pickFiles(draftId, () => host.command!().execute("yomni.picker.files", { multiple: true }));
          }
        }}
      },
      "yomni.interaction.notification-requests": {
        ...NOTIFICATION_REQUESTS,
        methods: {
          list: {
            requiredPermissions: ["yomni.notifications.read"],
            call: async () => questions.requests(),
          },
          respond: {
            requiredPermissions: ["yomni.notifications.manage"],
            call: async (input, context) =>
              questions.respondRequest(input, context),
          },
        },
        events: {
          changed: {
            requiredPermissions: ["yomni.notifications.read"],
            subscribe: (emit) => questions.subscribe(() => emit({})),
          },
        },
      },
      "yomni.interaction.questions": {
        contract: "yomni.run.questions",
        apiVersion: 1,
        methods: {
          list: {
            requiredPermissions: ["yomni.runs.interact"],
            async call(input, context) {
              const value = input as { sessionId?: unknown; runId?: unknown };
              if (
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
            requiredPermissions: ["yomni.runs.interact"],
            async call(input, context) {
              const value = input as {
                sessionId?: unknown;
                runId?: unknown;
                id?: unknown;
                value?: unknown;
              };
              if (
                !context.sessionId ||
                value?.sessionId !== context.sessionId ||
                typeof value.runId !== "string" ||
                typeof value.id !== "string" ||
                (!["boolean", "string"].includes(typeof value.value) &&
                  value.value !== null)
              )
                throw new Error("Bound run response required");
              await questions.relayRespond(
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
    tools,
  };
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
