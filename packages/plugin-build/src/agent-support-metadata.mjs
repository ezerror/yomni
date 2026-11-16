/** Domain declarations are compiled into ordinary services, never interpreted by the kernel. */
export const supportProviderKinds = {
  context: [
    "yomni.agent-support.context-provider",
    "read",
    [["collect", "Collect relevant context", "收集相关上下文", "read"]],
  ],
  prompts: [
    "yomni.agent-support.prompt-provider",
    "read",
    [
      ["catalog", "Read prompt declarations", "读取提示词声明", "read"],
      ["provide", "Read a prompt section", "读取提示词片段", "read"],
    ],
  ],
  promptEditor: [
    "yomni.agent-support.prompt-editor-provider",
    "intercept",
    [["edits", "Read prompt overrides", "读取提示词覆盖", "read"]],
  ],
  hooks: [
    "yomni.agent-support.prompt-hook-provider",
    "intercept",
    [
      ["catalog", "Read prompt hooks", "读取消息拦截声明", "read"],
      ["beforePrompt", "Evaluate a prompt hook", "检查消息拦截条件", "execute"],
    ],
  ],
  lifecycle: [
    "yomni.agent-support.lifecycle-provider",
    "observe",
    [
      ["catalog", "Read lifecycle observers", "读取生命周期订阅声明", "read"],
      [
        "sessionCreated",
        "Observe a new conversation",
        "处理新会话通知",
        "write",
      ],
      ["runFinished", "Observe a finished run", "处理运行结束通知", "write"],
    ],
  ],
  changes: [
    "yomni.agent-support.change-provider",
    "manage",
    [
      [
        "begin",
        "Capture initial workspace state",
        "记录工作区初始状态",
        "write",
      ],
      ["finish", "Compare final workspace state", "比较工作区最终状态", "read"],
      ["dispose", "Release a change capture", "释放变更记录资源", "write"],
    ],
  ],
  cleanups: [
    "yomni.agent-support.cleanup-provider",
    "manage",
    [
      [
        "deliver",
        "Remove deleted conversation data",
        "清理已删除会话的数据",
        "write",
      ],
    ],
  ],
  observations: [
    "yomni.agent-support.observation-provider",
    "observe",
    [
      ["catalog", "Read completion observers", "读取运行完成订阅声明", "read"],
      ["deliver", "Process a completed run", "处理已完成的运行", "write"],
      ["schedule", "Update observation timing", "更新后续处理时间", "write"],
    ],
  ],
  workspace: [
    "yomni.agent-support.workspace-preparation-provider",
    "manage",
    [
      ["plan", "Plan workspace preparation", "规划工作区准备操作", "read"],
      ["prepare", "Prepare a workspace", "准备工作区", "execute"],
    ],
  ],
};

export function hasAgentSupportProvider(declaration) {
  const families = new Set(
    Object.values(supportProviderKinds).map(([contract]) => contract),
  );
  return Object.values(declaration.provides ?? {}).some((offer) =>
    families.has(offer.contract),
  );
}

/** Explicit source migration/build helper; it never changes an unconverted plugin by itself. */
export function publishAgentSupportMetadata(owner, declaration) {
  const result = structuredClone(declaration);
  const contributions = new Set(result.contributions ?? []);
  const kinds = new Set();
  for (const [contribution, provided] of [
    ["contextProviders", ["context"]],
    ["promptPolicy", ["prompts"]],
    ["promptEditor", ["promptEditor"]],
    ["runHooks", ["hooks", "lifecycle"]],
    ["runChanges", ["changes"]],
    ["sessionDeleted", ["cleanups"]],
    ["runCompleted", ["observations"]],
    ["observationSchedule", ["observations"]],
  ])
    if (contributions.has(contribution))
      for (const kind of provided) kinds.add(kind);
  if (result.promptSections?.length) kinds.add("prompts");
  result.provides ??= {};
  for (const kind of kinds) {
    const [contract] = supportProviderKinds[kind];
    if (
      !Object.values(result.provides).some(
        (offer) => offer.contract === contract,
      )
    )
      result.provides[`${owner}.agent-support.${kind}`] = {
        contract,
        apiVersion: 1,
      };
  }
  return inferAgentSupportMetadata(owner, result);
}

/** Explicit provider offers opt in until the coordinated product cutover. */
export function inferAgentSupportMetadata(owner, declaration) {
  const result = structuredClone(declaration);
  const offers = Object.values(result.provides ?? {});
  const kinds = Object.values(supportProviderKinds).filter(([contract]) =>
    offers.some((offer) => offer.contract === contract),
  );
  if (!kinds.length) return result;
  result.requiresHost = {
    ...result.requiresHost,
    "yomni.context.catalog": 1,
    "yomni.context.lifetime": 2,
    "yomni.context.withCallPolicy": 1,
    "yomni.services.callerAuthority": 1,
  };
  result.permissions = [
    ...new Set([
      ...(result.permissions ?? []),
      ...kinds.map(([, permission]) => `yomni.agent-support.${permission}`),
    ]),
  ];
  result.optionalPermissions = [
    ...new Set([
      ...(result.optionalPermissions ?? []),
      ...kinds.map(([, permission]) => `yomni.agent-support.${permission}`),
    ]),
  ];
  result.declarations ??= {};
  result.declarations.provides ??= {};
  const access = (result.declarations.provides.access ??= []);
  for (const [contract, , methods] of kinds)
    for (const [operation, title, zh, effect] of methods) {
      if (
        access.some(
          (entry) =>
            entry.target.kind === "service-method" &&
            entry.target.contract === contract &&
            entry.target.operation === operation,
        )
      )
        continue;
      access.push({
        id: `${owner}.support.${contract.split(".").at(-1)}.${operation.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
        title,
        description: title,
        locales: { zh: { title: zh, description: zh } },
        group: {
          id: "yomni.agent-support",
          title: "Agent support",
          locales: { zh: { title: "运行扩展" } },
        },
        effect,
        scope: "global",
        target: { kind: "service-method", contract, operation },
      });
    }
  if (
    result.permissions.includes("yomni.models.generate") &&
    offers.some(
      (offer) => offer.contract === supportProviderKinds.observations[0],
    )
  ) {
    result.requiresHost["yomni.context.selectService"] = 1;
    result.consumes = {
      ...result.consumes,
      observationGeneration: {
        contract: "yomni.runs.observation-generation",
        apiVersion: 1,
        optional: true,
        autoBind: true,
        bindingMode: "dynamic",
      },
    };
  }
  result.contributions = [
    ...new Set([
      ...(result.contributions ?? []).filter(
        (key) =>
          ![
            "contextProviders",
            "promptSections",
            "promptPolicy",
            "promptEditor",
            "runHooks",
            "runChanges",
            "sessionDeleted",
            "runCompleted",
            "observationSchedule",
          ].includes(key),
      ),
      "services",
    ]),
  ];
  return result;
}
