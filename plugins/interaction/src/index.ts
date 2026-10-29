import manifest from "../pal-manifest.json";
import {
  definePlugin,
  declaredTool,
  type PluginModule,
} from "@anypal/plugin-sdk";
import { normalizeQuestion, Questions } from "./questions";
const definition = declaredTool(manifest, "ask_user_question");
const approvalDefinition = declaredTool(manifest, "approve_plan");
export const activate: PluginModule["activate"] = async (host) => {
  const questions = new Questions(host);
  const tools: import("@anypal/plugin-sdk").ToolContribution[] = [
    {
      definition: approvalDefinition,
      async prepare(input) {
        const plan = (input as { plan?: unknown })?.plan;
        if (typeof plan !== "string" || !plan.trim() || plan.length > 100000)
          throw new Error("A complete plan is required");
        return {
          input: { plan: plan.trim() },
          preview: null,
          executionTimeoutMs: 1800000,
        };
      },
      async execute(input, context) {
        const answer = await questions.ask(
          {
            questions: [
              {
                id: "plan",
                title: "Approve execution of this plan?",
                options: [
                  { id: "approve", title: "Approve and execute" },
                  { id: "continue", title: "Keep planning" },
                ],
                skippable: false,
              },
            ],
          },
          context,
          (input as { plan: string }).plan,
        );
        return {
          approved:
            answer.answered &&
            !answer.cancelled &&
            answer.responses[0]?.selectedIds.includes("approve") === true,
          feedback: answer.responses[0]?.otherText ?? "",
        };
      },
    },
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
          if (declaration.id === "pal.interaction.plan.request")
            return tools[0]!.execute(input, execution.context);
          if (declaration.id === "pal.interaction.question.ask")
            return tools[1]!.execute(input, execution.context);
          const { request, context } = execution;
          if (
            !request.toolCallId ||
            !request.tool ||
            !["ask_user_question", "approve_plan"].includes(
              request.tool.name,
            ) ||
            request.approvalId
          )
            throw new Error("Interaction presentation binding required");
          const snapshot = questions.snapshot(request.toolCallId, context);
          if (declaration.id.endsWith(".respond")) {
            if (request.tool.result !== undefined)
              throw new Error("Interaction is no longer pending");
            const action = input as { action: string; value?: string };
            if (request.tool.name === "approve_plan") {
              if (!["approve", "continue"].includes(action.action))
                throw new Error("Invalid plan action");
              questions.respond(
                request.toolCallId,
                JSON.stringify({
                  answers: {
                    plan: {
                      questionId: "plan",
                      selectedIds: [action.action],
                      otherText:
                        action.action === "continue"
                          ? (action.value ?? "")
                          : "",
                    },
                  },
                }),
                context,
              );
            } else {
              if (!["answer", "cancel"].includes(action.action))
                throw new Error("Invalid question action");
              questions.respond(
                request.toolCallId,
                action.value,
                context,
                action.action === "cancel",
              );
            }
            return { ok: true };
          }
          if (request.tool.name === "approve_plan") {
            const result = request.tool.result
              ? (JSON.parse(request.tool.result) as { approved?: boolean })
              : undefined;
            if (!snapshot && !result)
              throw new Error("Plan approval is no longer available");
            return { approved: result?.approved ?? null };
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
  const ids = ["pal.interaction.plan.request", "pal.interaction.question.ask"];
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
    tools: tools.map((tool, index) => ({
      ...tool,
      execute: (input, context) => {
        if (!host.command)
          throw new Error("Host command dispatcher unavailable");
        return host.command(context).execute(ids[index]!, input);
      },
    })),
  };
};
