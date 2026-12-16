import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, isAbsolute, join, relative } from "node:path";

export async function checkProjectCommit({
  page,
  expect,
  git,
  output,
  trackedFile,
}) {
  const marker = join(output, "pre-commit-ran");
  const hooks = join(output, "hooks");
  await mkdir(hooks);
  // Git for Windows runs the sh hook with its ordinary PATH. The script proves Node actually ran.
  await writeFile(
    join(hooks, "marker.cjs"),
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "hook ran");\n`,
  );
  await writeFile(
    join(hooks, "pre-commit"),
    '#!/bin/sh\nnode "$(dirname "$0")/marker.cjs"\n',
    { mode: 0o755 },
  );
  await writeFile(trackedFile, "ORCA project commit fixture\n");
  assert.equal(git("diff", "--cached", "--name-only").trim(), "");
  assert.equal(git("diff", "--name-only").trim(), basename(trackedFile));

  await page
    .locator(".plugin-header-slot")
    .getByRole("button", { name: "Project actions", exact: true })
    .filter({ visible: true })
    .click();
  await page.getByRole("button", { name: "提交改动", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "提交改动", exact: true });
  await dialog
    .getByRole("textbox", { name: "提交说明", exact: true })
    .fill("test: golden daily loop");
  const includeAll = dialog.getByRole("switch", { name: "包含全部改动" });
  await expect(includeAll).not.toBeChecked();
  await includeAll.click();
  await dialog.getByRole("button", { name: "提交", exact: true }).click();
  await expect.poll(() => git("status", "--porcelain")).toBe("");
  assert.equal(
    git("show", "-s", "--format=%an%n%ae%n%s", "HEAD")
      .trim()
      .replaceAll("\r\n", "\n"),
    "Parity fixture\nparity@fixture.invalid\ntest: golden daily loop",
  );
  assert.equal(await readFile(marker, "utf8"), "hook ran");
  return {
    status: "partial",
    checks: [
      "native project action staged all changes and committed",
      "repository clean",
      "commit author and message matched",
      "Git ran the Node pre-commit hook",
    ],
    missing:
      "Stage a single file independently in source control and verify its move from the unstaged list to the staged list.",
  };
}

export async function checkWorktreeSwitch({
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
}) {
  const worktrees = () =>
    git("worktree", "list", "--porcelain")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("worktree "))
      .map((line) => line.slice(9));
  const model = "worktree-test-" + crypto.randomUUID().slice(0, 8);
  let worktreeCountAtRequest;
  let receivedModel;
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (data) => {
      body += data;
    });
    request.on("end", () => {
      try {
        receivedModel = JSON.parse(body).model;
      } catch {
        response.writeHead(400).end();
        return;
      }
      if (receivedModel !== model) {
        response.writeHead(422).end();
        return;
      }
      worktreeCountAtRequest = worktrees().length;
      const delta = {
        choices: [
          {
            index: 0,
            delta: { content: "Fixture worktree ready." },
            finish_reason: "stop",
          },
        ],
      };
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(`data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`);
    });
    request.resume();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const command = (shell, value) =>
    shell === "powershell"
      ? `Write-Output PARITY_BEGIN; ${value.powerShell}; Write-Output PARITY_END`
      : shell === "cmd"
        ? `echo PARITY_BEGIN & ${value.cmd} & echo PARITY_END`
        : `printf 'PARITY_BEGIN\\n'; ${value.posix}; printf 'PARITY_END\\n'`;
  const processId = async (shell) => {
    const pid = await outputBetween(
      command(shell, {
        powerShell: "$PID",
        cmd: "node -p process.ppid",
        posix: "printf '%s\\n' $$",
      }),
    );
    assert.match(pid, /^[1-9]\d*$/);
    return pid;
  };
  const directory = (shell) =>
    outputBetween(
      command(shell, {
        powerShell: "(Get-Location).Path",
        cmd: "cd",
        posix: "pwd",
      }),
    );
  const pathsBefore = worktrees();
  assert.equal(
    pathsBefore.length,
    1,
    "fixture starts with exactly one worktree",
  );
  try {
    const connection = await call("modelOperations", "save", {
      name: "Loopback fixture",
      protocol: "openai-chat",
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      apiKey: "fixture-only",
      models: [model],
      defaultModel: model,
      enabled: true,
    });
    assert.ok(connection.id);
    await call("modelOperations", "setDefault", {
      selection: { profileId: connection.id, model, reasoningEffort: "none" },
    });
    await selectParent();
    await openShell();
    const parentShell = await readyShell();
    samePath(await directory(parentShell), workspace);
    const parentPid = await processId(parentShell);
    await marker("PARITY_PARENT", parentShell);
    const parentTabId = await strip()
      .getByRole("tab", { name: "Terminal", exact: true, selected: true })
      .getAttribute("id");
    assert.ok(parentTabId, "the original terminal tab has a stable identifier");

    await openLauncher();
    await launcher()
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
    const chooser = page.getByRole("button", {
      name: "Execution environment",
      exact: true,
    });
    await chooser.click();
    const newWorktree = page
      .getByText(/^(New worktree|新建工作树)$/)
      .filter({ visible: true });
    await newWorktree.first().click();
    const prompt = "Create and switch worktree fixture";
    const composer = page.locator(".composer textarea:visible");
    await composer.fill(prompt);
    // A saved connection alone need not be selected on a machine with a native CLI.
    // Abort before sending if the composer did not pick this run's loopback model.
    await expect(
      page.locator(".composer .yomni-picker-trigger-name:visible"),
    ).toHaveText(model);
    await composer.press("Enter");
    await expect(
      page
        .getByLabel("Conversation", { exact: true })
        .getByText("Fixture worktree ready.", { exact: true }),
    ).toBeVisible({ timeout: 35_000 });
    assert.equal(receivedModel, model);
    await expect.poll(worktrees).toHaveLength(2);
    assert.equal(
      worktreeCountAtRequest,
      2,
      "Git worktree must exist before the model request",
    );
    const child = worktrees().find((path) => !pathsBefore.includes(path));
    assert.ok(child);
    const profileRelative = relative(profile, child);
    assert.ok(
      profileRelative &&
        !isAbsolute(profileRelative) &&
        !profileRelative.startsWith(".."),
    );
    await access(join(child, ".git"));

    await openShell();
    const childShell = await readyShell();
    const childPid = await processId(childShell);
    assert.notEqual(childPid, parentPid);
    samePath(await directory(childShell), child);
    await marker("PARITY_CHILD", childShell);
    const checks = [
      "created a registered Git worktree before the first model request",
      "child terminal used the worktree path and a distinct shell PID",
    ];
    const environment = { parentPid, childPid };
    try {
      await selectParent();
      checks.push(
        "returned to the original conversation directly from the child terminal",
      );
      const parentTab = strip()
        .getByRole("tab", { name: "Terminal", exact: true })
        .and(strip().locator(`[id=${JSON.stringify(parentTabId)}]`));
      await parentTab.click();
      await expect(page.locator(".panel-main-content")).toHaveCount(1);
      await focusTerminal();
      assert.equal(await processId(parentShell), parentPid);
      samePath(await directory(parentShell), workspace);
      await marker("PARITY_PARENT_RESTORED", parentShell);
    } catch (error) {
      return {
        status: "failed",
        missing:
          "Return to the original conversation and restore its terminal.",
        error: String(error),
        checks,
        environment,
      };
    }
    return {
      status: "partial",
      missing:
        "ORCA creates and selects a named workspace in the sidebar. Yomni switches through the sidebar's conversations.",
      checks: [
        ...checks,
        "returning to the original conversation retained the original shell PID",
      ],
      environment,
    };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
