/** Tool-domain metadata is produced at build time; the generic host does not infer business services. */
export function inferToolProviderMetadata(owner, declaration) {
  const result = structuredClone(declaration);
  if ((result.contributions ?? []).includes("toolHooks")) {
    result.provides ??= {};
    result.declarations ??= {};
    result.declarations.provides ??= {};
    const access = (result.declarations.provides.access ??= []);
    for (const [name, permission, contract, title, zh] of [
      [
        "guards",
        "pal.tools.intercept",
        "pal.tools.guards",
        "Tool policies",
        "工具策略",
      ],
      [
        "results",
        "pal.runs.observe",
        "pal.tools.results",
        "Tool results",
        "工具结果",
      ],
    ]) {
      if (!result.permissions?.includes(permission)) continue;
      result.provides[`${owner}.tool-${name}`] ??= {
        contract,
        apiVersion: 1,
        transport: "reference",
      };
      for (const [operation, verb, zhVerb, effect] of [
        ["catalog", "Read", "读取", "read"],
        ["invoke", "Invoke", "调用", name === "guards" ? "execute" : "observe"],
      ]) {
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
          id: `${owner}.tool-${name}.${operation}`,
          title: `${verb} ${title.toLowerCase()}`,
          description: `${verb} ${title.toLowerCase()}`,
          locales: {
            zh: { title: `${zhVerb}${zh}`, description: `${zhVerb}${zh}` },
          },
          group: {
            id: "pal.tools",
            title: "Tools",
            locales: { zh: { title: "工具" } },
          },
          effect,
          scope: "global",
          target: { kind: "service-method", contract, operation },
        });
      }
    }
    result.requiresHost = {
      ...result.requiresHost,
      "pal.services.callerAuthority": 1,
      "pal.context.withCallPolicy": 1,
    };
  }
  if (
    result.tools?.length ||
    Object.values(result.provides ?? {}).some((offer) =>
      ["pal.tools.provider", "pal.tools.guards", "pal.tools.results"].includes(
        offer.contract,
      ),
    )
  )
    result.contributions = [
      ...new Set([
        ...(result.contributions ?? []).filter(
          (key) => !["tools", "toolHooks"].includes(key),
        ),
        "services",
      ]),
    ];
  const contract = "pal.tools.provider";
  if (
    !result.tools?.length &&
    !Object.values(result.provides ?? {}).some(
      (offer) => offer.contract === contract,
    )
  )
    return result;
  result.requiresHost = {
    ...result.requiresHost,
    "pal.services.callerAuthority": 1,
    "pal.context.withCallPolicy": 1,
    "pal.context.lifetime": 2,
  };
  result.requiresHost["pal.context.selectService"] = 1;
  result.consumes ??= {};
  result.consumes.toolAuthorizations ??= {
    contract: "pal.tools.authorizations",
    apiVersion: 1,
    transport: "reference",
    optional: true,
    autoBind: true,
    bindingMode: "dynamic",
  };
  result.provides ??= {};
  if (
    !Object.values(result.provides).some((offer) => offer.contract === contract)
  )
    result.provides[`${owner}.tools`] = {
      contract,
      apiVersion: 1,
      transport: "reference",
    };
  result.declarations ??= {};
  result.declarations.provides ??= {};
  const access = (result.declarations.provides.access ??= []);
  const group = {
    id: "pal.tools",
    title: "Tools",
    locales: { zh: { title: "工具" } },
  };
  for (const [operation, title, zh, effect] of [
    ["catalog", "Read provided tools", "读取所提供的工具", "read"],
    ["validate", "Validate a tool call", "校验工具调用", "read"],
    ["prepare", "Prepare a tool call", "准备工具调用", "execute"],
    ["execute", "Execute a prepared tool", "执行已准备的工具", "execute"],
    [
      "releasePrepared",
      "Release a tool preparation",
      "释放工具准备资源",
      "execute",
    ],
    ["preview", "Preview tool input", "预览工具输入", "read"],
    [
      "resultAvailable",
      "Check retained tool access",
      "检查工具结果访问权限",
      "read",
    ],
  ]) {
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
      id: `${owner}.tools.${operation.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
      title,
      description: title,
      group,
      locales: { zh: { title: zh, description: zh } },
      effect,
      scope: "global",
      target: { kind: "service-method", contract, operation },
    });
  }
  return result;
}

/** Tool producers publish ordinary service metadata at their explicit SDK boundary. */
export function hasToolProvider(declaration) {
  return (
    !!declaration.tools?.length ||
    (declaration.contributions ?? []).includes("toolHooks") ||
    Object.values(declaration.provides ?? {}).some((offer) =>
      ["pal.tools.provider", "pal.tools.guards", "pal.tools.results"].includes(
        offer.contract,
      ),
    )
  );
}
