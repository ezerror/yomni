import * as React from "react";
import { loadUiComponents } from "./component-loaders.js";
import type { ApplicationPlatform } from "@anypal/contracts/platform-window";

type SharedModules = {
  react?: typeof React;
  uiFull?: Partial<typeof import("./index.js")>;
  uiMarkdownCss?: string;
  uiMarkdown?: typeof import("./markdown.js");
  uiToolExecution?: typeof import("./tool-execution.js");
  reactDom?: unknown;
  reactI18next?: unknown;
  i18next?: unknown;
  uiRuntime?: Readonly<Record<string, unknown>>;
};
const moduleCaches = new WeakMap<
  SharedModules,
  Map<string, Promise<Record<string, unknown>>>
>();

function sharedModules(): SharedModules {
  const global = globalThis as typeof globalThis & {
    __palTrustedRenderer?: SharedModules;
  };
  const shared = (global.__palTrustedRenderer ??= {});
  shared.react ??= React;
  return shared;
}

/** The application supplies shared library instances; each plugin keeps its own platform. */
export function configurePluginModules(modules: Partial<SharedModules>): void {
  Object.assign(sharedModules(), modules);
}

async function importPluginModule(
  source: string,
  shared: SharedModules,
): Promise<Record<string, unknown>> {
  const references = [
    ...source.matchAll(
      /__palTrustedRenderer\.uiFull(?:\.([A-Za-z_$][\w$]*))?/g,
    ),
  ];
  if (references.length) {
    const components = references.every((match) => match[1])
      ? await loadUiComponents([
          ...new Set(references.map((match) => match[1]!)),
        ])
      : await import("./index.js");
    // Concurrent component requests accumulate in the same public namespace.
    shared.uiFull = { ...shared.uiFull, ...components };
  }
  if (/__palTrustedRenderer\.uiToolExecution/.test(source))
    shared.uiToolExecution = await import("./tool-execution.js");
  if (/__palTrustedRenderer\.uiMarkdown\b/.test(source))
    shared.uiMarkdown = await import("./markdown.js");
  if (/__palTrustedRenderer\.uiMarkdownCss/.test(source))
    shared.uiMarkdownCss = (await import("./markdown.css?raw")).default;
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  try {
    return (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function loadPluginComponent(
  source: string,
  name = "default",
  platform?: ApplicationPlatform,
): Promise<unknown> {
  const shared = sharedModules();
  let modules = moduleCaches.get(shared);
  if (!modules) {
    modules = new Map();
    moduleCaches.set(shared, modules);
  }
  let pending = modules.get(source);
  if (!pending) {
    pending = importPluginModule(source, shared);
    modules.set(source, pending);
    void pending.catch(() => modules.delete(source));
  }
  const module = await pending;
  // The namespace is reusable; each factory call still owns its current platform.
  const exports =
    typeof module.createPalFrontendModule === "function"
      ? module.createPalFrontendModule(
          platform ??
            (globalThis as { palPlatform?: ApplicationPlatform }).palPlatform,
        )
      : module;
  const component = exports[name];
  if (
    typeof component !== "function" &&
    !(component && typeof component === "object" && "$$typeof" in component)
  )
    throw new Error("Invalid plugin component export: " + name);
  const styles = Array.isArray(exports.__palModuleStyles)
    ? [...new Set(exports.__palModuleStyles as string[])].join("\n")
    : "";
  if (!styles) return component;
  const Component = component as React.ElementType;
  return function StyledPluginComponent(props: Record<string, unknown>) {
    return React.createElement(
      React.Fragment,
      null,
      React.createElement("style", null, styles),
      React.createElement(Component, props),
    );
  };
}
