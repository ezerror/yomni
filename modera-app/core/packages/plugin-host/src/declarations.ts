import type { PluginContributions, PluginManifest } from "@modera/contracts";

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
/** Metadata comes from the packaged manifest; handlers are the only runtime addition. */
export function validateDeclarations(
  manifest: PluginManifest,
  contributions: PluginContributions | void,
): void {
  const declarations = manifest.declarations;
  // Message mounting always needs a manifest opt-in, including legacy plugins
  // that omit the declarations block entirely.
  for (const contribution of contributions?.ui ?? []) {
    if (
      contribution.messagePresentation &&
      !declarations?.provides?.ui?.some(
        (entry) =>
          entry.id === contribution.id &&
          (entry.slot === "ui.panel" ? "panel" : entry.slot) ===
            contribution.slot &&
          entry.messagePresentation === true,
      )
    )
      throw new Error(
        `Undeclared message presentation: ${contribution.id}; add declarations.provides.ui.messagePresentation`,
      );
  }
  if (!declarations) return;
  const provides = declarations.provides;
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
        ({ run: _run, execute: _execute, ...metadata }) => metadata,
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
            c.slot === (d.slot === "ui.panel" ? "panel" : d.slot) &&
            (c.messagePresentation === true) ===
              (d.messagePresentation === true),
        ),
    )
  )
    throw new Error("Registration does not match declarations: ui");
}
