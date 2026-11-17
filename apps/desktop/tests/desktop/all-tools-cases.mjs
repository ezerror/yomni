import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export class CaseBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = "CaseBlockedError";
  }
}

const text = (value) =>
  typeof value === "string" ? value : JSON.stringify(value);
const contains = (marker) => (value) =>
  assert.ok(text(value)?.includes(marker), `Missing result marker: ${marker}`);
const last = (ctx, tool) => {
  const result = ctx.state.results.findLast((item) => item.tool === tool);
  assert.ok(result, `Missing prior result: ${tool}`);
  return result.value;
};
const step = (tool, input, check, extra = {}) => ({
  tool,
  input,
  assert: check,
  ...extra,
});
const group = (id, steps, extra = {}) => ({
  id,
  tools: [...new Set(steps.map((item) => item.tool))],
  steps,
  ...extra,
});
const fileContains = (path, marker) => async (_value, ctx) =>
  contains(marker)(await readFile(join(ctx.workspace, path), "utf8"));
const terminal = (ctx) => ({ tabId: last(ctx, "terminal_open").tabId });
const todoId = (ctx) => {
  const found = last(ctx, "todo_manage").todos.find(
    (item) => item.content === "ALL_TOOLS_TODO_OK",
  );
  assert.ok(found, "Fixture todo is missing");
  return found.id;
};
const blocked = (id, tools, blockedReason, steps = []) => ({
  id,
  tools,
  steps,
  blockedReason,
});
const available = (value, unconfiguredMessage) => {
  if (
    unconfiguredMessage !== undefined &&
    value?.status === "unavailable" &&
    value.message === unconfiguredMessage
  )
    throw new CaseBlockedError(value.message);
  assert.equal(value.status, "ok");
};
const networkUnavailable = (value) => {
  const error = value?.error;
  const detail = typeof error === "string" ? error : error?.code;
  return typeof detail === "string" &&
    /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_CONNECTION_TIMED_OUT|ERR_INTERNET_DISCONNECTED|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED)\b/.test(
      detail,
    )
    ? `The public read-only fixture is unreachable: ${detail}`
    : undefined;
};
const previewHtml =
  '<!doctype html><html><body><h1>ALL_TOOLS_PREVIEW_OK</h1><button id="preview-action">Fixture button</button></body></html>';
const skill = (ctx) => {
  const entry = last(ctx, "extensions_manage").skills.find(
    (item) =>
      item.invocationId === "yomni-fixture" ||
      item.name === "Yomni isolated fixture",
  );
  assert.ok(entry, "The real conversation workspace skill was not discovered");
  return entry.invocationId || entry.id;
};
const tab = (ctx) => {
  const id = last(ctx, "browser_create").instanceId;
  assert.equal(typeof id, "string");
  return { instanceId: id };
};

