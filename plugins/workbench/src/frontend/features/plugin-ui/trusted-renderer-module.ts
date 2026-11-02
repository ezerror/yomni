import * as React from "react";
import { loadUiComponents } from "@anypal/ui/component-loaders";
type TrustedRenderer = {
  react: typeof React;
  uiMarkdownCss?: string;
  uiMarkdown?: typeof import("@anypal/ui/markdown");
  uiFull?: Partial<typeof import("@anypal/ui")>;
  uiToolExecution?: typeof import("@anypal/ui/tool-execution");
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
  const uiReferences = [
    ...source.matchAll(
      /__palTrustedRenderer\.uiFull(?:\.([A-Za-z_$][\w$]*))?/g,
    ),
  ];
  if (uiReferences.length) {
    // New bundles retain only the named exports they use. Previously published
    // bundles can still request the complete namespace through the same bridge.
    const components = uiReferences.every((match) => match[1])
      ? await loadUiComponents([
          ...new Set(uiReferences.map((match) => match[1]!)),
        ])
      : await import("@anypal/ui");
    // Read the current namespace after loading so concurrent renderers accumulate.
    shared.uiFull = { ...shared.uiFull, ...components };
  }
  if (/__palTrustedRenderer\.uiToolExecution/.test(source))
    shared.uiToolExecution = await import("@anypal/ui/tool-execution");
  if (/__palTrustedRenderer\.uiMarkdown\b/.test(source))
    shared.uiMarkdown = await import("@anypal/ui/markdown");
  if (/__palTrustedRenderer\.uiMarkdownCss/.test(source))
    shared.uiMarkdownCss = (
      await import("@anypal/ui/markdown.css?raw")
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
