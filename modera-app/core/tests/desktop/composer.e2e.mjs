import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-composer-"));
let app;
const launch = async () => {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await expect(page.locator(".composer textarea")).toBeVisible();
  return page;
};
try {
  let page = await launch();
  const input = page.locator(".composer textarea");
  await input.fill("/");
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(
    page.locator("#composer-command-list .composer-command-group").first(),
  ).toHaveText("应用命令");
  await expect(
    page.locator("#composer-command-list .composer-command-footer"),
  ).toContainText("Tab");
  await page.screenshot({ path: join(data, "slash-menu.png") });
  await expect(page.locator("#composer-command-list")).not.toContainText(
    "/new",
  );
  await expect(page.locator("#composer-command-list")).not.toContainText(
    "/settings",
  );
  await expect(page.locator("#composer-command-list")).not.toContainText(
    "/plugins",
  );
  await input.press("ArrowDown");
  await expect(
    page.getByRole("listbox").getByRole("option", { selected: true }),
  ).toBeVisible();
  await input.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await input.fill("");
  await input.fill("/attach");
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("listbox").getByRole("option")).toContainText(
    "attach",
  );
  await input.press("Tab");
  await expect(input).toHaveValue("/attach ");
  await input.press("Escape");
  await input.fill("/status");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(page.locator(".composer-notice")).toBeVisible();
  await input.fill("/");
  await expect(
    page.getByRole("listbox").getByRole("option").first(),
  ).toContainText("status");
  await input.press("Escape");
  await input.fill("prefix");
  await input.evaluate((element) => {
    element.setSelectionRange(6, 6);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "x".repeat(20000));
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  });
  await expect(page.locator(".attachment-chip-pasted-text")).toBeVisible();
  await expect(
    page.locator(".attachment-chip-pasted-text .attachment-chip-label"),
  ).toContainText("xxxxxxxx");
  await expect(
    page.locator(".attachment-chip-pasted-text .attachment-chip-label small"),
  ).toHaveText("粘贴的文本");
  expect(
    (await page.locator(".attachment-chip-pasted-text").boundingBox()).width,
  ).toBeLessThan(300);
  await expect(
    page.locator(".attachment-chip-pasted-text .attachment-remove"),
  ).toHaveCSS("opacity", "1");
  await expect(
    page.getByRole("group", { name: "大段文本：选择粘贴方式" }),
  ).toHaveCount(0);
  await expect(input).toHaveValue("prefix");
  await page.locator(".attachment-chip-pasted-text button").click();
  await input.fill("keep this draft");
  const pasteText = async (text) =>
    input.evaluate((element, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", value);
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        }),
      );
    }, text);
  await pasteText("a".repeat(20000));
  await expect(page.locator(".attachment-chip-pasted-text")).toBeVisible();
  await expect(input).toHaveValue("keep this draft");
  await page.locator(".attachment-chip-pasted-text button").click();
  await input.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File(["clipboard file content"], "clipboard-notes.txt", {
        type: "text/plain",
      }),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  });
  await expect(page.locator(".attachment-chip")).toContainText(
    "clipboard-notes.txt",
  );
  await expect(input).toHaveValue("keep this draft");
  await page.locator(".attachment-chip button").click();
  await input.fill("restart draft");
  await page.getByRole("button", { name: "添加与输入选项" }).click();
  await page.screenshot({ path: join(data, "composer-utility-menu.png") });
  await page.getByRole("button", { name: "Ctrl/⌘+Enter" }).click();
  await page.locator(".composer-utility-menu > summary").click();
  await input.click();
  await expect(page.locator(".composer-utility-menu")).not.toHaveAttribute(
    "open",
  );
  await input.press("End");
  await input.press("Enter");
  await expect(input).toHaveValue("restart draft\n");
  await input.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    canvas.getContext("2d").fillRect(0, 0, 16, 16);
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), (c) =>
      c.charCodeAt(0),
    );
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File([bytes], "screenshot.png", { type: "image/png" }),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  });
  await expect(page.locator(".attachment-chip img")).toBeVisible();
  await expect(
    page.locator(".attachment-chip-image .attachment-remove"),
  ).toHaveCSS("opacity", "0");
  await page.locator(".attachment-chip-image").hover();
  await expect(
    page.locator(".attachment-chip-image .attachment-remove"),
  ).toHaveCSS("opacity", "1");
  await expect(
    page.locator(".attachment-chip-image .attachment-remove"),
  ).toHaveCSS("background-color", "rgb(23, 23, 23)");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expect(
    page.locator(".attachment-chip-image .attachment-remove"),
  ).toHaveCSS("background-color", "rgb(244, 244, 244)");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.locator(".attachment-image-open").click();
  await expect(
    page.locator(".attachment-image-preview[open] img"),
  ).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expect(page.locator(".attachment-image-preview[open]")).toHaveCSS(
    "padding",
    "0px",
  );
  await expect(page.locator(".attachment-image-preview[open]")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.locator(".attachment-preview-close").click();
  await expect(page.locator(".attachment-image-preview[open]")).toHaveCount(0);
  await page.screenshot({ path: join(data, "image-attachment.png") });
  await app.close();
  app = undefined;
  page = await launch();
  await expect(page.locator(".composer textarea")).toHaveValue(
    "restart draft\n",
  );
  await page.locator(".composer-utility-menu > summary").click();
  await expect(
    page.getByRole("button", { name: "Ctrl/⌘+Enter" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.locator(".composer-utility-menu > summary").click();
  await expect(page.locator(".attachment-chip img")).toBeVisible();
  await page.locator(".composer textarea").evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    canvas.getContext("2d").fillRect(0, 0, 8, 8);
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), (c) =>
      c.charCodeAt(0),
    );
    const clipboardData = new DataTransfer();
    for (let index = 0; index < 6; index++)
      clipboardData.items.add(
        new File([bytes], `extra-${index}.png`, { type: "image/png" }),
      );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  });
  await expect(page.locator(".attachment-chip-image")).toHaveCount(7);
  await page.locator(".composer textarea").evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      "bottom-aligned pasted text ".repeat(1000),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  });
  await expect(page.locator(".attachment-chip-pasted-text")).toBeVisible();
  const strip = await page
    .locator(".composer .attachment-list")
    .first()
    .evaluate((element) => {
      const chips = [...element.querySelectorAll(".attachment-chip")];
      return {
        wrap: getComputedStyle(element).flexWrap,
        overflow: element.scrollWidth > element.clientWidth,
        bottoms: chips.map((chip) =>
          Math.round(chip.getBoundingClientRect().bottom),
        ),
      };
    });
  expect(strip.wrap).toBe("nowrap");
  expect(strip.overflow).toBe(true);
  expect(
    Math.max(...strip.bottoms) - Math.min(...strip.bottoms),
  ).toBeLessThanOrEqual(1);
  await page
    .locator(".composer .attachment-list")
    .first()
    .evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
  await page.screenshot({ path: join(data, "attachment-strip-scrolled.png") });
  await page.locator(".composer textarea").fill("/");
  await expect(
    page.getByRole("listbox").getByRole("option").first(),
  ).toContainText("status");
  console.log(
    "PASS: automatic large-text card, modified send key, image paste/thumbnail, restart draft with attachment",
    data,
  );
} finally {
  await app?.close();
}
