import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const base = `/@fs/${fileURLToPath(
  new URL("../../../packages/ui-runtime/src/theme/", import.meta.url),
).replaceAll("\\", "/")}`;

for (const suffix of ["", "?shadow&external"]) {
  test(`native caption colors follow public modal backdrops ${suffix || "document"}`, async ({
    page,
  }) => {
    await page.goto(`/tests/fixtures/dialog-overlays.html${suffix}`);
    await page
      .getByRole("button", { name: "Open settings", exact: true })
      .waitFor();
    await page.evaluate(async (base) => {
      const { observeTitlebarBackdrops } = await import(
        /* @vite-ignore */ `${base}native-titlebar-backdrops.ts`
      );
      const { nativeTitlebarColors } = await import(
        /* @vite-ignore */ `${base}native-titlebar.ts`
      );
      document.documentElement.style.setProperty(
        "--yomni-chrome-under",
        "#f6f6f6",
      );
      document.documentElement.style.setProperty(
        "--yomni-chrome-muted",
        "#87888b",
      );
      const state = globalThis as typeof globalThis & {
        caption?: { color: string; symbolColor: string };
        backdropCount?: number;
      };
      state.caption = nativeTitlebarColors("#ffffff", "#191b20");
      observeTitlebarBackdrops((backdrops: readonly unknown[]) => {
        state.backdropCount = backdrops.length;
        state.caption = nativeTitlebarColors("#ffffff", "#191b20", backdrops);
      });
    }, base);
    const caption = () => page.evaluate(() => (globalThis as any).caption);
    const count = () => page.evaluate(() => (globalThis as any).backdropCount);
    const original = await caption();
    await page
      .getByRole("button", { name: "Open settings", exact: true })
      .click();
    await expect.poll(count).toBe(1);
    const dimmed = await caption();
    expect(dimmed.color).toBe("#9d9d9d");
    expect(dimmed.symbolColor).not.toBe(original.symbolColor);
    await page
      .getByRole("button", { name: "Add service", exact: true })
      .click();
    await expect.poll(count).toBe(2);
    expect((await caption()).color).toBe("#646464");
    await page.keyboard.press("Escape");
    await expect.poll(count).toBe(1);
    expect(await caption()).toEqual(dimmed);
    await page.keyboard.press("Escape");
    await expect.poll(count).toBe(0);
    expect(await caption()).toEqual(original);
    await page.evaluate(() => {
      const style = document.createElement("style");
      style.textContent =
        "dialog.yomni-dialog::backdrop { background: rgb(0 0 0 / .28) }";
      const dialog = document.createElement("dialog");
      dialog.className = "yomni-dialog";
      document.head.append(style);
      document.body.append(dialog);
      dialog.showModal();
    });
    await expect.poll(count).toBe(1);
    expect((await caption()).color).toBe("#b1b1b1");
    await page.evaluate(() =>
      document.querySelector<HTMLDialogElement>("dialog.yomni-dialog")!.remove(),
    );
    await expect.poll(count).toBe(0);
    expect(await caption()).toEqual(original);
    // Reopening and closing must not leave the caption dimmed.
    await page
      .getByRole("button", { name: "Open direct", exact: true })
      .click();
    await expect.poll(count).toBe(1);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect.poll(count).toBe(0);
    expect(await caption()).toEqual(original);
  });
}
