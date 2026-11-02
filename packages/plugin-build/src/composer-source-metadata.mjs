/** Explicit producer publication; the identity binder and generic kernel never infer composer callbacks. */
export function publishComposerSourceMetadata(owner, declaration) {
  const result = structuredClone(declaration);
  result.contributions = (result.contributions ?? []).filter(
    (key) => key !== "composer",
  );
  result.provides ??= {};
  result.provides[`${owner}.composer-source`] = {
    contract: "pal.composer.source",
    apiVersion: 1,
    transport: "clone",
  };
  return inferComposerSourceMetadata(owner, result);
}
export function inferComposerSourceMetadata(owner, declaration) {
  const result = structuredClone(declaration);
  if (
    !Object.values(result.provides ?? {}).some(
      (offer) =>
        offer.contract === "pal.composer.source" && offer.apiVersion === 1,
    )
  )
    return result;
  result.permissions = [
    ...new Set([
      ...(result.permissions ?? []),
      "pal.composer.read",
      "pal.composer.coordinate",
    ]),
  ];
  result.optionalPermissions = [
    ...new Set([
      ...(result.optionalPermissions ?? []),
      "pal.composer.read",
      "pal.composer.coordinate",
    ]),
  ];
  result.requiresHost = {
    ...result.requiresHost,
    "pal.services.callerAuthority": 1,
    "pal.context.withCallPolicy": 1,
  };
  result.declarations ??= {};
  result.declarations.provides ??= {};
  const access = (result.declarations.provides.access ??= []);
  for (const [operation, title, zh, effect] of [
    ["catalog", "Read composer contributions", "读取输入贡献", "read"],
    ["call", "Invoke composer contributions", "调用输入贡献", "execute"],
  ]) {
    if (
      access.some(
        (entry) =>
          entry.target.kind === "service-method" &&
          entry.target.contract === "pal.composer.source" &&
          entry.target.operation === operation,
      )
    )
      continue;
    access.push({
      id: `${owner}.composer-source.${operation}`,
      title,
      description: title,
      locales: { zh: { title: zh, description: zh } },
      group: {
        id: "pal.composer",
        title: "Composer",
        locales: { zh: { title: "输入框" } },
      },
      effect,
      scope: "global",
      target: {
        kind: "service-method",
        contract: "pal.composer.source",
        operation,
      },
    });
  }
  return result;
}
