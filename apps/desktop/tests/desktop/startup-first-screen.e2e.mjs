import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";

const { values } = parseArgs({
  options: {
    executable: { type: "string" },
    output: { type: "string" },
    runs: { type: "string", default: "5" },
    baseline: { type: "string" },
  },
});
assert(
  values.executable && values.output,
  "Supply --executable <Yomni.exe> and --output <new directory>",
);
const executable = resolve(values.executable);
const output = resolve(values.output);
const runs = Number(values.runs);
const baseline = values.baseline
  ? JSON.parse(await readFile(resolve(values.baseline), "utf8"))
  : undefined;
assert(
  Number.isInteger(runs) && runs > 0,
  "Supply a positive integer for --runs",
);
await mkdir(dirname(output), { recursive: true });
await mkdir(output);
const resources = join(dirname(executable), "resources");
const hash = async (file) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
const report = {
  executable,
  mainSha256: await hash(join(resources, "app/out/main/index.js")),
  pluginsLockSha256: await hash(join(resources, "plugins/lock.json")),
  runs,
  samples: [],
};
const auth = createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ external: { email: true } }));
});
await new Promise((done) => auth.listen(0, "127.0.0.1", done));
const config = join(output, "fixture.yml");
await writeFile(
  config,
  [
    "version: 1",
    "profile: default",
    "profiles:",
    "  default:",
    "    plugins:",
    "      yomni.user-accounts:",
    "        enabled: true",
    "        config:",
    `          supabaseUrl: http://127.0.0.1:${auth.address().port}`,
    "          supabasePublishableKey: sb_publishable_fixture",
    "      yomni.updates:",
    "        enabled: false",
    "",
  ].join("\n"),
);