/** Deterministic business cases. Definitions alone are never execution evidence. */
export async function createCases({
  workspace,
  baseUrl,
  platform,
  browserFirst = false,
}) {
  const directory = join(workspace, "all-tools");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "upload.txt"), "ALL_TOOLS_UPLOAD_OK\n");
  await writeFile(
    join(directory, "seed.txt"),
    "ALL_TOOLS_SEED_OK\nsecond line\n",
  );
  await writeFile(
    join(directory, "retained.txt"),
    [
      "ALL_TOOLS_RESULT_HEAD",
      ...Array.from({ length: 4096 }, (_, index) =>
        createHash("sha256")
          .update(`all-tools-retained-${index}`)
          .digest("hex"),
      ),
      "ALL_TOOLS_RESULT_TAIL",
      "",
    ].join("\n"),
  );
  const skillDirectory = join(workspace, ".yomni", "skills", "yomni-fixture");
  await mkdir(join(skillDirectory, "resources"), { recursive: true });
  await writeFile(
    join(skillDirectory, "SKILL.md"),
    "---\nname: Yomni isolated fixture\ndescription: Isolated all-tools test instructions\n---\n\nALL_TOOLS_SKILL_OK. Read resources/marker.txt; do not call external services.\n",
  );
  await writeFile(
    join(skillDirectory, "resources", "marker.txt"),
    "ALL_TOOLS_SKILL_RESOURCE_OK\n",
  );
  const url = (path) => new URL(path, baseUrl).href;
  const cases = [
    ...(browserFirst
      ? [
          group("browser-create-first", [
            step("browser_create", { url: url("/browser-a") }, (value) => {
              assert.equal(typeof value.instanceId, "string");
              assert.equal(value.url, url("/browser-a"));
            }),
            step(
              "browser_screenshot",
              (ctx) => tab(ctx),
              (value) => {
                assert.ok(
                  value.images?.some(
                    (image) =>
                      image.data?.length > 100 &&
                      image.mimeType.startsWith("image/"),
                  ),
                );
              },
            ),
            step(
              "browser_close",
              (ctx) => tab(ctx),
              (value, ctx) => assert.equal(value.closed, tab(ctx).instanceId),
            ),
          ]),
        ]
      : []),
    group("browser-list-independent", [
      step("browser_list", {}, (value) => assert.ok(Array.isArray(value))),
    ]),
    group("browser-navigate-default", [
      step(
        "browser_navigate",
        { url: url("/browser-a") },
        contains(
          "Browser page unavailable. Open this conversation and use create/list first.",
        ),
        { expectedError: true },
      ),
    ]),
    group("browser-local-page", [
      step("browser_create", { url: url("/browser-a") }, (value) => {
        assert.equal(typeof value.instanceId, "string");
        assert.equal(value.url, url("/browser-a"));
      }),
      step("browser_list", {}, (value, ctx) => {
        assert.ok(Array.isArray(value));
        assert.ok(
          value.some((item) => item.instanceId === tab(ctx).instanceId),
        );
      }),
      step(
        "browser_focus",
        (ctx) => tab(ctx),
        (value, ctx) => {
          assert.equal(value.instanceId, tab(ctx).instanceId);
          assert.equal(value.active, true);
        },
      ),
      step(
        "browser_wait",
        (ctx) => ({
          ...tab(ctx),
          selector: "#name",
          state: "visible",
          timeoutMs: 5000,
        }),
        (value) => assert.equal(value.matched, true),
      ),
      step(
        "browser_type",
        (ctx) => ({
          ...tab(ctx),
          selector: "#name",
          text: "ALL_TOOLS_BROWSER_OK",
          clear: true,
        }),
        (value) => assert.equal(value.typed, "ALL_TOOLS_BROWSER_OK".length),
      ),
      step(
        "browser_press_key",
        (ctx) => ({ ...tab(ctx), key: "Tab" }),
        (value) => assert.equal(value.pressed, "Tab"),
      ),
      step(
        "browser_hover",
        (ctx) => ({ ...tab(ctx), selector: "#hover" }),
        (value) => assert.equal(value.hovered, true),
      ),
      step(
        "browser_click",
        (ctx) => ({ ...tab(ctx), selector: "#apply" }),
        (value) => assert.equal(value.clicked, true),
      ),
      step(
        "browser_evaluate",
        (ctx) => ({
          ...tab(ctx),
          expression: "document.querySelector('#result').textContent",
        }),
        (value) => assert.equal(value, "ALL_TOOLS_BROWSER_OK"),
      ),
      step(
        "browser_select_option",
        (ctx) => ({ ...tab(ctx), selector: "#choice", values: ["b"] }),
        (value) => assert.deepEqual(value.values, ["b"]),
      ),
      step(
        "browser_upload_file",
        (ctx) => ({
          ...tab(ctx),
          selector: "#upload",
          files: [join(directory, "upload.txt")],
        }),
        (value) => assert.equal(value.uploaded, 1),
      ),
      step(
        "browser_get_tab_content",
        (ctx) => ({ ...tab(ctx), maxChars: 12000 }),
        contains("ALL_TOOLS_BROWSER_OK"),
      ),
      step(
        "browser_devtools",
        (ctx) => ({ ...tab(ctx), action: "snapshot" }),
        contains("ALL_TOOLS_BROWSER_OK"),
      ),
      step(
        "browser_screenshot",
        (ctx) => tab(ctx),
        (value) => {
          assert.ok(
            value.images?.some(
              (image) =>
                image.data?.length > 100 && image.mimeType.startsWith("image/"),
            ),
          );
        },
      ),
      step(
        "browser_navigate",
        (ctx) => ({ ...tab(ctx), url: url("/browser-b") }),
        (value) => assert.equal(value.url, url("/browser-b")),
      ),
      step(
        "browser_back",
        (ctx) => tab(ctx),
        (value) => assert.equal(value.url, url("/browser-a")),
      ),
      step(
        "browser_forward",
        (ctx) => tab(ctx),
        (value) => assert.equal(value.url, url("/browser-b")),
      ),
      step(
        "browser_close",
        (ctx) => tab(ctx),
        (value, ctx) => assert.equal(value.closed, tab(ctx).instanceId),
      ),
      step("browser_list", {}, (value, ctx) => {
        assert.ok(Array.isArray(value));
        assert.ok(
          !value.some((item) => item.instanceId === tab(ctx).instanceId),
          "Closed fixture tab remains listed",
        );
      }),
    ]),
    group("filesystem-and-search", [
      step(
        "filesystem_read",
        { path: "all-tools/seed.txt" },
        contains("ALL_TOOLS_SEED_OK"),
      ),
      step(
        "filesystem_create",
        {
          path: "all-tools/created.txt",
          content: "ALL_TOOLS_CREATE_OK\nsecond line\n",
        },
        fileContains("all-tools/created.txt", "ALL_TOOLS_CREATE_OK"),
      ),
      step(
        "filesystem_replace_edit",
        {
          path: "all-tools/created.txt",
          searchContent: "ALL_TOOLS_CREATE_OK",
          replaceContent: "ALL_TOOLS_EDIT_OK",
        },
        fileContains("all-tools/created.txt", "ALL_TOOLS_EDIT_OK"),
      ),
      step(
        "filesystem_copy",
        {
          path: "all-tools/copied.txt",
          sourceFilePath: "all-tools/created.txt",
          sourceStartLine: 1,
          sourceEndLine: 2,
        },
        fileContains("all-tools/copied.txt", "ALL_TOOLS_EDIT_OK"),
      ),
      step(
        "grep_search",
        { path: "all-tools", pattern: "ALL_TOOLS_EDIT_OK", regex: false },
        (value) => {
          contains("created.txt")(value);
          contains("ALL_TOOLS_EDIT_OK")(value);
        },
      ),
      step("glob_files", { path: "all-tools", glob: "**/*.txt" }, (value) => {
        contains("created.txt")(value);
        contains("copied.txt")(value);
      }),
      step(
        "research_project",
        {
          objective: "Locate the isolated edited fixture marker",
          queries: [
            { path: "all-tools", pattern: "ALL_TOOLS_EDIT_OK", regex: false },
          ],
        },
        contains("created.txt"),
      ),
    ]),
    group(
      "large-result-read",
      [
        step("filesystem_read", { path: "all-tools/retained.txt" }, (value) => {
          assert.equal(typeof value.resultRef, "string");
          assert.ok(value.resultRef.length);
          assert.equal(value.readTool, "tool_result_read");
        }),
        step(
          "tool_result_read",
          (ctx) => ({
            resultRef: last(ctx, "filesystem_read").resultRef,
            offset: 0,
            length: 2048,
          }),
          (value, ctx) => {
            assert.equal(
              value.resultRef,
              last(ctx, "filesystem_read").resultRef,
            );
            assert.equal(value.offset, 0);
            assert.ok(value.nextOffset > 0 && value.nextOffset <= 2048);
            assert.equal(value.hasMore, true);
            assert.ok(value.totalCharacters > 24000);
            contains("ALL_TOOLS_RESULT_HEAD")(value.content);
          },
          { infrastructure: true, direct: true },
        ),
      ],
      { tools: ["filesystem_read"] },
    ),
    group("terminal-command-and-pty", [
      step(
        "terminal_execute",
        {
          command: "echo ALL_TOOLS_EXEC_OK",
          description: "Print the isolated test marker",
          workingDirectory: ".",
          timeout: 10000,
        },
        contains("ALL_TOOLS_EXEC_OK"),
      ),
      step("terminal_session", { action: "list" }, (value) =>
        assert.ok(Array.isArray(value.sessions)),
      ),
      step(
        "terminal_open",
        {
          cwd: ".",
          cols: 90,
          rows: 24,
          ...(platform === "win32"
            ? {
                shellPath:
                  process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe",
              }
            : { shellPath: "/bin/sh" }),
        },
        (value) => {
          assert.equal(typeof value.tabId, "string");
          assert.equal(value.alive, true);
        },
      ),
      step("terminal_list", {}, (value, ctx) =>
        assert.ok(
          value.terminals.some((item) => item.tabId === terminal(ctx).tabId),
        ),
      ),
      step(
        "terminal_focus",
        (ctx) => terminal(ctx),
        (value) => assert.equal(value.active, true),
      ),
      step(
        "terminal_send",
        (ctx) => ({
          ...terminal(ctx),
          input: "echo ALL_TOOLS_PTY_OK\r",
          description: "Print the PTY fixture marker",
        }),
        (value) => assert.equal(value.ok, true),
      ),
      step(
        "terminal_wait",
        (ctx) => ({ ...terminal(ctx), timeoutMs: 5000, idleMs: 300 }),
        (value) => assert.equal(value.timedOut, false),
      ),
      step(
        "terminal_read",
        (ctx) => ({ ...terminal(ctx), cursor: 0, waitMs: 100 }),
        contains("ALL_TOOLS_PTY_OK"),
      ),
      step(
        "terminal_resize",
        (ctx) => ({ ...terminal(ctx), cols: 110, rows: 32 }),
        (value) => {
          assert.equal(value.cols, 110);
          assert.equal(value.rows, 32);
        },
      ),
      step(
        "terminal_close",
        (ctx) => terminal(ctx),
        (value) => {
          assert.equal(value.ok, true);
          assert.equal(value.alive, false);
        },
      ),
      step("terminal_list", {}, (value, ctx) =>
        assert.ok(
          !value.terminals.some((item) => item.tabId === terminal(ctx).tabId),
        ),
      ),
    ]),
    group("todo-lifecycle", [
      step(
        "todo_manage",
        { action: "add", content: "ALL_TOOLS_TODO_OK" },
        contains("ALL_TOOLS_TODO_OK"),
      ),
      step(
        "todo_manage",
        (ctx) => ({
          action: "update",
          todoId: todoId(ctx),
          status: "completed",
        }),
        (value) =>
          assert.equal(
            value.todos.find((item) => item.content === "ALL_TOOLS_TODO_OK")
              ?.status,
            "completed",
          ),
      ),
      step("todo_manage", { action: "get" }, contains("ALL_TOOLS_TODO_OK")),
      step(
        "todo_manage",
        (ctx) => ({ action: "delete", todoId: todoId(ctx) }),
        (value) =>
          assert.ok(
            !value.todos.some((item) => item.content === "ALL_TOOLS_TODO_OK"),
          ),
      ),
    ]),
    group("public-web-fetch", [
      step(
        "web_fetch",
        { url: "https://example.com", maxChars: 12000 },
        contains("Example Domain"),
        { blockedOnError: networkUnavailable },
      ),
    ]),
    group("visualization-snapshot", [
      step(
        "skill_execute",
        { skill: "yomni.visualize.visualize" },
        (value, ctx) => {
          const match =
            /write the complete fragment using an available authorized file-writing tool to (file:\/\/[^\s<>]+)\/<title>\.html/.exec(
              text(value),
            );
          assert.ok(
            match,
            "The visualize skill must return this run's public authorized artifact directory",
          );
          ctx.state.visualizationPath = `${match[1]}/all-tools-preview.html`;
        },
      ),
      step(
        "filesystem_create",
        (ctx) => ({ path: ctx.state.visualizationPath, content: previewHtml }),
        async (_value, ctx) =>
          assert.equal(
            await readFile(fileURLToPath(ctx.state.visualizationPath), "utf8"),
            previewHtml,
          ),
      ),
      step(
        "ui_preview",
        (ctx) => ({
          path: ctx.state.visualizationPath,
          width: 700,
          appearance: "light",
          waitMs: 100,
        }),
        (value) => {
          assert.deepEqual(value.errors, []);
          assert.ok(value.images?.some((image) => image.data?.length > 100));
        },
      ),
      step(
        "ui_publish",
        (ctx) => ({
          path: ctx.state.visualizationPath,
          title: "ALL_TOOLS_PREVIEW_OK",
        }),
        (value) => {
          assert.equal(typeof value.path, "string");
          assert.ok(value.directive);
        },
      ),
      step(
        "ui_read",
        (ctx) => ({ path: last(ctx, "ui_publish").path }),
        contains("ALL_TOOLS_PREVIEW_OK"),
      ),
    ]),
    group("local-skill-discovery", [
      step(
        "extensions_manage",
        { action: "list", includeDisabled: true },
        (value) => {
          assert.ok(Array.isArray(value.skills));
          assert.ok(Array.isArray(value.mcp));
          assert.ok(
            value.skills.some(
              (item) =>
                item.invocationId === "yomni-fixture" ||
                item.name === "Yomni isolated fixture",
            ),
          );
        },
      ),
      step(
        "skill_execute",
        (ctx) => ({ skill: skill(ctx) }),
        contains("ALL_TOOLS_SKILL_OK"),
      ),
      step(
        "skill_resource_read",
        (ctx) => ({
          skill: skill(ctx),
          path: "resources/marker.txt",
          offset: 0,
        }),
        contains("ALL_TOOLS_SKILL_RESOURCE_OK"),
      ),
    ]),
    group(
      "conversation-attachment",
      [
        step(
          "attachment_read",
          (ctx) => ({ attachmentId: ctx.state.attachmentId }),
          contains("ALL_TOOLS_UPLOAD_OK"),
        ),
      ],
      {
        prepare: async (ctx) => {
          if (!ctx.attachFixture)
            throw new CaseBlockedError(
              "Upload the local fixture through the public attachment service before starting this conversation's run",
            );
          ctx.state.attachmentId = await ctx.attachFixture(
            join(directory, "upload.txt"),
          );
          assert.equal(typeof ctx.state.attachmentId, "string");
          ctx.state.attachmentIds = [
            ...new Set([
              ...(ctx.state.attachmentIds || []),
              ctx.state.attachmentId,
            ]),
          ];
        },
      },
    ),
    group("notification-create", [
      step(
        "notifications_manage",
        {
          title: "ALL_TOOLS_NOTICE_OK",
          body: "Isolated all-tools fixture notification",
        },
        (value) => assert.equal(value.title, "ALL_TOOLS_NOTICE_OK"),
      ),
    ]),
    group("empty-knowledge-query", [
      step(
        "knowledge_search",
        { query: "ALL_TOOLS_NO_SUCH_FACT", limit: 1 },
        (value) => {
          available(value);
          assert.ok(Array.isArray(value.matches));
          assert.equal(value.matches.length, 0);
        },
      ),
    ]),
    group("memory-query", [
      step("memory_search", { query: "ALL_TOOLS_NO_SUCH_MEMORY" }, (value) => {
        available(value, "请在记忆面板配置并连接服务");
        assert.ok(Array.isArray(value.memories));
      }),
    ]),
    group(
      "agent-team-lifecycle",
      [
        step("agent_roles", {}, (value) => {
          assert.ok(Array.isArray(value.roles));
          assert.ok(
            value.roles.length,
            "The selected real team must have frozen members",
          );
        }),
        step(
          "agent_spawn",
          (ctx) => ({
            roleId: last(ctx, "agent_roles").roles[0].id,
            task: "Reply ALL_TOOLS_CHILD_OK only. Do not use tools.",
            mode: "foreground",
          }),
          (value) => {
            assert.equal(typeof value.id, "string");
            assert.notEqual(value.status, "failed", value.error);
          },
        ),
        step("agent_list", {}, (value, ctx) =>
          assert.ok(
            value.tasks.some((item) => item.id === last(ctx, "agent_spawn").id),
          ),
        ),
        step(
          "agent_wait",
          (ctx) => ({ ids: [last(ctx, "agent_spawn").id], timeoutMs: 0 }),
          (value, ctx) =>
            assert.ok(
              value.tasks.some(
                (item) => item.id === last(ctx, "agent_spawn").id,
              ),
            ),
        ),
        step(
          "agent_stop",
          (ctx) => ({ id: last(ctx, "agent_spawn").id }),
          (value) => assert.equal(value.stopped, true),
        ),
      ],
      {
        prepare: async (ctx) => {
          const catalog = await ctx.call("executors", "list", {
            projectId: ctx.projectId,
            sessionId: ctx.sessionId,
          });
          const team = catalog.items.find((item) => item.kind === "team");
          if (!team)
            throw new CaseBlockedError(
              "No real team executor is available in this isolated project",
            );
          ctx.state.executor = team.reference;
        },
      },
    ),
    group("computer-driver-status", [
      step("computer_status", {}, (value) => {
        assert.equal(typeof value.installed, "boolean");
        assert.equal(value.platform, platform);
        assert.equal(typeof value.requiredVersion, "string");
      }),
    ]),
    group("future-schedule-lifecycle", [
      step(
        "schedule_manage",
        () => ({
          action: "create",
          title: "ALL_TOOLS_FUTURE_JOB",
          prompt: "Isolated fixture; never dispatch during this test",
          at: new Date(Date.now() + 86400000).toISOString(),
        }),
        (value) => {
          assert.equal(value.job.title, "ALL_TOOLS_FUTURE_JOB");
          assert.equal(value.job.status, "active");
        },
      ),
      step(
        "schedule_manage",
        (ctx) => ({ action: "pause", id: last(ctx, "schedule_manage").job.id }),
        (value) => assert.equal(value.job.status, "paused"),
      ),
      step(
        "schedule_manage",
        (ctx) => ({
          action: "resume",
          id: last(ctx, "schedule_manage").job.id,
        }),
        (value) => assert.equal(value.job.status, "active"),
      ),
      step(
        "schedule_manage",
        (ctx) => ({
          action: "remove",
          id: last(ctx, "schedule_manage").job.id,
        }),
        (value) => assert.equal(typeof value.removed, "string"),
      ),
      step("schedule_manage", { action: "list" }, (value) =>
        assert.ok(
          !value.jobs.some((item) => item.title === "ALL_TOOLS_FUTURE_JOB"),
        ),
      ),
    ]),
    group("worktree-lifecycle", [
      step(
        "worktrees_list",
        {},
        (value) => assert.ok(Array.isArray(value.entries)),
        {
          before: (ctx) => {
            if (!ctx.gitReady)
              throw new CaseBlockedError(
                "Temporary fixture repository needs a real initial Git commit",
              );
          },
        },
      ),
      step(
        "worktrees_create",
        {
          name: "all-tools-fixture",
          ref: "HEAD",
          mode: "deferred",
          workers: 1,
        },
        (value) => {
          assert.equal(typeof value.id, "string");
          assert.equal(value.state, "pending");
          assert.equal(typeof value.path, "string");
        },
      ),
      step(
        "worktrees_materialize",
        (ctx) => ({ id: last(ctx, "worktrees_create").id }),
        (value) => assert.equal(value.state, "ready"),
      ),
      step(
        "worktrees_checkout",
        (ctx) => ({
          id: last(ctx, "worktrees_create").id,
          ref: "HEAD",
          detached: true,
        }),
        (value) => assert.equal(typeof value.checkoutMs, "number"),
      ),
      step(
        "worktrees_remove",
        (ctx) => ({ id: last(ctx, "worktrees_create").id }),
        (value) => assert.equal(value.removed, true),
        {
          before: async (ctx) => {
            if (!ctx.checkWorktreeCleanup)
              throw new CaseBlockedError(
                "Existing worktree cleanup checker must pass before removal",
              );
            try {
              await ctx.checkWorktreeCleanup(
                last(ctx, "worktrees_create").path,
              );
            } catch (error) {
              throw new CaseBlockedError(
                `Worktree cleanup check did not pass: ${error.message}`,
              );
            }
          },
        },
      ),
      step("worktrees_list", {}, (value, ctx) =>
        assert.ok(
          !value.entries.some(
            (item) => item.id === last(ctx, "worktrees_create").id,
          ),
        ),
      ),
    ]),
    group(
      "question-real-user-response",
      [
        step(
          "ask_user_question",
          {
            questions: [
              {
                id: "fixture-choice",
                title: "Choose the isolated fixture answer",
                options: ["ALL_TOOLS_ANSWER_OK", "Other fixture answer"],
                allowOther: false,
              },
            ],
          },
          (value) => {
            assert.equal(value.answered, true);
            assert.equal(value.cancelled, false);
            assert.deepEqual(value.selectedOptions, ["ALL_TOOLS_ANSWER_OK"]);
          },
        ),
      ],
      {
        interact: async (ctx) => {
          const question = ctx.page
            .locator(".yomni-question-interaction[data-status='waiting']")
            .last();
          await question.waitFor({ state: "visible", timeout: 20000 });
          await question
            .getByRole("radio")
            .filter({ hasText: "ALL_TOOLS_ANSWER_OK" })
            .click();
          // This single-choice question submits through the public component's
          // normal goNext/onComplete path; no domain command is called by the test.
          // The runner verifies the returned answer; the widget may unmount.
        },
      },
    ),
    group(
      "assistant-memory-and-agents",
      [
        step(
          "assistant_memory",
          {
            action: "save",
            kind: "note",
            text: "ALL_TOOLS_ASSISTANT_MEMORY_OK",
          },
          (value, ctx) => {
            assert.equal(typeof value.id, "string");
            assert.equal(value.text, "ALL_TOOLS_ASSISTANT_MEMORY_OK");
            ctx.state.assistantMemoryId = value.id;
          },
        ),
        step(
          "assistant_memory",
          { action: "search", query: "ALL_TOOLS_ASSISTANT_MEMORY_OK" },
          (value, ctx) =>
            assert.ok(
              value.memories.some(
                (item) => item.id === ctx.state.assistantMemoryId,
              ),
            ),
        ),
        step("assistant_agents", { action: "roles" }, (value) =>
          assert.deepEqual(value.roles, []),
        ),
        step(
          "assistant_memory",
          (ctx) => ({ action: "forget", id: ctx.state.assistantMemoryId }),
          (value) => assert.equal(value.removed, true),
        ),
        step(
          "assistant_memory",
          { action: "search", query: "ALL_TOOLS_ASSISTANT_MEMORY_OK" },
          (value, ctx) => {
            assert.ok(Array.isArray(value.memories));
            assert.ok(
              !value.memories.some(
                (item) => item.id === ctx.state.assistantMemoryId,
              ),
            );
          },
        ),
      ],
      {
        prepare: async (ctx) => {
          if (!ctx.openAssistantFixture)
            throw new CaseBlockedError(
              "Create and open a real assistant conversation through its public workspace-mode command before running this case",
            );
          const opened = await ctx.openAssistantFixture({
            name: "All tools isolated assistant",
            prompt:
              "Follow the user's deterministic local acceptance steps. Do not call external services.",
            memoryEnabled: true,
            tools: "inherit",
          });
          assert.equal(typeof opened.assistantId, "string");
          assert.equal(typeof opened.sessionId, "string");
          ctx.state.assistantId = opened.assistantId;
          ctx.state.sessionId = opened.sessionId;
        },
      },
    ),
    blocked(
      "native-computer-session-required",
      [
        "computer_tools",
        "computer_observe",
        "computer_action",
        "computer_release",
      ],
      "Needs an installed native driver plus a controlled native target/window and permissions; this test does not install a driver or manipulate the user's desktop",
    ),
    blocked(
      "external-search-provider",
      ["web_search"],
      "Internet search uses a real external search provider; a localhost fetch fixture is not an equivalent successful search",
    ),
    blocked(
      "workflow-review-required",
      ["workflow_generate", "workflow_resume"],
      "Generate requires real workflow review/Execute interaction; resume additionally needs an actual failed flow checkpoint. No invented flowId or direct service bypass is used",
    ),
    blocked(
      "paid-image-generation",
      ["image_generate"],
      "Requires the configured independent OpenAI/Codex image provider and account/quota, and saves a paid generated resource; no real account is used by this local suite",
    ),
  ];
  return cases;
}
