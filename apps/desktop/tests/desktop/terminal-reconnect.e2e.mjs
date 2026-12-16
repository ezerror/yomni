import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron, expect as baseExpect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import { windowsShellPath } from "./orca-shell-matrix.mjs";

const host = fileURLToPath(new URL("../..", import.meta.url));
const artifacts = resolve(
  process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop"),
);
await mkdir(artifacts, { recursive: true });
const output = await mkdtemp(join(artifacts, "terminal-reconnect-"));
console.log(output);
const profile = join(output, "profile");
const workspace = join(
  output,
  process.argv[2] === "split-unicode" ? "项目 文件" : "project",
);
const configPath = join(output, "config.yml");
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
const scenario = process.argv[2] ?? "basic";
const auth = ["logout", "logout-unopened"].includes(scenario)
  ? await localAuthFixture()
  : undefined;
const accounts = config.profiles.default.plugins["yomni.user-accounts"];
accounts.enabled = Boolean(auth);
if (auth) accounts.config = auth.config;
await mkdir(workspace);
await writeFile(configPath, stringify(config));
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configPath,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
  YOMNI_STARTUP_PROFILE: "1",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
  "YOMNI_DEV_BRIDGE_ENABLED",
])
  delete env[key];

const expect = baseExpect.configure({ timeout: 15_000 });
assert.ok(
  [
    "basic",
    "split",
    "split-left",
    "split-right",
    "split-unicode",
    "split-expired",
    "normal-crash",
    "split-loop",
    "screen",
    "close",
    "delete",
    "offline-exit",
    "crash",
    "normal",
    "cycles",
    "reload",
    "restart",
    "hidden",
    "bad-shell",
    "bad-shell-zh",
    "cmd",
    "git-bash",
    "logout",
    "logout-unopened",
  ].includes(scenario),
);
const split = scenario.startsWith("split") && scenario !== "split-loop";
const pair = scenario === "split";
const leftOnly = scenario === "split-left";
const rightOnly = scenario === "split-right" || scenario === "split-unicode";
const expiredSplit = scenario === "split-expired";
const ordinary = ["normal", "normal-crash", "split-loop"].includes(scenario);
const zh = scenario === "bad-shell-zh";
const missingShell = scenario === "bad-shell" || zh;
const otherShell = scenario === "cmd" || scenario === "git-bash";
const results = { scenario, desktopPids: [], shellPids: [] };
const logs = [];
let app, page, session;
let replacement;
const strip = () => page.locator(".conversation-tabs");
const terminals = () => page.locator(".panel-mounted-content .xterm:visible");
const terminal = () => terminals().last();
const screenRows = (target) =>
  target
    .locator(".xterm-rows > div")
    .evaluateAll((rows) =>
      rows.map((row) => row.textContent.trimEnd()).join("\n"),
    );
const visibleScreen = () => screenRows(terminal());
const verifyIdlePrompt = async (target, label) => {
  await expect.poll(() => screenRows(target)).toContain("PS ");
  await delay(400);
  const value = await screenRows(target);
  await writeFile(join(output, label + "-screen.txt"), value);
  assert.ok(
    value
      .replaceAll("\n", "")
      .trimEnd()
      .endsWith("PS " + workspace + ">"),
    label +
      " prompt did not wrap to its original text: " +
      JSON.stringify(value.slice(-265).trimEnd()),
  );
};
const panelTabs = () => strip().getByRole("tab", { name: /^(Terminal|终端)$/ });
const panelClose = () =>
  strip().getByRole("button", { name: /^(Close panel tab|关闭面板标签)$/ });
