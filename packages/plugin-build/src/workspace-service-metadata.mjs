/** Explicit opt-in for backend workspace routing; local paths keep using Node primitives. */
export function publishWorkspaceServiceMetadata(owner, declaration) {
  const permissions = new Set([
    ...(declaration.permissions ?? []),
    ...(declaration.tools ?? []).flatMap(
      (tool) => tool.requiredPermissions ?? [],
    ),
    ...(declaration.declarations?.provides?.commands ?? []).flatMap(
      (command) => command.requiredPermissions ?? [],
    ),
  ]);
  const consumes = { ...declaration.consumes };
  for (const [alias, contract, permission] of [
    ["remoteWorkspaceRead", "yomni.workspaces.remote-read", "yomni.fs.read"],
    ["remoteWorkspaceWrite", "yomni.workspaces.remote-write", "yomni.fs.write"],
    [
      "remoteWorkspaceProcess",
      "yomni.workspaces.remote-process",
      "yomni.process.spawn",
    ],
  ])
    if (permissions.has(permission))
      consumes[alias] = {
        contract,
        apiVersion: 1,
        transport: "reference",
        optional: true,
        autoBind: true,
        bindingMode: "dynamic",
      };
  return {
    ...declaration,
    consumes,
    requiresHost: {
      ...declaration.requiresHost,
      "yomni.context.catalog": 1,
      "yomni.context.selectService": 1,
      "yomni.context.lifetime": 2,
    },
  };
}
