import { afterEach, expect, it, vi } from "vitest";
import { Button } from "@anypal/ui/primitives";
import { UiProvider } from "@anypal/ui/provider";
import { loadTrustedComponent } from "../src/renderer/src/features/plugin-ui/trusted-renderer-module";

const bridge = globalThis as typeof globalThis & {
  __palTrustedRenderer?: { uiFull?: Record<string, unknown> };
};
afterEach(() => {
  delete bridge.__palTrustedRenderer;
  vi.restoreAllMocks();
});
function blobTransport(source: string) {
  // Node's module loader uses data URLs; production still uses a fresh Blob URL.
  vi.spyOn(URL, "createObjectURL").mockReturnValue(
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
