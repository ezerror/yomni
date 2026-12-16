import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, normalize, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect as baseExpect } from "@playwright/test";
import electron from "electron";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall } from "./native-services.mjs";
import {
  desktopCasesBySource,
  sourceCommit,
} from "./orca-functional-cases.mjs";
import {
  checkProjectCommit,
  checkWorktreeSwitch,
} from "./orca-project-parity.mjs";
import { shellMatrixLaunch } from "./orca-shell-matrix.mjs";
import {
  commitChromiumImeCandidate,
  imeCases,
  replayIme,
  standaloneImeBackspace,
} from "./orca-terminal-ime.mjs";

const requested = new Set(process.argv.slice(2));
const migratedCases = new Set(
  [...desktopCasesBySource.values()]
    .flat()
    .filter(({ migrated }) => migrated)
    .map(({ id }) => id),
);
for (const id of requested)
  assert.ok(migratedCases.has(id), `Unknown migrated desktop case: ${id}`);
const selected = (id) => !requested.size || requested.has(id);

const host = fileURLToPath(new URL("../..", import.meta.url));
const artifacts = resolve(
  process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop"),
);
await mkdir(artifacts, { recursive: true });
const output = await mkdtemp(join(artifacts, "orca-terminal-parity-"));
console.log(output);
const profile = join(output, "profile");
const workspace = join(output, "project");
const fixture = fileURLToPath(
  new URL("./orca-terminal-fixture.cjs", import.meta.url),
);
const wireLog = join(output, "agent-input.log");
const pasteWireLog = join(output, "agent-paste-input.log");
const imeWireLog = join(output, "agent-ime-input.log");
const configPath = join(output, "config.yml");
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await mkdir(workspace);
const trackedFile = join(workspace, "tracked.txt");
const git = (...args) =>
  execFileSync("git", ["-C", workspace, ...args], {
    encoding: "utf8",
    windowsHide: true,
  });
git("init", "-b", "main");
git("config", "user.name", "Parity fixture");
git("config", "user.email", "parity@fixture.invalid");
git("config", "core.hooksPath", join(output, "hooks"));
git("config", "commit.gpgsign", "false");
await writeFile(trackedFile, "original fixture");
git("add", "tracked.txt");
git("commit", "-m", "Seed parity fixture");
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
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
  "YOMNI_DEV_BRIDGE_ENABLED",
])
  delete env[key];

// Windows hides a window spawned with windowsHide. A hidden window correctly
// suspends PTY output, including the live rows these tests need to observe.
const app = spawn(
  electron,
  [
    "--disable-gpu",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    join(host, "tests/desktop/bootstrap.mjs"),
  ],
  { cwd: host, env, stdio: ["ignore", "ignore", "pipe"] },
);
let log = "";
app.stderr.setEncoding("utf8");
app.stderr.on("data", (chunk) => {
  log += chunk;
});
const stopped = once(app, "exit").catch(() => {});
const expect = baseExpect.configure({ timeout: 12_000 });
const results = [];
let browser, cdp, page;

async function run(id, test) {
  if (!selected(id)) return;
  try {
    const result = { id, status: "passed", ...(await test()) };
    results.push(result);
    console.log(`${result.status.toUpperCase()} ${id}`);
  } catch (error) {
    results.push({ id, status: "failed", error: String(error) });
    console.error(`FAIL ${id}`, error);
  }
  await page
    .screenshot({ path: join(output, `${id}.png`), timeout: 3000 })
    .catch(() => {});
}

const strip = () => page.locator(".conversation-tabs");
const launcher = () =>
  page.getByRole("dialog", { name: "Add tab", exact: true });
const terminal = () => page.locator(".panel-mounted-content .xterm:visible");
const visibleRows = () =>
  terminal()
    .locator(".xterm-rows > div")
    .evaluateAll((rows) => rows.map((row) => row.textContent.trim()));
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const workflow = (method, ...args) => call("workflowWrite", method, { args });
const inputEvents = () =>
  readFile(wireLog, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });

async function openLauncher() {
  await strip().getByRole("button", { name: "Add tab", exact: true }).click();
  await expect(launcher().getByRole("combobox")).toBeFocused();
}

async function focusTerminal() {
  const input = terminal().locator(".xterm-helper-textarea");
  await input.focus();
  await expect(input).toBeFocused();
}

