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
    ["remoteWorkspaceRead", "pal.workspaces.remote-read", "pal.fs.read"],
    ["remoteWorkspaceWrite", "pal.workspaces.remote-write", "pal.fs.write"],
    [
      "remoteWorkspaceProcess",
      "pal.workspaces.remote-process",
      "pal.process.spawn",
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
      "pal.context.catalog": 1,
      "pal.context.selectService": 1,
      "pal.context.lifetime": 2,
    },
  };
}
