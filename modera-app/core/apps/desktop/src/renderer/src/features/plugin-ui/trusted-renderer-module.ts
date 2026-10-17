import * as React from "react";
type TrustedRenderer = {
  react: typeof React;
  uiMarkdownCss?: string;
  uiMarkdown?: typeof import("@modera/ui/markdown");
  uiFull?: typeof import("@modera/ui");
  uiToolExecution?: typeof import("@modera/ui/tool-execution");
};
/** Shared loader for existing host renderers and UI slot modules. No component registry. */
export async function loadTrustedComponent(
  source: string,
  name = "default",
): Promise<unknown> {
  const started = performance.now();
  const bridge = globalThis as typeof globalThis & {
    __palTrustedRenderer?: TrustedRenderer;
    __moderaTrustedRenderer?: TrustedRenderer;
  };
  const shared = bridge.__palTrustedRenderer ??
    bridge.__moderaTrustedRenderer ?? { react: React };
  bridge.__palTrustedRenderer = shared;
  // Compatibility for bundled plugins that have not migrated yet. One React/UI instance.
  bridge.__moderaTrustedRenderer = shared;
  if (/__(?:pal|modera)TrustedRenderer\.uiFull/.test(source))
    shared.uiFull = await import("@modera/ui");
  if (/__(?:pal|modera)TrustedRenderer\.uiToolExecution/.test(source))
    shared.uiToolExecution = await import("@modera/ui/tool-execution");
  if (/__(?:pal|modera)TrustedRenderer\.uiMarkdown/.test(source))
    shared.uiMarkdown = await import("@modera/ui/markdown");
  if (/__(?:pal|modera)TrustedRenderer\.uiMarkdownCss/.test(source))
    shared.uiMarkdownCss = (
      await import("@modera/ui/markdown.css?raw")
    ).default;
  const uiReady = performance.now();
  performance.measure("modera:trusted-renderer:ui", {
    start: started,
    end: uiReady,
  });
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  try {
    const loaded = (await import(/* @vite-ignore */ url)) as Record<
      string,
      unknown
    >;
    performance.measure("modera:trusted-renderer:module", {
      start: uiReady,
      end: performance.now(),
    });
    const component = loaded[name];
    if (
      typeof component !== "function" &&
      !(component && typeof component === "object" && "$$typeof" in component)
    )
      throw new Error("Invalid plugin component export: " + name);
    return component;
  } finally {
    URL.revokeObjectURL(url);
  }
}
