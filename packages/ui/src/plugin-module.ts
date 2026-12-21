import * as React from "react";
import { loadUiComponents } from "./component-loaders.js";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";

type SharedModules = {
  react?: typeof React;
  uiFull?: Partial<typeof import("./index.js")>;
  uiMarkdownCss?: string;
  uiStylesCss?: string;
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
    __yomniTrustedRenderer?: SharedModules;
  };
  const shared = (global.__yomniTrustedRenderer ??= {});
  shared.react ??= React;
  return shared;
}

/** The application supplies shared library instances; each plugin keeps its own platform. */
export function configurePluginModules(modules: Partial<SharedModules>): void {
  const shared = sharedModules();
  preparing.delete(shared);
  Object.assign(shared, modules);
}

async function loadDependencies(
  source: string,
  shared: SharedModules,
): Promise<void> {
  const imports = source.startsWith("// yomni-shared-imports-v1 ")
    ? source.slice(0, source.indexOf("\n"))
    : source;
  const references = [
    ...imports.matchAll(
      /__yomniTrustedRenderer\.uiFull(?:\.([A-Za-z_$][\w$]*))?/g,
    ),
  ];
  const markdown = /__yomniTrustedRenderer\.uiMarkdown\b/.test(imports);
  const [components, tools, markdownModule, markdownCss, stylesCss] = await Promise.all([
    !references.length
      ? undefined
      : references.every((match) => match[1])
        ? loadUiComponents([...new Set(references.map((match) => match[1]!))])
        : import("./index.js"),
    /__yomniTrustedRenderer\.uiToolExecution/.test(imports)
      ? import("./tool-execution.js")
      : undefined,
    markdown ? import("./markdown.js") : undefined,
    /__yomniTrustedRenderer\.uiMarkdownCss/.test(imports)
      ? import("./markdown.css?raw")
      : undefined,
    // Resolve imports and font URLs from the application stylesheet once.
    // Each renderer still chooses where to insert it in its own shadow tree.
    /__yomniTrustedRenderer\.uiStylesCss/.test(imports)
      ? import("./styles.css?inline")
      : undefined,
    markdown ? import("katex/dist/katex.min.css") : undefined,
  ]);
  // Concurrent component requests accumulate in the same public namespace.
  if (components) shared.uiFull = { ...shared.uiFull, ...components };
  if (tools) shared.uiToolExecution = tools;
  if (markdownModule) shared.uiMarkdown = markdownModule;
  if (markdownCss) shared.uiMarkdownCss = markdownCss.default;
  if (stylesCss) shared.uiStylesCss = stylesCss.default;
}

// Generated import headers describe only public libraries. Start fetching
// those without evaluating the plugin or giving it a platform before admission.
const preparing = new WeakMap<SharedModules, Map<string, Promise<void>>>();
export function preparePluginDependencies(source: string): Promise<void> {
  const shared = sharedModules();
  const headerEnd = source.indexOf("\n");
  if (!source.startsWith("// yomni-shared-imports-v1 ") || headerEnd < 0)
    return Promise.resolve();
  // Copy the short header so the cache cannot retain a multi-MB source slice.
  const header = source.slice(0, headerEnd).split(" ").join(" ") + "\n";
  let headers = preparing.get(shared);
  if (!headers) {
    headers = new Map();
    preparing.set(shared, headers);
  }
  const cached = headers.get(header);
  if (cached) return cached;
  if (headers.size >= 128) headers.delete(headers.keys().next().value!);
  const pending = loadDependencies(header, shared);
  headers.set(header, pending);
  void pending.catch(() => {
    if (headers.get(header) === pending) headers.delete(header);
  });
  return pending;
}

async function importPluginModule(
  source: string,
  shared: SharedModules,
): Promise<Record<string, unknown>> {
  const headerEnd = source.indexOf("\n");
  const generated = headerEnd >= 0 && source.startsWith("// yomni-shared-imports-v1 ");
  const dependencies = generated
    ? preparePluginDependencies(source)
    : loadDependencies(source, shared);
  // Admission has completed. A compiled entry only declares a factory, so
  // parsing it can overlap public imports. Legacy modules may read the public
  // namespace at top level and must still wait before evaluation.
  if (generated && source.startsWith(
    "export function createYomniFrontendModule(__yomniModulePlatform) {\nconst __yomniModuleStyles = [];\n",
    headerEnd + 1,
  )) {
    const [module] = await Promise.all([importNamespace(source), dependencies]);
    return module;
  }
  await dependencies;
  return importNamespace(source);
}

async function importNamespace(source: string): Promise<Record<string, unknown>> {
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  try {
    return (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// React can mount the same module several times in one document (retained
// editors, tools, etc.). Give each outlet its normal style position, but
// parse and apply identical text only once per DOM root. Hand it to the next
// live outlet when the first unmounts. Never share nodes across shadow roots.
const styleOwners = new WeakMap<Node, Map<string, Set<HTMLStyleElement>>>();

function mountStyles(element: HTMLStyleElement, css: string) {
  const root = element.getRootNode();
  let styles = styleOwners.get(root);
  if (!styles) styleOwners.set(root, (styles = new Map()));
  let owners = styles.get(css);
  if (!owners) styles.set(css, (owners = new Set()));
  if (owners.size === 0) element.textContent = css;
  owners.add(element);
  return () => {
    const first = owners.values().next().value === element;
    owners.delete(element);
    if (!owners.size) styles.delete(css);
    else if (first) owners.values().next().value!.textContent = css;
    element.textContent = "";
  };
}

async function compiledModule(source: string) {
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
  return pending;
}

/** An opt-in factory can reserve computation only. Never fall back to the
 * window platform or share the factory instance with the admitted UI port. */
export async function preparePanelResources(
  source: string,
  resources: import("@yomni/contracts").PluginPanelResources,
): Promise<void> {
  const module = await compiledModule(source);
  if (typeof module.createYomniFrontendModule !== "function") return;
  const exports = module.createYomniFrontendModule(Object.freeze(Object.create(null)));
  if (typeof exports.preparePanelResources === "function")
    await exports.preparePanelResources(resources);
}

export async function loadPluginComponent(
  source: string,
  name = "default",
  platform?: ApplicationPlatform,
): Promise<unknown> {
  const module = await compiledModule(source);
  // The namespace is reusable; each factory call still owns its current platform.
  const exports =
    typeof module.createYomniFrontendModule === "function"
      ? module.createYomniFrontendModule(
          platform ??
            (globalThis as { yomniPlatform?: ApplicationPlatform })
              .yomniPlatform,
        )
      : module;
  const component = exports[name];
  if (
    typeof component !== "function" &&
    !(component && typeof component === "object" && "$$typeof" in component)
  )
    throw new Error("Invalid plugin component export: " + name);
  const styles = Array.isArray(exports.__yomniModuleStyles)
    ? [...new Set(exports.__yomniModuleStyles as string[])].join("\n")
    : "";
  if (!styles) return component;
  const Component = component as React.ElementType;
  const attach = (element: HTMLStyleElement | null) => {
    if (element) return mountStyles(element, styles);
  };
  return function StyledPluginComponent(props: Record<string, unknown>) {
    return React.createElement(
      React.Fragment,
      null,
      typeof document === "undefined"
        ? React.createElement("style", null, styles)
        : React.createElement("style", { ref: attach }),
      React.createElement(Component, props),
    );
  };
}
