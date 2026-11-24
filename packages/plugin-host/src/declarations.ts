import type {
  PluginContributions,
  PluginManifest,
  PluginUiContribution,
  PluginUiRenderer,
  PluginSlotContribution,
} from "@yomni/contracts";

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
export const isRendererBinding = (entry: PluginSlotContribution) =>
  "slot" in entry.target && entry.content.renderer === entry.id;

export function bindUiRenderers(
  manifest: PluginManifest,
  contributions: PluginContributions | void,
) {
  const result: (
    | { ui: PluginUiContribution }
    | {
        renderer: PluginUiRenderer;
        target: { slot: string; version: number };
        content: PluginSlotContribution["content"];
        commands?: readonly string[];
      }
  )[] = (contributions?.ui ?? []).map((ui) => ({ ui }));
  const named =
    manifest.declarations?.consumes?.slots?.filter(isRendererBinding) ?? [];
  const handlers = contributions?.renderers ?? [];
  if (
    handlers.length !== named.length ||
    new Set(handlers.map((handler) => handler.id)).size !== handlers.length
  )
    throw new Error("Registration does not match declarations: renderers");
  for (const entry of named) {
    const handler = handlers.find((item) => item.id === entry.id);
    if (
      !handler ||
      handler.id !== entry.content.renderer ||
      !("slot" in entry.target)
    )
      throw new Error(
        "Renderer must bind its own declared contribution ID to a named slot: " +
          entry.id,
      );
    for (const key of [
      "messagePresentation",
      "contentDirective",
      "sandboxDocuments",
    ] as const) {
      if ((handler[key] || undefined) !== (entry.content[key] || undefined))
        throw new Error(
          "Registration does not match declared renderer metadata: " + entry.id,
        );
    }
    result.push({
      renderer: handler,
      target: entry.target,
      content: entry.content,
      ...(entry.commands ? { commands: entry.commands } : {}),
    });
  }
  return result;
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
      (declarations.consumes?.slots ?? []).filter(
        (entry) => !isRendererBinding(entry),
      ),
      (contributions?.slotContributions ?? []).filter((entry) => {
        if (!isRendererBinding(entry)) return true;
        const declared = declarations.consumes?.slots?.find(
          (item) => item.id === entry.id,
        );
        if (!declared || canonical(entry) !== canonical(declared))
          throw new Error(
            "Registration does not match declarations: slot contributions",
          );
        return false;
      }),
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