async function openShell() {
  await openLauncher();
  await launcher()
    .getByRole("button", { name: "Terminal", exact: true })
    .click();
  await expect(terminal()).toHaveCount(1);
  await focusTerminal();
}

async function closePanel() {
  const closeButtons = strip().getByRole("button", {
    name: "Close panel tab",
    exact: true,
  });
  const count = await closeButtons.count();
  await strip()
    .locator(".yomni-panel-dock-tab.is-active")
    .getByRole("button", { name: "Close panel tab", exact: true })
    .click();
  await expect(closeButtons).toHaveCount(count - 1);
}

async function typeCommand(command) {
  await page.keyboard.insertText(command);
  await page.keyboard.press("Enter");
}

function markerExpression(prefix, suffix, shell) {
  return shell === "powershell"
    ? `Write-Output ('${prefix}' + '${suffix}')`
    : shell === "cmd"
      ? `set "PARITY_SUFFIX=${suffix}"\necho ${prefix}%PARITY_SUFFIX%`
      : `printf '%s%s\\n' '${prefix}' '${suffix}'`;
}

async function marker(prefix, shell) {
  const suffix = `-${Date.now().toString(36)}`;
  for (const line of markerExpression(prefix, suffix, shell).split("\n"))
    await typeCommand(line);
  // The command text never contains this complete line.
  await expect.poll(visibleRows).toContain(prefix + suffix);
}

