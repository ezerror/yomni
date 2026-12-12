import type {
  ConversationExecutionBinding,
  ConversationExecutorDefinition,
  ConversationExecutorRef,
  StartRunInput,
  ToolContext,
} from "./domain";
import type { DelegationService } from "./delegation-service";
import { reportingManagers } from "./team-reporting";
export type ResolveConversationExecutor = (
  reference: ConversationExecutorRef,
  context: ToolContext,
) => Promise<{ owner: string; definition: ConversationExecutorDefinition }>;

export async function prepareConversationExecution(
  input: StartRunInput,
  stored: ConversationExecutionBinding | undefined,
  resolve: ResolveConversationExecutor | undefined,
  delegation: Pick<DelegationService, "resolveExecution">,
  context: ToolContext,
): Promise<ConversationExecutionBinding | undefined> {
  if (input.turnExecutor && (stored || input.executor))
    throw new Error("A turn cannot replace a bound assistant");
  if (stored) {
    if (
      input.executor &&
      (input.executor.source !== stored.reference.source ||
        input.executor.id !== stored.reference.id)
    )
      throw new Error("当前会话已绑定智能体，请新建会话后切换");
    // Explicitly selecting the same reference can adopt a provider's latest policy
    // for older snapshots which predate policyMode. New snapshots always store it.
    const current =
      stored.policyMode === undefined && input.executor && resolve
        ? await resolve(stored.reference, context)
        : undefined;
    if (
      stored.policyMode === "latest" ||
      current?.definition.policyMode === "latest"
    ) {
      if (!resolve) throw new Error("Executor provider unavailable");
      return prepareConversationExecution(
        { ...input, executor: stored.reference },
        undefined,
        async (reference, scoped) => {
          const resolved = current ?? (await resolve(reference, scoped));
          if (resolved.owner !== stored.owner)
            throw new Error("Executor provider ownership changed");
          if (resolved.definition.kind === "default")
            throw new Error("The bound executor no longer defines a role");
          return resolved;
        },
        delegation,
        context,
      );
    }
    if (stored.modelPolicy !== "conversation") return stored;
    const execution = await delegation.resolveExecution(
      {
        id: "primary",
        name: stored.name,
        prompt: stored.execution.prompt,
        tools: stored.execution.toolIds,
        limits: stored.execution.limits,
        selection: input.selection,
      },
      input.selection,
      context,
      undefined,
      "primary",
    );
    return {
      ...stored,
      execution: { ...stored.execution, selection: execution.selection },
    };
  }
  const reference = input.turnExecutor ?? input.executor;
  if (!reference) return undefined;
  if (!resolve) throw new Error("智能体目录暂不可用，请稍后重试");
  const { owner, definition } = await resolve(reference, context);
  if (input.turnExecutor && definition.kind !== "agent")
    throw new Error("Choose an individual assistant for this turn");
  const reportsTo = structuredClone(definition.reportsTo);
  const managers = reportingManagers(
    { ...definition, reportsTo },
    definition.role?.id,
  );
  if (
    managers &&
    (definition.members ?? []).some(({ id }) => id === definition.id)
  )
    throw new Error("Invalid team reporting relationships");
  if (definition.kind === "default") return undefined;
  if (!definition.role) throw new Error("智能体配置缺少工作指令，请检查配置");
  try {
    const execution = await delegation.resolveExecution(
      input.turnExecutor || definition.modelPolicy === "conversation"
        ? { ...definition.role, selection: input.selection }
        : definition.role,
      input.selection,
      context,
      undefined,
      "primary",
    );
    const members = await Promise.all(
      (input.turnExecutor ? [] : definition.members ?? []).map(async (member) => {
        const effective = await delegation.resolveExecution(
          member,
          execution.selection,
          context,
          undefined,
          "member",
        );
        return {
          ...member,
          tools: effective.toolIds,
          selection: effective.selection,
          limits: effective.limits,
        };
      }),
    );
    context.signal.throwIfAborted();
    return {
      reference: { ...reference },
      owner,
      name: definition.name,
      kind: definition.kind,
      ...(definition.icon ? { icon: definition.icon } : {}),
      revision: definition.revision,
      ...(definition.modelPolicy
        ? { modelPolicy: definition.modelPolicy }
        : {}),
      policyMode: definition.policyMode ?? "snapshot",
      execution,
      members,
      ...(managers ? { reportsTo } : {}),
    };
  } catch (error) {
    context.signal.throwIfAborted();
    console.warn("Executor policy preparation failed", error);
    throw new Error(
      "无法启动此智能体，请检查配置的模型和工具；当前仅支持由宿主运行的 API 模型",
    );
  }
}