const evidence = async (file) =>
  (await readFile(join(workspace, file), "utf8").catch(() => "")).trim();
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const workflow = (method, ...args) => call("workflowWrite", method, { args });
const logout = async (pid) => {
  await nativeContributionCall(
    page,
    ["yomni.app-shell.account-gate"],
    "userAuthentication",
    "logout",
    {},
  );
  await expect(page.locator(".account-login-card")).toBeVisible();
  await expect.poll(() => alive(pid)).toBe(false);
  await expect.poll(records).toHaveLength(0);
  await shot("signed-out");
};
const shot = async (name, target = page) => {
  await delay(300);
  await target.screenshot({
    path: join(output, name + ".png"),
    timeout: 5000,
    scale: "css",
  });
};
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const records = async () =>
  (
    await readdir(join(profile, "processes", "retained-pty")).catch(() => [])
  ).filter((name) => name.endsWith(".json"));

async function launch() {
  app = await electron.launch({
    args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
  });
  const identity = await app.evaluate(() => ({
    pid: process.pid,
    profile: process.env.YOMNI_TEST_DATA,
  }));
  assert.equal(identity.profile, profile);
  results.desktopPids.push(identity.pid);
  for (const stream of [app.process().stderr, app.process().stdout])
    stream.on("data", (chunk) => logs.push(chunk.toString()));
  page = await workbenchPage(app);
  page.on("pageerror", (error) => logs.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      logs.push(message.text());
  });
  if (results.desktopPids.length === 1) {
    await page.evaluate((zh) => {
      localStorage.setItem("yomni.locale", zh ? "zh-CN" : "en");
    }, zh);
    await page.reload();
  }
  page.setDefaultTimeout(15_000);
  if (auth && results.desktopPids.length === 1)
    await prepareAccount(page, auth.credentials);
  await expect(
    strip().getByRole("button", { name: /^(Add tab|添加标签页)$/ }),
  ).toBeVisible();
}

async function quit() {
  if (!app) return;
  const old = app;
  const pid = results.desktopPids.at(-1);
  if (alive(pid))
    await old.evaluate(({ app }) => {
      setTimeout(() => app.quit(), 0);
    });
  await expect.poll(() => alive(pid)).toBe(false);
  console.log("Desktop stopped", pid);
  app = undefined;
}

async function parent() {
  const item = page
    .locator('.app-sidebar [data-sidebar-session="' + session + '"]')
    .filter({ visible: true });
  if (!(await item.count())) {
    const group = page
      .getByRole("button", { name: "Shell project", exact: true })
      .first();
    if ((await group.getAttribute("aria-expanded")) === "false")
      await group.click();
  }
  await item.last().click();
  await expect(
    page.getByText("Terminal recovery fixture", { exact: true }),
  ).toBeVisible();
}

async function openShell() {
  const id = "yomni.terminal";
  const setShell = async (integratedShell) => {
    const current = await call("pluginConfiguration", "read", { id });
    await call("pluginConfiguration", "save", {
      id,
      revision: current.revision,
      overrides: { ...current.overrides, integratedShell },
    });
  };
  if (missingShell) await setShell(join(workspace, "missing-shell.exe"));
  if (otherShell) {
    const executable = await windowsShellPath(scenario);
    assert.ok(executable, "This test requires the selected shell");
    await setShell(executable);
    if (scenario === "cmd")
      await writeFile(
        join(workspace, "probe.cjs"),
        "require('node:fs').writeFileSync(process.argv[2] + '.txt', String(process.ppid))",
      );
  }
  const add = zh ? "添加标签页" : "Add tab";
  await strip().getByRole("button", { name: add, exact: true }).click();
  await page
    .getByRole("dialog", { name: add, exact: true })
    .getByRole("button", { name: zh ? "终端" : "Terminal", exact: true })
    .click();
  if (missingShell) {
    const retry = zh ? "重试" : "Retry";
    const alert = page
      .getByRole("alert")
      .filter({ has: page.getByRole("button", { name: retry }) });
    await expect(alert).toBeVisible({ timeout: 5000 });
    await shot("missing");
    assert.match(
      await alert.innerText(),
      zh ? /找不到配置的 Shell/ : /configured shell was not found/i,
    );
    assert.doesNotMatch(
      await alert.innerText(),
      /missing-shell|RemoteHostError|ENOENT|[A-Z]:\\/,
    );
    assert.equal((await records()).length, 0);
    const errorRecord = async () => {
      const path = join(profile, "logs");
      for (const file of await readdir(path)) {
        if (!/^diagnostics-.*\.jsonl$/.test(file)) continue;
        const log = await readFile(join(path, file), "utf8");
        const line = log
          .split("\n")
          .find((line) => line.includes("TERMINAL_EXECUTABLE"));
        if (line) return JSON.parse(line);
      }
    };
    await expect.poll(errorRecord).toMatchObject({
      source: "yomni.terminal",
      operation: "ui.render",
      code: "TERMINAL_EXECUTABLE",
      causes: ["ENOENT"],
    });
    assert.doesNotMatch(
      JSON.stringify(await errorRecord()),
      /missing-shell|[a-z]:\\/i,
    );
    await setShell("auto");
    await alert.getByRole("button", { name: retry, exact: true }).click();
    await expect(alert).toHaveCount(0);
    await expect(panelTabs()).toHaveCount(1);
  }
  await expect(terminal()).toBeVisible();
  await expect(terminal().locator(".xterm-helper-textarea")).toBeFocused();
}

