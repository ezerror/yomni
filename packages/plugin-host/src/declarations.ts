import type { PluginContributions, PluginManifest } from "@anypal/contracts";

export function requirePluginDeclarations(manifest: PluginManifest) {
  if (!manifest.declarations)
    throw new Error(
      "Plugin declarations required: manifest.declarations must be provided before activation",
    );
  return manifest.declarations;
}

function canonical(value: unknown): string {
  if (Array.isArray(value))
    return JSON.stringify(value.map((v) => JSON.parse(canonical(v))));
  if (value && typeof value === "object")
    return JSON.stringify(
      Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, JSON.parse(canonical(v))]),
      ),
    );
  return JSON.stringify(value ?? null);
}
/** Metadata comes from the packaged manifest; handlers are runtime additions. */
export function validateDeclarations(
  manifest: PluginManifest,
  contributions: PluginContributions | void,
): void {
  const declarations = requirePluginDeclarations(manifest);
  // Message mounting additionally requires an explicit UI entry opt-in.
  for (const contribution of contributions?.ui ?? []) {
    if (
      contribution.messagePresentation &&
      !declarations.provides?.ui?.some(
        (entry) =>
          entry.id === contribution.id &&
          entry.slot === contribution.slot &&
          entry.messagePresentation === true,
      )
    )
      throw new Error(
        `Undeclared message presentation: ${contribution.id}; add declarations.provides.ui.messagePresentation`,
      );
  }
  const provides = declarations.provides;
  for (const access of provides?.access ?? []) {
    const target = access.target;
    if (target.kind !== "service-method" && target.kind !== "service-event")
      continue;
    const services = Object.values(contributions?.services ?? {}).filter(
      (service) => service.contract === target.contract,
    );
    if (
      !services.some((service) =>
        Object.hasOwn(
          target.kind === "service-method"
            ? service.methods
            : (service.events ?? {}),
          target.operation,
        ),
      )
    )
      throw new Error(`Access target operation is not provided: ${access.id}`);
  }
  for (const [expected, actual, label] of [
    [
      provides?.capabilities ?? [],
      contributions?.capabilities ?? [],
      "capabilities",
    ],
    [provides?.providers ?? [], contributions?.providers ?? [], "providers"],
    [
      provides?.commands ?? [],
      (contributions?.commands ?? []).map(
        ({ run: _run, resolveAccountMenu: _resolveAccountMenu, ...metadata }) =>
          metadata,
      ),
      "commands",
    ],
    [
      provides?.permissions ?? [],
      contributions?.permissions ?? [],
      "permissions",
    ],
    [provides?.slots ?? [], contributions?.slots ?? [], "slots"],
    [provides?.kinds ?? [], contributions?.kinds ?? [], "kinds"],
    [
      declarations.consumes?.slots ?? [],
      contributions?.slotContributions ?? [],
      "slot contributions",
    ],
  ] as const) {
    if (canonical(expected) !== canonical(actual))
      throw new Error("Registration does not match declarations: " + label);
  }
  const ui = provides?.ui ?? [];
  if (
    ui.length !== (contributions?.ui?.length ?? 0) ||
    ui.some(
      (d) =>
        !contributions?.ui?.some(
          (c) =>
            c.id === d.id &&
            c.slot === d.slot &&
            (c.messagePresentation === true) ===
              (d.messagePresentation === true) &&
            c.contentDirective === d.contentDirective &&
            (c.sandboxDocuments === true) === (d.sandboxDocuments === true),
        ),
    )
  )
    throw new Error("Registration does not match declarations: ui");
}
