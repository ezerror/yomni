import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const data = await mkdtemp(join(tmpdir(), "modera-dock-terminal-"));
const app = await electron.launch({
  args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: bundledPluginPath(""),
    MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera?.plugins);
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.terminal",
      null,
      true,
    );
    if (!ticket.ok) throw Error(JSON.stringify(ticket));
    const result = await window.modera.plugins.setEnabled(
      "modera.terminal",
      null,
      true,
      ticket.value.token,
    );
    if (!result.ok) throw Error(JSON.stringify(result));
  });
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher button")
    .filter({ hasText: "终端" })
    .click();
  const guestEval = (script) =>
    app.evaluate(async ({ webContents }, code) => {
      const guest = webContents
        .getAllWebContents()
        .find((w) => w.getURL().includes("terminal.html"));
      return guest?.executeJavaScript(code);
    }, script);
  await expect
    .poll(() => guestEval(`!!document.querySelector('.xterm')`))
    .toBe(true);
  await expect
    .poll(() =>
      guestEval(`document.querySelector('.terminal-error')?.textContent || ''`),
    )
    .toBe("");
  const streamIdentity = await guestEval(`(async()=>{
    const api=window.moderaPlugin;
    const attached=await api.terminal.attach();
    const snapshot=await api.snapshot();
    window.streamEvents=[];
    api.terminal.onOutput(event=>window.streamEvents.push(event));
    return {attached:attached.id,plugin:snapshot.view.data.tabId};
  })()`);
  assert.equal(
    streamIdentity.attached,
    streamIdentity.plugin,
    "UI and AI must share the same PTY",
  );
  const timings = await guestEval(`(async()=>{
    const api=window.moderaPlugin,info=await api.terminal.attach();
    const busy=Promise.all(Array.from({length:24},()=>api.action('refresh')));
    const times=[];
    for(let i=0;i<35;i++){const start=performance.now();await api.terminal.write(info.id,'');times.push(performance.now()-start);}
    await busy;
    let forbidden=false;
    try{await api.terminal.write(crypto.randomUUID(),'');}catch{forbidden=true;}
    await api.terminal.write(info.id,'echo MODERA_STREAM_ECHO\\r');
    return {times,forbidden};
  })()`);
  assert.ok(
    timings.forbidden,
    "a guest must not write to an unrelated terminal",
  );
  assert.ok(
    Math.max(...timings.times) < 250,
    "ordinary UI throttling must not stall real-time input",
  );
  await expect
    .poll(() => guestEval(`window.streamEvents.map(e=>e.data).join('')`))
    .toContain("MODERA_STREAM_ECHO");
  const terminalPage = app
    .context()
    .pages()
    .find((candidate) => candidate.url().includes("terminal.html"));
  assert.ok(
    terminalPage,
    "terminal guest must be accessible for real keyboard input",
  );
  const keyboardStart = Date.now();
  await terminalPage
    .locator(".xterm-helper-textarea")
    .pressSequentially("echo MODERA_KEYBOARD_ECHO", { delay: 5 });
  await terminalPage.locator(".xterm-helper-textarea").press("Enter");
  await expect
    .poll(() => guestEval(`window.streamEvents.map(e=>e.data).join('')`))
    .toContain("MODERA_KEYBOARD_ECHO");
  assert.ok(
    Date.now() - keyboardStart < 2000,
    "continuous typing must not accumulate one-second queue stalls",
  );
  console.log(
    "Continuous keyboard input + output milliseconds:",
    Date.now() - keyboardStart,
  );
  assert.equal(
    await guestEval(
      `document.querySelector('.terminal-error')?.textContent || ''`,
    ),
    "",
  );
  console.log(
    "Real-time input RPC milliseconds:",
    JSON.stringify(timings.times.map(Math.round)),
  );
  await guestEval(
    `window.moderaPlugin.action('write',JSON.stringify({data:'echo MODERA_FAST_ECHO\\r',cursor:0}))`,
  );
  await expect
    .poll(() =>
      guestEval(
        `window.moderaPlugin.action('refresh',JSON.stringify({cursor:0})).then(x=>x.view.data.terminal.raw)`,
      ),
    )
    .toContain("MODERA_FAST_ECHO");
  const delta = await guestEval(`(async()=>{
    const full=await window.moderaPlugin.action('refresh',JSON.stringify({cursor:0}));
    const cursor=full.view.data.terminal.nextCursor;
    const next=await window.moderaPlugin.action('refresh',JSON.stringify({cursor}));
    return {cursor,actual:next.view.data.terminal.cursor,bytes:next.view.data.terminal.raw.length};
  })()`);
  assert.equal(delta.actual, delta.cursor);
  assert.ok(delta.bytes < 1000, "incremental reads must not replay history");
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1500, 900),
  );
  const handle = page.getByRole("separator", { name: "调整面板宽度" });
  const bounds = await handle.boundingBox();
  await page.mouse.move(bounds.x + 4, bounds.y + 30);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 180, bounds.y + 30, { steps: 5 });
  await page.mouse.up();
  const wide = (await page.locator(".panel-region-right").boundingBox()).width;
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1000, 700),
  );
  await expect
    .poll(
      async () =>
        (await page.locator(".panel-region-right").boundingBox()).width,
    )
    .toBeLessThan(wide);
  assert.ok(
    (await page.locator(".panel-primary").boundingBox()).width >= 300,
    "chat must remain usable",
  );
  console.log(
    "PASS: real PTY input, incremental output, proportional dock resize and preserved chat width.",
  );
} finally {
  const timer = setTimeout(() => {
    try {
      if (process.platform === "win32")
        execFileSync(
          "taskkill",
          ["/PID", String(app.process().pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore" },
        );
      else app.process().kill("SIGKILL");
    } catch {
      /* already exited */
    }
  }, 5000);
  timer.unref();
  try {
    await app.close();
  } finally {
    clearTimeout(timer);
  }
}