async function command(value, target = terminal()) {
  await target.locator(".xterm-helper-textarea").focus();
  await page.keyboard.insertText(value);
  await page.keyboard.press("Enter");
}

const probes = new Set();
async function shellPid(label, target) {
  assert.ok(!probes.has(label), "PID probes must use fresh files");
  probes.add(label);
  await command(
    // Git Bash may launch an intermediate shim. MSYS exposes the shell's
    // Windows PID directly, while cmd is the parent of its Node child.
    scenario === "git-bash"
      ? "cat /proc/$$/winpid >" + label + ".txt"
      : scenario === "cmd"
        ? "node probe.cjs " + label
        : "Set-Content " +
          label +
          ".created (Get-Process -Id $PID).StartTime.ToFileTimeUtc(); Set-Content " +
          label +
          ".txt $PID; Write-Output ('" +
          label +
          "-' + $PID)",
    target,
  );
  await expect.poll(() => evidence(label + ".txt")).toMatch(/^\d+$/);
  const pid = Number(await evidence(label + ".txt"));
  assert.ok(pid > 0 && alive(pid));
  if (otherShell) {
    const [name, created] = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$p=Get-Process -Id " + pid + "; $p.Name; $p.StartTime.ToFileTimeUtc()",
      ],
      { windowsHide: true, encoding: "utf8" },
    )
      .trim()
      .split(/\r?\n/);
    assert.equal(name.toLowerCase(), scenario === "cmd" ? "cmd" : "bash");
    await writeFile(join(workspace, label + ".created"), created);
  }
  results.shellPids.push(pid);
  return pid;
}

async function menuItem(name, snapshot) {
  const input = terminal().locator(".xterm-helper-textarea");
  await input.focus();
  await page.bringToFront();
  await delay(500);
  await terminal()
    .locator(".xterm-screen")
    .click({ button: "right", position: { x: 180, y: 82 } });
  if (name === "Split Right")
    await page
      .getByRole("menuitem", { name: "Split Terminal", exact: true })
      .hover();
  const item = page.getByRole("menuitem", { name, exact: true });
  await expect(item).toBeVisible();
  await shot(snapshot);
  await item.click();
}

