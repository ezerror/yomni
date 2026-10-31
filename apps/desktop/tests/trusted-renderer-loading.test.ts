import { afterEach, expect, it, vi } from "vitest";
import { Button, Select } from "@anypal/ui/primitives";
import * as uiLoaders from "@anypal/ui/component-loaders";
import { UiProvider } from "@anypal/ui/provider";
import { loadTrustedComponent } from "../src/renderer/src/features/plugin-ui/trusted-renderer-module";

const bridge = globalThis as typeof globalThis & {
  __palTrustedRenderer?: { uiFull?: Record<string, unknown> };
};
afterEach(() => {
  delete bridge.__palTrustedRenderer;
  vi.restoreAllMocks();
});
function blobTransport(...sources: string[]) {
  // Node's module loader uses data URLs; production still uses a fresh Blob URL.
  const transport = vi.spyOn(URL, "createObjectURL");
  for (const source of sources)
    transport.mockReturnValueOnce(
      `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${crypto.randomUUID()}`,
    );
}

it("loads a new renderer's named components without filling the entire UI namespace", async () => {
  const source =
    "export default globalThis.__palTrustedRenderer.uiFull.Button;";
  blobTransport(source);
  expect(await loadTrustedComponent(source)).toBe(Button);
  expect(Object.keys(bridge.__palTrustedRenderer!.uiFull!)).toEqual(["Button"]);
});

it("keeps previously published renderers using the complete namespace compatible", async () => {
  const source =
    "const UI = globalThis.__palTrustedRenderer.uiFull; export default UI.UiProvider;";
  blobTransport(source);
  expect(await loadTrustedComponent(source)).toBe(UiProvider);
  expect(bridge.__palTrustedRenderer!.uiFull!.Button).toBe(Button);
}, 15000);

it("rejects undeclared UI exports before evaluating the renderer", async () => {
  await expect(
    loadTrustedComponent(
      "export default globalThis.__palTrustedRenderer.uiFull.NotAPublicComponent;",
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
      Button: "export default globalThis.__palTrustedRenderer.uiFull.Button;",
      Select: "export default globalThis.__palTrustedRenderer.uiFull.Select;",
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
    expect(bridge.__palTrustedRenderer!.uiFull).toMatchObject({
      Button,
      Select,
    });
  },
);
