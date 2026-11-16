import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "yomni-preferences-"));
const evidence = resolve(
  "artifacts/brand-unification",
  `preferences-${Date.now()}`,
);
await mkdir(evidence, { recursive: true });
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const launch = () =>
  electron.launch({ args: [resolve("tests/desktop/bootstrap.mjs")], env });
let app = await launch();
try {
  let page = await app.firstWindow();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await page.evaluate(() => {
    for (const name of ["theme", "locale", "modelSelection"])
      localStorage.removeItem(`yomni.${name}`);
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" }));
    localStorage.setItem("yomni.locale", "en");
    localStorage.setItem(
      "yomni.modelSelection",
      JSON.stringify({
        profileId: "test-profile",
        model: "test-model",
        reasoningEffort: "high",
      }),
    );
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(
    page.getByRole("button", { name: "New conversation", exact: true }).first(),
  ).toBeVisible();
  const saved = await page.evaluate(() =>
    Object.fromEntries(
      ["theme", "locale", "modelSelection"].map((name) => [
        name,
        localStorage.getItem(`yomni.${name}`),
      ]),
    ),
  );
  expect(saved.locale).toBe("en");
  expect(JSON.parse(saved.modelSelection).model).toBe("test-model");
  expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe(
    "dark",
  );
  await page.evaluate(() => {
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "light" }));
    localStorage.setItem("yomni.locale", "zh-CN");
  });
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(
    page.getByRole("button", { name: "新对话", exact: true }).first(),
  ).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("yomni.locale"))).toBe(
    "zh-CN",
  );
  await page.screenshot({ path: join(evidence, "preferences.png") });
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(
      {
        passed: true,
        saved,
        checks: [
          "Yomni theme, language and model selection persist",
          "updated preferences survive restart",
        ],
      },
      null,
      2,
    ),
  );
  console.log(`Brand preferences passed: ${evidence}`);
} finally {
  await app.close();
}
