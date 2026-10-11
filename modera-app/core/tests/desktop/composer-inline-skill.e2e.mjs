import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-inline-skill-"));
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
});
try {
  const page = await app.firstWindow();
  const plain = page.locator(".composer textarea");
  await expect(plain).toBeVisible();
  const builtin = await page.evaluate(async () =>
    (await window.modera.plugins.list("default")).plugins.find(
      (item) => item.manifest.id === "modera.find-skills",
    ),
  );
  expect(builtin?.manifest.kind).toBe("skill");
  expect(builtin?.origin).toBe("bundled");
  expect(builtin?.removable).toBe(false);
  await plain.fill("probe");
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(
      (item) =>
        item.startsWith("modera.composer.draft.v1:") && item.endsWith(":new"),
    );
    if (!key) throw new Error("Composer draft key unavailable");
    localStorage.setItem(
      key,
      JSON.stringify({
        input: "before \uFFFC after",
        attachments: [],
        skill: { id: "modera.find-skills", name: "find-skills" },
      }),
    );
  });
  await page.reload();
  const editor = page.locator(".composer-rich-input");
  await expect(editor).toBeVisible();
  await expect(editor.locator(".composer-inline-skill")).toHaveText(
    "find-skills",
  );
  await expect(editor).toContainText("before find-skills after");
  await editor.evaluate((element) => {
    const text = element.firstChild;
    const range = document.createRange();
    range.setStart(text, text.textContent.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    element.focus();
  });
  await page.keyboard.type("X");
  await expect(editor).toContainText("before Xfind-skills after");
  await editor.evaluate((element) => {
    const token = element.querySelector(".composer-inline-skill");
    const range = document.createRange();
    range.setStartAfter(token);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    element.focus();
  });
  await page.keyboard.type("Y");
  await expect(editor).toContainText("before Xfind-skillsY after");
  await page.screenshot({ path: join(data, "inline-skill.png") });
  await editor.evaluate((element) => {
    const token = element.querySelector(".composer-inline-skill");
    const range = document.createRange();
    range.selectNode(token);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    element.focus();
  });
  await page.keyboard.press("Backspace");
  await expect(page.locator(".composer textarea")).toBeVisible();
  await expect(page.locator(".composer textarea")).toHaveValue(
    "before XY after",
  );
  console.log(
    `PASS: inline skill stays in text flow and can be removed with Backspace ${join(data, "inline-skill.png")}`,
  );
} finally {
  await app.close();
}
