import { afterEach, expect, it, vi } from "vitest";
import { Button, Select } from "@yomni/ui/primitives";
import * as uiLoaders from "@yomni/ui/component-loaders";
import { UiProvider } from "@yomni/ui/provider";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { loadPluginComponent as loadTrustedComponent, preparePluginDependencies } from "@yomni/ui/plugin-module";

const bridge = globalThis as typeof globalThis & {
  __yomniTrustedRenderer?: { uiFull?: Record<string, unknown> };
};
afterEach(() => {
  delete bridge.__yomniTrustedRenderer;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function blobTransport(...sources: string[]) {
  // Node's module loader uses data URLs in place of browser Blob URLs.
  const transport = vi.spyOn(URL, "createObjectURL");
  for (const source of sources)
    transport.mockReturnValueOnce(
      `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${crypto.randomUUID()}`,
    );
  return transport;
}

it("imports one namespace for concurrent callers while binding each platform separately", async () => {
  const source = `
    const namespace = {};
    export function createYomniFrontendModule(platform) {
      const binding = {};
      return { default: () => ({ platform, namespace, binding }) };
    }
  `;
  const transport = blobTransport(source);
  const release = vi.spyOn(URL, "revokeObjectURL");
  const first = { services: {} } as ApplicationPlatform;
  const second = { services: {} } as ApplicationPlatform;
  const [a, b] = (await Promise.all([
    loadTrustedComponent(source, "default", first),
    loadTrustedComponent(source, "default", second),
  ])) as (() => {
    platform: ApplicationPlatform;
    namespace: object;
    binding: object;
  })[];
  expect(transport).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect(a!().platform).toBe(first);
  expect(b!().platform).toBe(second);
  expect(a!().namespace).toBe(b!().namespace);
  expect(a!().binding).not.toBe(b!().binding);
  expect(a).not.toBe(b);
});

it("loads changed source as a new namespace without rebinding an older platform", async () => {
  const version = (number: number) =>
    `export function createYomniFrontendModule(platform) { return { default: () => ({ version: ${number}, platform }) }; }`;
  const firstSource = version(1),
    secondSource = version(2);
  const transport = blobTransport(firstSource, secondSource);
  const first = { services: {} } as ApplicationPlatform;
  const second = { services: {} } as ApplicationPlatform;
  const a = (await loadTrustedComponent(
    firstSource,
    "default",
    first,
  )) as () => unknown;
  const b = (await loadTrustedComponent(
    secondSource,
    "default",
    second,
  )) as () => unknown;
  const again = (await loadTrustedComponent(
    firstSource,
    "default",
    second,
  )) as () => unknown;
  expect(transport).toHaveBeenCalledTimes(2);
  expect(a()).toEqual({ version: 1, platform: first });
  expect(b()).toEqual({ version: 2, platform: second });
  expect(again()).toEqual({ version: 1, platform: second });
});

it("retries a failed import and releases both temporary module URLs", async () => {
  const source = `
    if (!globalThis.__yomniTestModuleReady) throw new Error("Module temporarily unavailable");
    export default () => "ready";
  `;
  vi.stubGlobal("__yomniTestModuleReady", false);
  const transport = blobTransport(source, source);
  const release = vi.spyOn(URL, "revokeObjectURL");
  await expect(loadTrustedComponent(source)).rejects.toThrow(
    "Module temporarily unavailable",
  );
  vi.stubGlobal("__yomniTestModuleReady", true);
  const ready = (await loadTrustedComponent(source)) as () => string;
  expect(ready()).toBe("ready");
  expect(transport).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledTimes(2);
});

it("retries factory binding independently and retains each platform's module styles", async () => {
  const source = `
    export function createYomniFrontendModule(platform) {
      if (platform.fail) throw new Error("Platform not ready");
      return {
        default: () => platform,
        __yomniModuleStyles: [".page { color: inherit; }", ".page { color: inherit; }"]
      };
    }
  `;
  const transport = blobTransport(source);
  await expect(
    loadTrustedComponent(source, "default", {
      fail: true,
    } as unknown as ApplicationPlatform),
  ).rejects.toThrow("Platform not ready");
  const first = { services: {} } as ApplicationPlatform;
  const second = { services: {} } as ApplicationPlatform;
  type Styled = () => {
    props: {
      children: [
        { props: { children: string } },
        { type: () => ApplicationPlatform },
      ];
    };
  };
  const a = (await loadTrustedComponent(source, "default", first)) as Styled;
  const b = (await loadTrustedComponent(source, "default", second)) as Styled;
  expect(transport).toHaveBeenCalledOnce();
  expect(a().props.children[0].props.children).toBe(
    ".page { color: inherit; }",
  );
  expect(a().props.children[1].type()).toBe(first);
  expect(b().props.children[1].type()).toBe(second);
});

it("loads a new renderer's named components without filling the entire UI namespace", async () => {
  const source =
    "export default globalThis.__yomniTrustedRenderer.uiFull.Button;";
  blobTransport(source);
  expect(await loadTrustedComponent(source)).toBe(Button);
  expect(Object.keys(bridge.__yomniTrustedRenderer!.uiFull!)).toEqual(["Button"]);
});

it("keeps previously published renderers using the complete namespace compatible", async () => {
  const source =
    "const UI = globalThis.__yomniTrustedRenderer.uiFull; export default UI.UiProvider;";
  blobTransport(source);
  expect(await loadTrustedComponent(source)).toBe(UiProvider);
  expect(bridge.__yomniTrustedRenderer!.uiFull!.Button).toBe(Button);
}, 15000);

it("rejects undeclared UI exports before evaluating the renderer", async () => {
  await expect(
    loadTrustedComponent(
      "export default globalThis.__yomniTrustedRenderer.uiFull.NotAPublicComponent;",
    ),
  ).rejects.toThrow("Unknown public UI export");
});

it.each([false, true])(
  "preserves both concurrent renderers when Select finishes first=%s",
  async (selectFirst) => {
    type Components = Awaited<ReturnType<typeof uiLoaders.loadUiComponents>>;
    const ready = new Map<string, (components: Components) => void>();
    const loader = vi
      .spyOn(uiLoaders, "loadUiComponents")
      .mockImplementation(
        (names) => new Promise((resolve) => ready.set(names[0]!, resolve)),
      );
    const sources = {
      Button: "export default globalThis.__yomniTrustedRenderer.uiFull.Button;",
      Select: "export default globalThis.__yomniTrustedRenderer.uiFull.Select;",
    };
    const order = selectFirst
      ? (["Select", "Button"] as const)
      : (["Button", "Select"] as const);
    blobTransport(...order.map((name) => sources[name]));
    const pending = [
      loadTrustedComponent(sources.Button),
      loadTrustedComponent(sources.Select),
    ];
    expect(loader).toHaveBeenCalledTimes(2);
    for (const name of order)
      ready.get(name)!({ [name]: { Button, Select }[name] });
    const outcomes = await Promise.allSettled(pending);
    expect(outcomes).toEqual([
      { status: "fulfilled", value: Button },
      { status: "fulfilled", value: Select },
    ]);
    expect(bridge.__yomniTrustedRenderer!.uiFull).toMatchObject({
      Button,
      Select,
    });
  },
);

it("prepares public imports without evaluating a panel and retries failed dependency loads", async () => {
  const header = "// yomni-shared-imports-v1 __yomniTrustedRenderer.uiFull.Button\n";
  const source = header + "export default () => 'panel';";
  const transport = blobTransport(source);
  const load = vi.spyOn(uiLoaders, "loadUiComponents")
    .mockRejectedValueOnce(new Error("unavailable"));
  await expect(preparePluginDependencies(source)).rejects.toThrow("unavailable");
  await Promise.all([
    preparePluginDependencies(source),
    preparePluginDependencies(header + "throw new Error('unexpected evaluation');"),
  ]);
  expect(transport).not.toHaveBeenCalled();
  expect(bridge.__yomniTrustedRenderer?.uiFull?.Button).toBe(Button);
  const component = await loadTrustedComponent(source) as () => string;
  expect(component()).toBe("panel");
  expect(load).toHaveBeenCalledTimes(2);
  expect(transport).toHaveBeenCalledOnce();
});

it("keeps identical styles alive until the last outlet in each root is released", async () => {
  const css = ".test-control { color: inherit; }";
  const source = `export const __yomniModuleStyles = [${JSON.stringify(css)}];
    export default () => null;`;
  blobTransport(source);
  const render = await loadTrustedComponent(source) as () => {
    props: { children: [{ props: { ref: (node: object) => () => void } }] };
  };
  const documentRoot = {};
  const shadowRoot = {};
  vi.stubGlobal("document", documentRoot);
  const mount = (root: object) => {
    const element = { textContent: "", getRootNode: () => root };
    return { element, unmount: render().props.children[0].props.ref(element) };
  };
  const first = mount(documentRoot);
  const second = mount(documentRoot);
  const shadow = mount(shadowRoot);
  expect(first.element.textContent).toBe(css);
  expect(second.element.textContent).toBe("");
  expect(shadow.element.textContent).toBe(css);
  first.unmount();
  expect(second.element.textContent).toBe(css);
  second.unmount();
  expect(shadow.element.textContent).toBe(css);
  const next = mount(documentRoot);
  expect(next.element.textContent).toBe(css);
  next.unmount();
  shadow.unmount();
});

it("overlaps admitted factory imports with public dependencies without binding early", async () => {
  const header = "// yomni-shared-imports-v1 __yomniTrustedRenderer.uiFull.Button\n";
  const source = header + `export function createYomniFrontendModule(__yomniModulePlatform) {
const __yomniModuleStyles = [];
    __yomniModulePlatform.onBind();
    return { default: globalThis.__yomniTrustedRenderer.uiFull.Button };
  }`;
  const loading = Promise.withResolvers<{ Button: typeof Button }>();
  vi.spyOn(uiLoaders, "loadUiComponents").mockReturnValueOnce(loading.promise);
  const transport = blobTransport(source);
  const onBind = vi.fn();
  const pending = loadTrustedComponent(source, "default", { onBind } as unknown as ApplicationPlatform);
  expect(transport).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(onBind).not.toHaveBeenCalled();
  loading.resolve({ Button });
  expect(await pending).toBe(Button);
  expect(onBind).toHaveBeenCalledOnce();
});

it("keeps top-level component reads behind their import barrier even with a header", async () => {
  const source = "// yomni-shared-imports-v1 __yomniTrustedRenderer.uiFull.Select\n" +
    "export default globalThis.__yomniTrustedRenderer.uiFull.Select;";
  const loading = Promise.withResolvers<{ Select: typeof Select }>();
  vi.spyOn(uiLoaders, "loadUiComponents").mockReturnValueOnce(loading.promise);
  const transport = blobTransport(source);
  const pending = loadTrustedComponent(source);
  expect(transport).not.toHaveBeenCalled();
  loading.resolve({ Select });
  expect(await pending).toBe(Select);
  expect(transport).toHaveBeenCalledOnce();
});