async function until(check, description, timeout = 45000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(12);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function measure(mode, index, profile) {
  const env = {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_CONFIG: config,
    YOMNI_STARTUP_PROFILE: "1",
  };
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "ELECTRON_RENDERER_URL",
    "YOMNI_PLUGINS_DIR",
    "YOMNI_TRUSTED_CORE_PLUGINS_DIR",
    "YOMNI_DEFAULT_CONFIG",
    "YOMNI_DEV_BRIDGE_DIR",
    "YOMNI_TEST_DATA",
  ])
    delete env[key];
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  // Start the actual executable directly. Playwright's Electron launcher pauses
  // the main process for its debugger before Electron can reach app readiness.
  const processHandle = spawn(executable, ["--remote-debugging-port=0"], {
    cwd: dirname(executable),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const sample = { mode, index, pid: processHandle.pid };
  const logs = [];
  for (const stream of [processHandle.stdout, processHandle.stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  let browser, page;
  const requests = [];
  try {
    const endpoint = await until(() => {
      assert.equal(
        processHandle.exitCode,
        null,
        "Product exited before exposing its debugging port",
      );
      return logs.join("").match(/DevTools listening on (ws:\/\/\S+)/)?.[1];
    }, "the debugging port");
    // Electron may create its hidden window before the initial CDP handshake.
    // Attach once its real document exists so that Playwright sees the page.
    const targetList = new URL("/json/list", endpoint);
    targetList.protocol = "http:";
    await until(async () => {
      const targets = await fetch(targetList).then((response) =>
        response.json(),
      );
      return targets.some(
        (target) =>
          target.type === "page" && target.url.startsWith("yomni-application:"),
      );
    }, "the application document");
    sample.documentTargetMs = elapsed();
    browser = await chromium.connectOverCDP(endpoint);
    sample.debuggerAttachedMs = elapsed();
    for (const context of browser.contexts()) {
      context.on("requestfinished", (request) => {
        if (!request.url().startsWith("yomni-application:")) return;
        const timing = request.timing();
        if (timing.responseEnd >= 0)
          requests.push({
            path: new URL(request.url()).pathname,
            duration: Math.round(timing.responseEnd),
            finishedMs: elapsed(),
          });
      });
    }
    page = await until(
      () =>
        browser
          .contexts()
          .flatMap((context) => context.pages())
          .find(
            (page) =>
              page.url().startsWith("yomni-application:") &&
              new URL(page.url()).pathname.endsWith("/index.html"),
          ),
      "the workbench page",
    );
    const composer = page.getByRole("textbox", { name: /^(Message|消息)$/i });
    const field =
      mode === "fresh"
        ? page.locator(".account-login-card input[type=email]")
        : composer;
    // Locator.waitFor periodically backs off to 500 ms; the benchmark needs
    // approximately one frame of sampling precision throughout boot.
    const visible = page
      .waitForFunction(
        async () =>
          document.visibilityState === "visible" &&
          (await globalThis.yomniPlatform?.window.state())?.visible === true,
      )
      .then(() => {
        sample.nativeVisibleMs = elapsed();
      });
    const painted = async (locator) => {
      await Promise.all([
        visible,
        until(() => locator.isVisible(), "visible business control"),
      ]);
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      return elapsed();
    };
    const search = page.getByRole("button", {
      name: /^(Search chats|搜索对话)$/i,
    });
    const observeNavigation = async () => {
      sample.navigationVisibleMs = await painted(search);
      if (mode !== "navigation") return;
      await search.click();
      const palette = page.getByRole("combobox", {
        name: /搜索对话或运行命令|Search chats or run a command/i,
      });
      await page.waitForFunction(
        () => !!document.querySelector(".workbench-chat .composer textarea")
          ?.getClientRects().length,
      );
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      assert.ok(
        await palette.evaluate((input) => input.ownerDocument.activeElement === input),
        "The command palette must keep keyboard focus when the composer appears",
      );
      await page.keyboard.press("x");
      assert.equal(await palette.inputValue(), "x");
      sample.navigationActionConfirmedMs = elapsed();
      await page.screenshot({ path: join(output, "search-action.png") });
    };
    const observeInput = async () => {
      sample.contentVisibleMs = await painted(field);
      await field.evaluate((el) => {
        el.addEventListener(
          "input",
          () => {
            el.dataset.firstInputEpoch = String(
              performance.timeOrigin + performance.now(),
            );
          },
          { once: true },
        );
      });
      await field.press("x");
      const input = await field.evaluate((el) => ({
        value: el.value ?? el.textContent,
        epoch: Number(el.dataset.firstInputEpoch),
      }));
      assert.equal(input.value, "x");
      assert.ok(
        Number.isFinite(input.epoch),
        "The editor must receive the native input event",
      );
      sample.firstInputEventMs = Math.round(
        input.epoch - performance.timeOrigin - started,
      );
      sample.inputMs = elapsed();
      if (mode === "fresh") await field.press("Backspace");
    };
    if (mode === "navigation") await observeNavigation();
    else
      await Promise.all([
        observeInput(),
        mode === "workspace" && observeNavigation(),
      ]);
    sample.renderer = await page.evaluate((processLaunch) => {
      const navigation = performance.getEntriesByType("navigation")[0];
      return {
        navigationStartMs: Math.round(performance.timeOrigin - processLaunch),
        responseStart: navigation.responseStart,
        domContentLoaded: navigation.domContentLoadedEventEnd,
        firstContentfulPaint: performance.getEntriesByName(
          "first-contentful-paint",
        )[0]?.startTime,
        longestResources: performance
          .getEntriesByType("resource")
          .sort((a, b) => b.duration - a.duration)
          .slice(0, 8)
          .map((entry) => ({
            path: new URL(entry.name).pathname,
            duration: Math.round(entry.duration),
          })),
      };
    }, performance.timeOrigin + started);
    sample.renderer.longestRequests = requests
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 8);
    if (index === 1 && mode === "fresh")
      await page.screenshot({ path: join(output, mode + ".png") });
    if (mode === "fresh" && index === 1) {
      await page
        .getByRole("button", { name: /^(Skip sign-in|跳过登录)$/i })
        .click();
      await composer.waitFor({ timeout: 45000 });
    }
    const phases = await until(() => {
      const lines = logs.join("");
      const stages = lines.match(/\[yomni\.startup\] (\[[^\r\n]+\])/);
      const details = [
        ...lines.matchAll(/\[yomni\.startup\.detail\] (\{[^\r\n]+\})/g),
      ].map((match) => JSON.parse(match[1]));
      const background = lines.match(/\[yomni\.startup\.background\] (\d+)/);
      if (
        !stages ||
        (baseline && !background) ||
        !details.some(
          (phase) =>
            phase.phase === "plugins.activation" && phase.status === "ok",
        )
      )
        return undefined;
      assert(
        !lines.includes("Plugin activation issues") &&
          !lines.includes("Background plugin startup failed"),
        "Plugin startup failed",
      );
      return {
        stages: JSON.parse(stages[1]),
        backgroundMs: background ? Number(background[1]) : undefined,
        activation: details.filter(
          (phase) => phase.phase === "plugins.activation",
        ),
        loadedPlugins: [
          ...new Set(
            details
              .filter(
                (phase) =>
                  phase.phase === "plugin.module" && phase.status === "ok",
              )
              .map((phase) => phase.pluginId),
          ),
        ].sort(),
      };
    }, "completed startup diagnostics");
    Object.assign(sample, phases);
    if (mode === "navigation") {
      const palette = page.getByRole("combobox", {
        name: /搜索对话或运行命令|Search chats or run a command/i,
      });
      assert.equal(await palette.inputValue(), "x");
      await page.keyboard.press("Escape");
      await palette.waitFor({ state: "hidden" });
    }
    if (mode === "workspace") {
      // Keep the first keystroke through plugin startup and the subsequent
      // rendering frames, including asynchronously restored composer state.
      await delay(500);
      assert.equal(
        await field.evaluate((el) => el.value ?? el.textContent),
        "x",
      );
      sample.firstInputRetained = true;
      await field.press("Backspace");
      if (index === 1)
        await page.screenshot({ path: join(output, "workspace.png") });
    }
    if (baseline)
      assert.deepEqual(
        sample.loadedPlugins,
        baseline.samples.find(
          (it) =>
            it.mode === (mode === "navigation" ? "workspace" : mode) &&
            it.index === index,
        ).loadedPlugins,
      );
  } catch (error) {
    sample.failure =
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error);
    const pages =
      browser?.contexts().flatMap((context) => context.pages()) ?? [];
    sample.targets = pages.map((item) => item.url());
    page ??= pages[0];
    if (page) {
      await page
        .screenshot({
          path: join(output, `${mode}-failure.png`),
          timeout: 3000,
        })
        .catch(() => {});
      sample.failurePage = (
        await page
          .locator("body")
          .innerText({ timeout: 1000 })
          .catch(() => "")
      ).slice(0, 1000);
      const searchInput = page.getByRole("combobox", {
        name: /搜索对话或运行命令|Search chats or run a command/i,
      });
      if (await searchInput.isVisible().catch(() => false)) {
        await searchInput.press("Escape", { timeout: 1500 }).catch(() => {});
        await searchInput
          .waitFor({ state: "hidden", timeout: 1500 })
          .catch(() => {});
      }
    }
    throw error;
  } finally {
    if (page) {
      void page
        .evaluate(() => globalThis.yomniPlatform.window.close())
        .catch(() => {});
      void page
        .getByRole("button", { name: /^(Quit|退出)$/ })
        .click({ timeout: 3000 })
        .catch(() => {});
    }
    const normalExit = await until(
      () => processHandle.exitCode !== null,
      "normal process shutdown",
      12000,
    ).catch(() => false);
    if (
      !normalExit &&
      processHandle.exitCode === null &&
      !processHandle.signalCode
    ) {
      sample.forcedShutdown = true;
      processHandle.kill();
      await until(
        () => processHandle.exitCode !== null || processHandle.signalCode,
        "failed run process cleanup",
        5000,
      );
    }
    await browser?.close().catch(() => {});
    sample.exitCode = processHandle.exitCode;
    sample.exitSignal = processHandle.signalCode;
    report.samples.push(sample);
    await writeFile(
      join(output, "result.json"),
      JSON.stringify(report, null, 2),
    );
    await writeFile(join(output, `${mode}-${index}.log`), logs.join(""));
    console.log(
      JSON.stringify({
        mode,
        index,
        contentVisibleMs: sample.contentVisibleMs,
        firstInputEventMs: sample.firstInputEventMs,
        inputMs: sample.inputMs,
        exitCode: sample.exitCode,
      }),
    );
  }
  assert.equal(sample.exitCode, 0, "The benchmark process must exit cleanly");
}

try {
  let skippedProfile;
  for (let index = 1; index <= runs; index++) {
    const freshProfile = await mkdtemp(join(output, "profile-"));
    await measure("fresh", index, freshProfile);
    skippedProfile ??= freshProfile;
    await measure("workspace", index, skippedProfile);
  }
  // Click navigation in a separate launch so its dialog cannot cover the
  // composer being timed by the ordinary launches.
  await measure("navigation", 1, skippedProfile);
} finally {
  await new Promise((done) => auth.close(done));
}