async function readyShell() {
  let shell;
  await expect
    .poll(async () => {
      const rows = await visibleRows();
      const last = rows.findLast(Boolean);
      // A worktree path can wrap onto another row before the prompt ends.
      if (last?.endsWith(">") && rows.some((row) => /^PS /i.test(row)))
        shell = "powershell";
      else if (last?.endsWith(">") && rows.some((row) => /^[a-z]:/i.test(row)))
        shell = "cmd";
      else if (last && /[$#%]$/.test(last)) shell = "posix";
      return shell;
    })
    .toBeTruthy();
  return shell;
}

async function outputBetween(command) {
  const id = crypto.randomUUID().slice(0, 8);
  const begin = `PARITY_BEGIN_${id}`;
  const end = `PARITY_END_${id}`;
  await typeCommand(
    command.replaceAll("PARITY_BEGIN", begin).replaceAll("PARITY_END", end),
  );
  let value;
  await expect
    .poll(async () => {
      const text = await visibleRows();
      const first = text.lastIndexOf(begin);
      const last = text.lastIndexOf(end);
      if (first >= 0 && last > first)
        value = text.slice(first + 1, last).join("");
      return value;
    })
    .toBeTruthy();
  return value;
}

function samePath(actual, expected) {
  const path = (value) =>
    process.platform === "win32"
      ? normalize(value).toLowerCase()
      : normalize(value);
  assert.equal(path(actual), path(expected));
}

async function configureAgent({
  name = "Parity fixture",
  executable = fixture,
  args = [wireLog],
} = {}) {
  await openLauncher();
  await launcher()
    .getByRole("button", { name: "CLI launch settings", exact: true })
    .click();
  const surface = page
    .getByRole("group", { name: "Open agents in", exact: true })
    .getByRole("button", { name: "Terminal", exact: true });
  await surface.click();
  await expect(surface).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", { name: "Add CLI agent", exact: true })
    .click();
  const editor = page.getByRole("dialog").filter({
    has: page.getByRole("textbox", { name: "Executable", exact: true }),
  });
  await editor.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await editor
    .getByRole("textbox", { name: "Executable", exact: true })
    .fill(executable);
  await editor
    .getByRole("textbox", { name: "Terminal arguments", exact: true })
    .fill(args.join("\n"));
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();
  await page
    .getByRole("button", { name: "Back to workspace", exact: true })
    .click();
}

async function openAgent(name = "Parity fixture") {
  await openLauncher();
  await launcher()
    .getByRole("option", { name: `${name} Terminal`, exact: true })
    .click();
  await expect.poll(visibleRows).toContain("PARITY_AGENT_READY");
  await focusTerminal();
}

try {
  let ws;
  await expect
    .poll(() => {
      if (app.exitCode !== null)
        throw Error(`Electron exited with ${app.exitCode}`);
      ws = log.match(
        /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/,
      )?.[1];
      return ws;
    })
    .toBeTruthy();
  const endpoint = `http://${new URL(ws).host}`;
  const isWorkbench = (url) =>
    url.startsWith("yomni-application:") &&
    new URL(url).pathname.endsWith("/index.html");
  await expect
    .poll(
      async () => {
        const targets = await fetch(`${endpoint}/json/list`, {
          signal: AbortSignal.timeout(2000),
        })
          .then((response) => response.json())
          .catch(() => []);
        return targets.some(
          ({ type, url }) => type === "page" && isWorkbench(url),
        );
      },
      { timeout: 45_000 },
    )
    .toBe(true);
  browser = await chromium.connectOverCDP(endpoint);
  cdp = await browser.newBrowserCDPSession();
  await expect
    .poll(
      () => {
        page = browser
          .contexts()
          .flatMap((context) => context.pages())
          .find((candidate) => isWorkbench(candidate.url()));
        return Boolean(page);
      },
      { timeout: 45_000 },
    )
    .toBe(true);
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error")
      log += `\nRenderer [${message.type()}] ${message.text()}\n`;
  });
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await page.bringToFront();
  page.setDefaultTimeout(12_000);
  await expect(
    strip().getByRole("button", { name: "Add tab", exact: true }),
  ).toBeVisible();

  // visibleRows and the color assertions read the DOM renderer, not WebGL.
  const id = "yomni.terminal";
  const current = await call("pluginConfiguration", "read", { id });
  await call("pluginConfiguration", "save", {
    id,
    revision: current.revision,
    overrides: { ...current.overrides, gpuRendering: false },
  });
  await run("fresh-profile-terminal", async () => {
    await openLauncher();
    await launcher()
      .getByRole("button", { name: "Terminal", exact: true })
      .click();
    const picker = page.getByRole("dialog", {
      name: "Select project",
      exact: true,
    });
    await expect(terminal().or(picker)).toBeVisible();
    if (await picker.isVisible()) {
      return {
        status: "blocked",
        missing: "Yomni requires a project before launching a terminal.",
      };
    }
    await focusTerminal();
    const shell = await readyShell();
    await marker("PARITY_HOME", shell);
    const cwd = await outputBetween(
      shell === "powershell"
        ? "Write-Output PARITY_BEGIN; (Get-Location).Path; Write-Output PARITY_END"
        : shell === "cmd"
          ? "echo PARITY_BEGIN & cd & echo PARITY_END"
          : "printf 'PARITY_BEGIN\\n'; pwd; printf 'PARITY_END\\n'",
    );
    samePath(cwd, homedir());
  });
  const projectPicker = page.getByRole("dialog", {
    name: "Select project",
    exact: true,
  });
  if (await projectPicker.isVisible()) {
    await page.keyboard.press("Escape");
    await expect(projectPicker).toBeHidden();
    // Isolate the seeded journeys from the unfulfilled home launch.
    await page.reload();
    await expect(
      strip().getByRole("button", { name: "Add tab", exact: true }),
    ).toBeVisible();
  }
  if (
    await strip()
      .getByRole("button", { name: "Close panel tab", exact: true })
      .count()
  ) {
    await closePanel();
  }

  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Parity project",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === workspace,
  );
  assert.ok(project, "fixture project was imported");
  const conversation = await workflow("create", project.id);
  await workflow("update", conversation.id, {
    title: "Parity project session",
  });
  await workflow("appendUiMessage", conversation.id, project.id, {
    id: crypto.randomUUID(),
    role: "assistant",
    content: "Fixture session",
    createdAt: new Date().toISOString(),
  });
  const session = page
    .locator(`.app-sidebar [data-sidebar-session="${conversation.id}"]`)
    .filter({ visible: true });
  if (!(await session.count())) {
    const projectRow = page
      .getByRole("button", { name: "Parity project", exact: true })
      .first();
    if ((await projectRow.getAttribute("aria-expanded")) === "false")
      await projectRow.click();
  }
  const selectParent = async () => {
    await session.last().click();
    await expect(
      strip().getByRole("tab", {
        name: "Parity project session",
        exact: true,
        selected: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByText("Fixture session", { exact: true }),
    ).toBeVisible();
  };
  await selectParent();

  await run("terminal-stream-split-escape-desktop", async () => {
    await openShell();
    try {
      const shell = await readyShell();
      await writeFile(
        join(workspace, "terminal-stream-fixture.cjs"),
        String.raw`process.stdout.write("\x1b[3");
setTimeout(() => process.stdout.write("1mPARITY_STREAM_RED\x1b[0m\r\n"), 120);`,
      );
      await typeCommand("node terminal-stream-fixture.cjs");
      await expect.poll(visibleRows).toContain("PARITY_STREAM_RED");
      await expect(
        terminal()
          .locator(".xterm-rows .xterm-fg-1")
          .filter({ hasText: "PARITY_STREAM_RED" }),
      ).toHaveCount(1);
      await marker("PARITY_AFTER_STREAM", shell);
      await page.screenshot({
        path: join(output, "terminal-stream-split.png"),
      });
      return {
        checks: [
          "a split SGR sequence colored output and the same PTY stayed interactive",
        ],
      };
    } finally {
      await closePanel();
    }
  });

  await run("terminal-link-padded-wrap-desktop", async () => {
    await openShell();
    await readyShell();
    const fixture = new URL(
      "./orca-terminal-link-fixture.cjs",
      import.meta.url,
    );
    await writeFile(
      join(workspace, "terminal-link-fixture.cjs"),
      await readFile(fixture),
    );
    // Links go through the terminal menu and the browser provider. Observe
    // actual requests on loopback; window.open is not on that path.
    const opened = [];
    const server = createServer((request, response) => {
      if (request.url?.startsWith("/p")) opened.push(request.url);
      response.writeHead(200, {
        "content-type": "text/html",
        "cache-control": "no-store",
      });
      response.end("<title>Parity link</title><p>Local terminal link</p>");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      await typeCommand(
        "node terminal-link-fixture.cjs " + server.address().port,
      );
      const receiptPath = join(workspace, "terminal-link-evidence.json");
      const readReceipt = () => readFile(receiptPath, "utf8").catch(() => "");
      await expect.poll(readReceipt).not.toBe("");
      const { url, rows } = JSON.parse(await readReceipt());
      await expect.poll(visibleRows).toEqual(expect.arrayContaining(rows));

      const path = new URL(url).pathname;
      for (const [index, row] of rows.slice(0, 2).entries()) {
        // The first navigation may have narrowed and reflowed the PTY.
        // Its padded continuation must still route the whole link.
        await expect.poll(visibleRows).toContain(row);
        const point = await terminal()
          .locator(".xterm-rows > div")
          .evaluateAll((elements, text) => {
            const element = elements.find(
              (item) => item.textContent.trim() === text,
            );
            const rect = element.getBoundingClientRect();
            return { x: rect.left + 34, y: rect.top + rect.height / 2 };
          }, row);
        await page.mouse.move(point.x, point.y);
        await delay(150);
        await page.mouse.click(point.x, point.y);
        await page
          .getByRole("menuitem", { name: "Open in Yomni", exact: true })
          .click();
        const prompt = page.getByRole("dialog", {
          name: "Terminal requests: Open web pages",
        });
        await expect(prompt).toContainText(url);
        await prompt
          .getByRole("button", { name: "Allow once", exact: true })
          .click();
        await expect.poll(() => opened).toEqual(Array(index + 1).fill(path));
        await page.screenshot({
          path: join(output, "terminal-link-target-" + index + ".png"),
        });
        const browserTab = page
          .locator(".yomni-panel-dock-tab")
          .filter({ hasText: "Parity link" })
          .getByRole("button", { name: "Close tab", exact: true });
        await browserTab.click();
        await expect(browserTab).toHaveCount(0);
        await delay(500);
        await expect(terminal()).toBeVisible();
      }
      assert.deepEqual(opened, [path, path]);
      await page.screenshot({ path: join(output, "terminal-link.png") });
      return { checks: ["both PTY rows open the complete HTTP URL"] };
    } finally {
      server.close();
      server.closeAllConnections();
      const prompt = page.getByRole("dialog", {
        name: "Terminal requests: Open web pages",
      });
      if (await prompt.isVisible())
        await prompt.getByRole("button", { name: "Deny", exact: true }).click();
      if (await terminal().count()) await closePanel();
    }
  });

  await run("seeded-shell-command", async () => {
    await openShell();
    const shell = await readyShell();
    assert.doesNotMatch((await visibleRows()).join("\n"), /997;[12]n/);
    await marker("PARITY_SEEDED", shell);
    const cwd = await outputBetween(
      shell === "powershell"
        ? "Write-Output PARITY_BEGIN; (Get-Location).Path; Write-Output PARITY_END"
        : shell === "cmd"
          ? "echo PARITY_BEGIN & cd & echo PARITY_END"
          : "printf 'PARITY_BEGIN\\n'; pwd; printf 'PARITY_END\\n'",
    );
    samePath(cwd, workspace);
    if (process.platform === "win32") {
      const local = await outputBetween(
        shell === "powershell"
          ? "Write-Output PARITY_BEGIN; $env:LOCALAPPDATA; Write-Output PARITY_END"
          : shell === "cmd"
            ? "echo PARITY_BEGIN & echo %LOCALAPPDATA% & echo PARITY_END"
            : "printf 'PARITY_BEGIN\\n%s\\nPARITY_END\\n' \"$LOCALAPPDATA\"",
      );
      assert.match(local, /^(?:[A-Za-z]:[\\/]|\\\\)/);
    }
    assert.doesNotMatch((await visibleRows()).join("\n"), /997;[12]n/);
  });
  if (await terminal().count()) await closePanel();

  if (selected("agent-multiline") || selected("shell-after-agent-exit")) {
    await configureAgent();
  }
  await run("agent-multiline", async () => {
    await openAgent();
    await page.keyboard.insertText("draft first");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.insertText("draft second");
    await expect
      .poll(visibleRows)
      .toEqual(expect.arrayContaining(["> draft first", "| draft second"]));
    assert.equal(
      await inputEvents(),
      "",
      "Shift+Enter must not submit either line",
    );
    await page.keyboard.press("Enter");
    await expect
      .poll(inputEvents)
      .toBe(JSON.stringify("draft first\ndraft second") + "\n");
  });
  if (await terminal().count()) await closePanel();

  await run("shell-after-agent-exit", async () => {
    await openAgent();
    await typeCommand("exit");
    await expect.poll(inputEvents).toMatch(/(?:^|\n)exit\n$/);
    await expect.poll(visibleRows).toContain("PARITY_AGENT_EXITED");
    const panes = strip().getByRole("tab");
    const count = await panes.count();
    await openShell();
    await expect(panes).toHaveCount(count + 1);
    const shell = await readyShell();
    assert.ok(!(await visibleRows()).includes("PARITY_AGENT_READY"));
    await marker("PARITY_AFTER_EXIT", shell);
    await page.keyboard.press("Shift+Enter");
    await marker("PARITY_AFTER_SHIFT_ENTER", shell);
  });
  if (await terminal().count()) await closePanel();
  const exitedAgent = strip().getByRole("tab", {
    name: "Parity fixture",
    exact: true,
  });
  if (await exitedAgent.count()) {
    await exitedAgent.click();
    await closePanel();
  }

  await run("agent-clipboard-multiline", async () => {
    if (process.platform !== "win32")
      return {
        status: "blocked",
        missing: "Windows ConPTY input records are required",
      };
    await configureAgent({
      name: "Clipboard parity fixture",
      args: [pasteWireLog],
    });
    await openAgent("Clipboard parity fixture");
    await terminal()
      .locator(".xterm-helper-textarea")
      .evaluate((target) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "first\r\nsecond \x1b[201~");
        target.dispatchEvent(
          new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData,
          }),
        );
      });
    const submissions = () =>
      readFile(pasteWireLog, "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
    await expect
      .poll(visibleRows)
      .toEqual(expect.arrayContaining(["> first", "| second ␛[201~"]));
    assert.equal(
      await submissions(),
      "",
      "Clipboard paste must not submit the draft",
    );
    await page.screenshot({ path: join(output, "agent-clipboard-draft.png") });
    await page.keyboard.press("Enter");
    await expect
      .poll(submissions)
      .toBe(JSON.stringify("first\nsecond ␛[201~") + "\n");
    await typeCommand("exit");
    await expect.poll(visibleRows).toContain("PARITY_AGENT_EXITED");
    await closePanel();
    return {
      status: "passed",
      checks: [
        "ConPTY agent retained both clipboard lines without submitting",
        "embedded escape was displayed as printable text",
        "one explicit Enter submitted the complete draft once",
      ],
    };
  });

  const imeName = "IME parity fixture";
  if (imeCases.some(({ id }) => selected(id))) {
    await configureAgent({
      name: imeName,
      args: [imeWireLog, "--trace-input"],
    });
  }
  const setScreenReader = async (enabled) => {
    const id = "yomni.terminal";
    const config = await call("pluginConfiguration", "read", { id });
    await call("pluginConfiguration", "save", {
      id,
      revision: config.revision,
      overrides: { ...config.overrides, screenReaderMode: enabled },
    });
  };
  for (const scenario of imeCases) {
    await run(scenario.id, async () => {
      const rawLog = `${imeWireLog}.raw`;
      await writeFile(rawLog, "");
      if (scenario.screenReader) await setScreenReader(true);
      const terminalTab = strip().getByRole("tab", {
        name: imeName,
        exact: true,
      });
      const received = () => readFile(rawLog, "utf8");
      try {
        await openAgent(imeName);
        if (scenario.screenReader)
          await expect(
            terminal().locator(".xterm-accessibility-tree"),
          ).toBeAttached();
        const textarea = terminal().locator(".xterm-helper-textarea");
        await replayIme(textarea, scenario);
        if (scenario.dispose) await expect(terminalTab).toHaveCount(0);
        await expect.poll(received, { timeout: 3_000 }).toBe(scenario.expected);
        await delay(120);
        assert.equal(await received(), scenario.expected);
        if (scenario.id === "terminal-ime-chinese-candidate") {
          await commitChromiumImeCandidate(page, textarea, async () => {
            const preedit = terminal().locator(".composition-view.active");
            await expect(preedit).toHaveText("nihao");
            await expect(preedit).toBeVisible();
            assert.equal(await received(), scenario.expected);
            await page.screenshot({
              path: join(output, "terminal-ime-chinese-preedit.png"),
            });
          });
          await expect.poll(received).toBe(scenario.expected + "你好");
          await delay(120);
          assert.equal(await received(), scenario.expected + "你好");
          await page.screenshot({
            path: join(output, "terminal-ime-chinese-draft.png"),
          });
        }
        if (scenario.id === "terminal-ime-no-stale-transaction") {
          await replayIme(textarea, { events: standaloneImeBackspace });
          await expect.poll(received).toBe(scenario.expected + "\x7f");
        }
      } finally {
        await writeFile(join(output, `${scenario.id}.raw`), await received());
        if (await terminalTab.count()) await closePanel();
        if (scenario.screenReader) await setScreenReader(false);
      }
    });
  }

  await run("file-open-edit-save", async () => {
    const openFileManager = async () => {
      await openLauncher();
      await launcher()
        .getByRole("button", { name: "File Manager", exact: true })
        .click();
    };
    const file = page
      .getByRole("treeitem", { name: "tracked.txt", exact: true })
      .filter({ visible: true });
    const editor = page
      .locator(".file-pane:not([inert]) .editor-host:visible")
      .getByRole("textbox");
    await openFileManager();
    await file.click();
    await expect(editor).toHaveText("original fixture");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("edited parity fixture");
    await page.keyboard.press("ControlOrMeta+s");
    await expect
      .poll(() => readFile(trackedFile, "utf8"))
      .toBe("edited parity fixture");
    await closePanel();
    await expect(editor).toHaveCount(0);
    await openFileManager();
    await file.click();
    await expect(editor).toHaveText("edited parity fixture");
  });
  const fileManager = strip().getByRole("tab", {
    name: "File Manager",
    exact: true,
  });
  if (await fileManager.count()) {
    await fileManager.click();
    await closePanel();
  }

  await run("source-control-open-diff", async () => {
    await writeFile(trackedFile, "edited parity fixture");
    assert.equal(git("diff", "--cached", "--name-only").trim(), "");
    assert.equal(git("diff", "--name-only").trim(), "tracked.txt");
    await page
      .getByRole("button", { name: "Toggle terminal drawer", exact: true })
      .click();
    const drawer = page.getByRole("complementary", {
      name: "bottom panel group",
      exact: true,
    });
    await drawer
      .getByRole("button", { name: "New panel", exact: true })
      .click();
    const menu = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) =>
        new URL(candidate.url()).pathname.endsWith("/menu.html"),
      );
    assert.ok(menu, "the native panel menu is available");
    await menu
      .getByRole("menuitem", { name: "Change Review", exact: true })
      .click();
    const review = page.locator("[data-host-plugin-panel]:visible").filter({
      has: page.getByRole("button", { name: "Review scope", exact: true }),
    });
    const scope = review.getByRole("button", {
      name: "Review scope",
      exact: true,
    });
    await scope.click();
    await page
      .getByText("Unstaged", { exact: true })
      .filter({ visible: true })
      .click();
    await expect(scope).toContainText("Unstaged");
    const active = review.locator(".review-retained:not([inert])");
    await expect(
      active
        .locator(".review-file-heading")
        .filter({ hasText: "tracked.txt", visible: true })
        .first(),
    ).toBeVisible();
    const diff = active.locator("diffs-container [data-content]");
    await expect(
      diff
        .locator('[data-line-type="change-deletion"]')
        .filter({ hasText: "original fixture" })
        .first(),
    ).toBeVisible();
    await expect(
      diff
        .locator('[data-line-type="change-addition"]')
        .filter({ hasText: "edited parity fixture" })
        .first(),
    ).toBeVisible();

    const renamedFile = "新 [name].txt";
    git("mv", "--", "tracked.txt", renamedFile);
    try {
      await scope.click();
      await page
        .getByText("Staged", { exact: true })
        .filter({ visible: true })
        .click();
      const renamedHeading = active
        .locator(".review-file-heading")
        .filter({ hasText: renamedFile });
      await expect(renamedHeading).toBeVisible();
      await expect(
        renamedHeading.locator('[data-path-change="renamed"]'),
      ).toContainText("tracked.txt");
      await expect(active.locator('[data-file="tracked.txt"]')).toHaveCount(0);
      await page.screenshot({
        path: join(output, "source-control-renamed-file.png"),
      });
    } finally {
      git("mv", "--", renamedFile, "tracked.txt");
    }
  });
  if (selected("source-control-open-diff")) {
    const drawer = page.getByRole("complementary", {
      name: "bottom panel group",
      exact: true,
    });
    if (await drawer.isVisible()) {
      await page
        .getByRole("button", { name: "Toggle terminal drawer", exact: true })
        .click();
    }
  }
  await run("source-control-commit", () =>
    checkProjectCommit({ page, expect, git, output, trackedFile }),
  );
  for (const shell of ["powershell", "cmd", "git-bash"]) {
    await run(`tab-bar-agent-launch-${shell}`, async () => {
      if (process.platform !== "win32") {
        return { status: "blocked", missing: "Windows host required." };
      }
      await selectParent();
      const launch = await shellMatrixLaunch(shell, output, fixture);
      if (launch.blocked) return { status: "blocked", missing: launch.blocked };
      const name = `Parity ${shell}`;
      await configureAgent({ name, ...launch });
      await openAgent(name);
      const input = () =>
        readFile(launch.log, "utf8").catch((error) => {
          if (error.code === "ENOENT") return "";
          throw error;
        });
      await expect.poll(input).toContain(`"shell":"${shell}"`);
      const started = JSON.parse((await input()).split("\n")[0]);
      samePath(started.cwd, workspace);
      await typeCommand("exit");
      await expect.poll(input).toMatch(/(?:^|\n)exit\n$/);
      await expect.poll(visibleRows).toContain("PARITY_AGENT_EXITED");
      await closePanel();
      return {
        status: "partial",
        checks: [
          `launched the agent through ${shell} from the tab bar`,
          "kept the project directory and paths containing spaces",
          "agent accepted keyboard input and exited",
        ],
        missing:
          "The preferred integrated shell does not select the agent runtime. The shell in this test was set explicitly as the CLI executable.",
      };
    });
  }
  await run("worktree-create-switch", () =>
    checkWorktreeSwitch({
      page,
      expect,
      call,
      strip,
      git,
      profile,
      workspace,
      openLauncher,
      launcher,
      openShell,
      readyShell,
      outputBetween,
      marker,
      focusTerminal,
      samePath,
      selectParent,
    }),
  );
} catch (error) {
  results.push({ id: "desktop-setup", status: "failed", error: String(error) });
  console.error(error);
  await page
    ?.screenshot({ path: join(output, "desktop-setup.png"), timeout: 2000 })
    .catch(() => {});
} finally {
  await Promise.race([cdp?.send("Browser.close").catch(() => {}), delay(1500)]);
  await Promise.race([browser?.close().catch(() => {}), delay(1500)]);
  if (app.exitCode === null) {
    await Promise.race([stopped, delay(3500)]);
    if (app.exitCode === null) app.kill();
  }
  await writeFile(join(output, "electron.stderr.log"), log);
  await writeFile(
    join(output, "results.json"),
    JSON.stringify({ source: sourceCommit, results }, null, 2) + "\n",
  );
}

if (results.some(({ status }) => status !== "passed")) process.exitCode = 1;
