import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const directory = resolve(
  process.argv[2] || "artifacts/modera-split/verified-plugin",
);
const packages = join(directory, "release/plugin-market");
const file = (await readdir(packages)).find((name) =>
  name.endsWith(".moderax"),
);
if (!file) throw new Error("Build and pack the generated starter first");
const data = await mkdtemp(join(tmpdir(), "modera-starter-"));
const evidence = resolve(
  "artifacts/modera-split",
  `starter-desktop-${Date.now()}`,
);
await mkdir(evidence, { recursive: true });
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await app.firstWindow();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await app.evaluate(
    ({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    },
    join(packages, file),
  );
  const imported = await page.evaluate(() =>
    window.modera.plugins.market.importPackage(),
  );
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "example.verified",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "example.verified",
      null,
      true,
      ticket.value.token,
    );
  });
  const snapshot = await page.evaluate(async () =>
    window.modera.plugins.list((await window.modera.projects.list()).activeId),
  );
  expect(
    snapshot.plugins.find((plugin) => plugin.manifest.id === "example.verified")
      ?.state,
  ).toBe("active");
  await writeFile(
    join(evidence, "ui.json"),
    JSON.stringify(
      await page.evaluate(async () => ({
        ui: await window.modera.plugins.uiList(
          (await window.modera.projects.list()).activeId,
        ),
        text: document.body.innerText,
      })),
      null,
      2,
    ),
  );
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page.screenshot({ path: join(evidence, "before-panel.png") });
  await page.getByRole("button", { name: /verified-plugin/ }).click();
  await expect
    .poll(async () =>
      app.evaluate(async ({ webContents }) => {
        const guest = webContents
          .getAllWebContents()
          .find((item) => item.getURL().startsWith("df-plugin-ui:"));
        return guest ? guest.executeJavaScript("document.body.innerText") : "";
      }),
    )
    .toContain("Make it your own.");
  await page.screenshot({ path: join(evidence, "starter-panel.png") });
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify({ passed: true, imported, snapshot }, null, 2),
  );
  console.log(`Starter desktop acceptance passed: ${evidence}`);
} finally {
  await app.close();
}