try {
  await launch();
  await call("appearance", "setMode", { mode: zh ? "dark" : "light" });
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme",
    zh ? "dark" : "light",
  );
  if (zh) {
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((item) => item.webContents.getURL().endsWith("/index.html"))
        .setSize(950, 610),
    );
  }
  if (
    leftOnly ||
    rightOnly ||
    ["screen", "restart", "hidden", "split-loop"].includes(scenario)
  ) {
    const id = "yomni.terminal";
    const current = await call("pluginConfiguration", "read", { id });
    await call("pluginConfiguration", "save", {
      id,
      revision: current.revision,
      overrides: { ...current.overrides, gpuRendering: false },
    });
  }
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Shell project",
  });
  const project = (await call("projects", "list")).items.find(
    (item) => item.path === workspace,
  );
  assert.ok(project);
  const conversation = await workflow("create", project.id);
  session = conversation.id;
  await workflow("update", session, { title: "Terminal recovery" });
  await workflow("appendUiMessage", session, project.id, {
    id: crypto.randomUUID(),
    role: "assistant",
    content: "Terminal recovery fixture",
    createdAt: new Date().toISOString(),
  });
  await parent();
  if (scenario === "screen") {
    await page.evaluate(() => {
      // Type as soon as xterm is focused, before asynchronous attachment.
      const observed = new WeakSet();
      const check = (root) => {
        if (!observed.has(root)) {
          observer.observe(root, { childList: true, subtree: true });
          observed.add(root);
        }
        for (const child of root.querySelectorAll("*"))
          if (child.shadowRoot) check(child.shadowRoot);
        const input = root.querySelector(".xterm-helper-textarea");
        if (!input || input.dataset.firstKeys || root.activeElement !== input)
          return;
        for (const data of ["Set-Content ", "instant.txt ready", "\r"])
          input.dispatchEvent(
            new InputEvent("input", { data, inputType: "insertText" }),
          );
        input.dataset.firstKeys = "sent";
        observer.disconnect();
      };
      const observer = new MutationObserver(() => check(document));
      check(document);
    });
  }
  await openShell();
  const original = await shellPid("FIRST");
  if (scenario === "screen") {
    await expect(terminal().locator(".xterm-helper-textarea")).toHaveAttribute(
      "data-first-keys",
      "sent",
      { timeout: 1000 },
    );
    await expect
      .poll(() => evidence("instant.txt"), { timeout: 3000 })
      .toBe("ready");
  }
  await command(
    scenario === "cmd"
      ? 'set "YomniProbe=641"'
      : scenario === "git-bash"
        ? "YomniProbe=641"
        : "$YomniProbe = 641",
  );
  if (scenario === "split-loop") {
    for (let i = 0; i < 8; i++) {
      await menuItem("Split Right", "loop-menu-" + i);
      await expect(terminals()).toHaveCount(2);
      const sibling = await shellPid("SIDE" + i);
      assert.notEqual(sibling, original);
      await panelTabs().last().hover();
      await panelClose().last().click();
      await expect(terminals()).toHaveCount(1);
      await expect.poll(() => alive(sibling)).toBe(false);
      assert.equal(await shellPid("MAIN" + i), original);
      await expect.poll(async () => (await records()).length).toBe(0);
    }
  }
  if (!ordinary && !rightOnly) {
    await menuItem(zh ? "重启后保留终端" : "Keep After Restart", "keep");
    await expect.poll(async () => (await records()).length).toBe(1);
  }
  if (scenario === "cycles" || otherShell) {
    await menuItem("Close on App Exit", "release-first");
    await expect.poll(async () => (await records()).length).toBe(0);
    await menuItem("Keep After Restart", "keep-again");
    await expect.poll(async () => (await records()).length).toBe(1);
    const id = "yomni.terminal";
    const current = await call("pluginConfiguration", "read", { id });
    await call("pluginConfiguration", "save", {
      id,
      revision: current.revision,
      overrides: {
        ...current.overrides,
        integratedShell: join(workspace, "missing-shell.exe"),
      },
    });
  }
  let right;
  if (split) {
    await menuItem("Split Right", "split-menu");
    await expect(terminals()).toHaveCount(2);
    right = await shellPid("RIGHT");
    assert.notEqual(right, original);
    await command("$YomniProbe = 977");
    if (leftOnly) await verifyIdlePrompt(terminals().first(), "narrow");
    if (!leftOnly) await menuItem("Keep After Restart", "keep-right");
    await expect
      .poll(async () => (await records()).length)
      .toBe(leftOnly || rightOnly ? 1 : 2);
    if (expiredSplit) {
      await command(
        "Set-Content waiting.txt yes; while (!(Test-Path done.txt)) { Start-Sleep -Milliseconds 100 }; exit 12",
      );
      await expect.poll(() => evidence("waiting.txt")).toBe("yes");
    }
    if (pair) {
      await call("appearance", "setMode", { mode: "dark" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await page.evaluate(() => {
        localStorage.setItem("yomni.locale", "zh-CN");
      });
    }
  }
  await shot("before");
  if (scenario === "reload") {
    await page.reload();
    await parent();
    await panelTabs().first().click();
    await expect(terminals()).toHaveCount(1);
    assert.equal(await shellPid("RELOADED"), original);
    await command("Set-Content reloaded.txt $YomniProbe");
    await expect.poll(() => evidence("reloaded.txt")).toBe("641");
    await expect(page.locator(".terminal-retry:visible")).toHaveCount(0);
    await shot("reloaded");
  }
  if (scenario === "screen") {
    const screen = await visibleScreen();
    await writeFile(join(output, "first-screen.txt"), screen);
    assert.match(
      screen.replaceAll("\n", ""),
      /project> Set-Content instant\.txt ready/,
    );
    assert.match(
      screen.replaceAll("\n", ""),
      /project> Set-Content FIRST\.created/,
    );
    await menuItem("Clear Scrollback", "clear");
    await expect.poll(visibleScreen).not.toContain("FIRST-");
    await command(
      "while (!(Test-Path go.txt)) { Start-Sleep -Milliseconds 100 }; Write-Output ('OFFLINE-' + $YomniProbe); Set-Content offline.txt ready",
    );
  }
  if (scenario === "delete" || scenario === "logout-unopened") {
    const other = await workflow("create", project.id);
    await workflow("appendUiMessage", other.id, project.id, {
      id: crypto.randomUUID(),
      role: "assistant",
      content: "A different session",
      createdAt: new Date().toISOString(),
    });
    await page
      .locator('.app-sidebar [data-sidebar-session="' + other.id + '"]')
      .last()
      .click();
    await expect(
      page.getByText("A different session", { exact: true }),
    ).toBeVisible();
    await expect(terminals()).toHaveCount(0);
  }
  if (scenario === "offline-exit")
    await command("Start-Sleep -Seconds 4; exit 23");
  if (scenario === "crash" || scenario === "normal-crash") {
    const pid = results.desktopPids.at(-1);
    process.kill(pid, "SIGKILL");
    await expect.poll(() => alive(pid)).toBe(false);
    app = undefined;
  } else await quit();
  if (ordinary || rightOnly)
    await expect.poll(() => alive(original)).toBe(false);
  else assert.ok(alive(original), "retained shell survived desktop quit");
  if (right) {
    if (leftOnly) await expect.poll(() => alive(right)).toBe(false);
    else assert.ok(alive(right), "retained split shell survived desktop quit");
    if (expiredSplit) {
      await writeFile(join(workspace, "done.txt"), "ready");
      await expect.poll(() => alive(right)).toBe(false);
    }
  }
  if (scenario === "screen") {
    await writeFile(join(workspace, "go.txt"), "go");
    await expect.poll(() => evidence("offline.txt")).toBe("ready");
  }
  if (scenario === "offline-exit")
    await expect.poll(() => alive(original)).toBe(false);
  await launch();
  if (ordinary) {
    await parent();
    await expect(terminals()).toHaveCount(0);
    await expect.poll(async () => (await records()).length).toBe(0);
    await shot("not-retained");
  } else if (scenario === "logout-unopened") {
    await expect(terminals()).toHaveCount(0);
    await logout(original);
  } else if (scenario === "delete") {
    await workflow("delete", session);
    await expect.poll(() => alive(original)).toBe(false);
    await shot("deleted");
  } else {
    await parent();
    await expect(panelTabs().first()).toBeVisible();
  }
  if (scenario === "close") {
    await panelTabs().first().hover();
    await panelClose().first().click();
    await expect(panelTabs()).toHaveCount(0);
    await expect.poll(() => alive(original)).toBe(false);
    await shot("closed");
  } else if (!ordinary && !["delete", "logout-unopened"].includes(scenario)) {
    await panelTabs().first().click();
    if (scenario === "offline-exit") {
      await expect(
        page.getByRole("status").filter({ hasText: /original terminal ended/ }),
      ).toBeVisible();
      await expect(terminals()).toHaveCount(0);
      await shot("expired");
    } else {
      await expect(terminals()).toHaveCount(pair ? 2 : 1);
      if (expiredSplit) {
        await expect(
          page
            .getByRole("status")
            .filter({ hasText: /original terminal ended/ }),
        ).toBeVisible();
        await expect.poll(async () => (await records()).length).toBe(1);
      }
      if (scenario === "screen") {
        await expect.poll(visibleScreen).toContain("OFFLINE-641");
        const screen = await visibleScreen();
        await writeFile(join(output, "offline-screen.txt"), screen);
        assert.equal(screen.match(/OFFLINE-641/g)?.length, 1);
        assert.match(screen.split("\n")[0], /project> while/);
        assert.doesNotMatch(screen, /FIRST-/);
        await shot("offline");
      }
      if (leftOnly || rightOnly)
        await verifyIdlePrompt(terminals().first(), "wide");
      const restored = await shellPid("SECOND", terminals().first());
      if (rightOnly || leftOnly) {
        const commandRow = (await visibleScreen()).replaceAll("\n", "");
        await writeFile(join(output, "resized-input.txt"), commandRow);
        assert.ok(
          commandRow.includes(
            "PS " + workspace + "> Set-Content SECOND.created",
          ),
          "First command after resize overwrote the prompt: " +
            JSON.stringify(commandRow.slice(-461)),
        );
      }
      assert.equal(restored, rightOnly ? right : original);
      assert.equal(
        await evidence("SECOND.created"),
        await evidence(rightOnly ? "RIGHT.created" : "FIRST.created"),
      );
      await command(
        scenario === "cmd"
          ? "set /a YomniProbe+1 >value.txt"
          : scenario === "git-bash"
            ? "echo $((YomniProbe+1)) >value.txt"
            : "Set-Content value.txt ($YomniProbe + 1); Write-Output ('VALUE-' + ($YomniProbe + 1))",
        terminals().first(),
      );
      await expect
        .poll(() => evidence("value.txt"))
        .toBe(rightOnly ? "978" : "642");
      if (pair) {
        const restoredRight = await shellPid("RIGHT-SECOND");
        assert.equal(restoredRight, right);
        assert.equal(
          await evidence("RIGHT.created"),
          await evidence("RIGHT-SECOND.created"),
        );
        await command(
          "Set-Content right-value.txt ($YomniProbe + 1); Write-Output ('RIGHT-' + ($YomniProbe + 1))",
        );
        await expect.poll(() => evidence("right-value.txt")).toBe("978");
      }
      await shot("after");
      await expect(page.locator(".terminal-retry:visible")).toHaveCount(0);
      if (scenario === "restart") {
        await command("exit 23");
        await expect.poll(() => alive(original)).toBe(false);
        await expect.poll(visibleScreen).toContain("exited with code 23");
        await expect.poll(async () => (await records()).length).toBe(0);
        await menuItem("Restart Terminal", "restart-menu");
        await expect.poll(visibleScreen).not.toContain("exited with code");
        await expect.poll(visibleScreen).toContain("project>");
        replacement = await shellPid("RESTARTED");
        assert.notEqual(
          await evidence("FIRST.created"),
          await evidence("RESTARTED.created"),
        );
        await expect(terminals()).toHaveCount(1);
        await expect(panelTabs()).toHaveCount(1);
        await command(
          "Set-Content fresh.txt ([string]($null -eq $YomniProbe))",
        );
        await expect.poll(() => evidence("fresh.txt")).toBe("True");
        await expect.poll(visibleScreen).not.toContain("VALUE-642");
        await menuItem("Keep After Restart", "restart-fresh");
        await expect.poll(async () => (await records()).length).toBe(1);
      }
      if (scenario === "hidden") {
        await command(
          "Set-Content ready.txt yes; while (!(Test-Path show.txt)) { Start-Sleep -Milliseconds 50 }; Write-Output ('HIDDEN-' + $YomniProbe); Set-Content hidden.txt done",
        );
        await expect.poll(() => evidence("ready.txt")).toBe("yes");
        const visibility = (show) =>
          app.evaluate(({ BrowserWindow }, show) => {
            const win = BrowserWindow.getAllWindows().find((w) =>
              w.webContents.getURL().endsWith("/index.html"),
            );
            if (show) win.show();
            else win.hide();
            return win.isVisible();
          }, show);
        assert.equal(await visibility(false), false);
        try {
          await writeFile(join(workspace, "show.txt"), "go");
          await expect.poll(() => evidence("hidden.txt")).toBe("done");
          assert.doesNotMatch(await visibleScreen(), /HIDDEN-641/);
        } finally {
          assert.equal(await visibility(true), true);
        }
        await expect.poll(visibleScreen).toContain("HIDDEN-641");
        assert.equal((await visibleScreen()).match(/HIDDEN-641/g)?.length, 1);
        assert.equal(await shellPid("SHOWN"), original);
        await shot("shown");
      }
      if (scenario === "cycles") {
        for (const next of [2, 3]) {
          const file = "round-" + next + ".txt";
          await command("$YomniProbe++; Set-Content " + file + " $YomniProbe");
          await expect.poll(() => evidence(file)).toBe(String(640 + next));
          await quit();
          assert.ok(alive(original));
          await launch();
          await parent();
          await panelTabs().first().click();
          await expect(terminals()).toHaveCount(1);
          assert.equal(await shellPid("ROUND" + next), original);
          await command("Set-Content restored-" + file + " $YomniProbe");
          await expect
            .poll(() => evidence("restored-" + file))
            .toBe(String(640 + next));
          await shot("restored-" + next);
        }
      }
      if (pair) {
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()
            .find((item) => item.webContents.getURL().endsWith("/index.html"))
            .setSize(950, 610),
        );
        await delay(550);
        await menuItem("退出时关闭终端", "release");
        await expect.poll(async () => (await records()).length).toBe(1);
        await command("exit", terminals().first());
        await expect.poll(() => alive(original)).toBe(false);
      } else if (scenario === "logout") {
        await logout(original);
      } else {
        await menuItem(zh ? "退出时关闭终端" : "Close on App Exit", "release");
      }
    }
  }
  await expect.poll(async () => (await records()).length).toBe(0);
  await quit();
  await expect.poll(() => alive(original)).toBe(false);
  if (right) await expect.poll(() => alive(right)).toBe(false);
  if (replacement) await expect.poll(() => alive(replacement)).toBe(false);
  results.passed = true;
} catch (error) {
  console.error(error);
  if (page && !page.isClosed()) {
    await shot("failure").catch(() => {});
    await writeFile(
      join(output, "ui.txt"),
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(-4000),
    );
  }
  process.exitCode = 1;
} finally {
  if (app) {
    if (
      page &&
      !page.isClosed() &&
      (await terminal()
        .count()
        .catch(() => 0))
    ) {
      await command("exit").catch(() => {});
      await delay(300);
    }
    await quit().catch(() => app?.close().catch(() => {}));
  }
  await auth?.close();
  for (const label of probes) {
    const pid = Number(await evidence(label + ".txt"));
    const created = await evidence(label + ".created");
    if (
      pid > 0 &&
      Number.isSafeInteger(pid) &&
      alive(pid) &&
      /^\d+$/.test(created)
    ) {
      console.error("Unexpected surviving fixture process", pid);
      process.exitCode = 1;
      execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$p = Get-Process -Id " +
            pid +
            " -ErrorAction SilentlyContinue; if ($p -and $p.Name -in 'powershell','pwsh','cmd','bash' -and $p.StartTime.ToFileTimeUtc() -eq " +
            created +
            ") { Stop-Process -InputObject $p }",
        ],
        { windowsHide: true },
      );
    }
  }
  await writeFile(join(output, "session.log"), logs.join("\n"));
  console.log(JSON.stringify(results));
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(results, null, 2),
  );
}
