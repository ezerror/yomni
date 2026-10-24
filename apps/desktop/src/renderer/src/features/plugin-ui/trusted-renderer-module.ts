import * as React from "react";
type TrustedRenderer = {
  react: typeof React;
  uiMarkdownCss?: string;
  uiMarkdown?: typeof import("@pal/ui/markdown");
  uiFull?: typeof import("@pal/ui");
  uiToolExecution?: typeof import("@pal/ui/tool-execution");
};
/** Shared loader for existing host renderers and UI slot modules. No component registry. */
export async function loadTrustedComponent(
  source: string,
  name = "default",
): Promise<unknown> {
  const started = performance.now();
  const bridge = globalThis as typeof globalThis & {
    __palTrustedRenderer?: TrustedRenderer;
  };
  const shared = bridge.__palTrustedRenderer ?? { react: React };
  bridge.__palTrustedRenderer = shared;
  if (/__palTrustedRenderer\.uiFull/.test(source))
    shared.uiFull = await import("@pal/ui");
  if (/__palTrustedRenderer\.uiToolExecution/.test(source))
    shared.uiToolExecution = await import("@pal/ui/tool-execution");
  if (/__palTrustedRenderer\.uiMarkdown/.test(source))
    shared.uiMarkdown = await import("@pal/ui/markdown");
  if (/__palTrustedRenderer\.uiMarkdownCss/.test(source))
    shared.uiMarkdownCss = (
      await import("@pal/ui/markdown.css?raw")
    ).default;
  const uiReady = performance.now();
  performance.measure("pal:trusted-renderer:ui", {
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
    performance.measure("pal:trusted-renderer:module", {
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
