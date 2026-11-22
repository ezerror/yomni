import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ToolResultStore } from "@yomni/tool-runtime";
import { ToolExecutor, ToolRegistry } from "@yomni/tool-runtime";
import { SkillRegistry } from "../../../packages/agent-host/src/skill-registry";
import { countTextTokens } from "@yomni/model-catalog/token-counter";
const context = {
  sessionId: "s",
  projectId: "p",
  runId: "r",
  signal: new AbortController().signal,
};

it("reads a previously written result after rebuilding the executor without rerunning the tool", async () => {
  const path = await mkdtemp(join(tmpdir(), "yomni-retained-test-"));
  const tools = new ToolRegistry();
  const value = { text: "prior result ".repeat(4096) };
  const invoke = vi.fn(async () => value);
  tools.register(
    "owner",
    {
      definition: {
        id: "record",
        title: "Record",
        description: "Record once",
        requiredPermissions: [],
        inputSchema: { type: "object" },
      },
      execute: invoke,
    },
    "1",
  );
  const executor = (revision: string) =>
    new ToolExecutor(tools, async () => true, undefined, undefined, {
      path,
      revision: () => revision,
    });
  try {
    const before = executor("same");
    const first = JSON.parse(
      await before.execute(
        { id: "write", name: "record", input: {} },
        context,
        900,
      ),
    );
    const after = executor("same");
    await after.loadResultReferences();
    const read = {
      id: "page",
      name: "tool_result_read",
      input: { resultRef: first.resultRef },
    };
    expect(
      JSON.parse(await after.execute(read, { ...context, sessionId: "other" }))
        .error,
    ).toBe("RESULT_REFERENCE_UNAVAILABLE");
    expect(JSON.parse(await after.execute(read, context)).content).toEqual(
      JSON.stringify(value),
    );
    const changed = executor("different");
    await changed.loadResultReferences();
    expect(JSON.parse(await changed.execute(read, context)).error).toBe(
      "RESULT_REFERENCE_UNAVAILABLE",
    );
    expect(invoke).toHaveBeenCalledTimes(1);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

it("uses token budgets without treating them as bytes and retains complete Unicode pages", async () => {
  const store = new ToolResultStore();
  const document = {
    content: "<tr><td>项目观察、工具调用与知识库</td></tr>\n".repeat(2400),
  };
  const serialized = JSON.stringify(document);
  const tokens = countTextTokens(serialized);
  expect(Buffer.byteLength(serialized)).toBeGreaterThan(tokens * 2);
  expect(
    store.format(document, context, () => true, undefined, undefined, tokens),
  ).toBe(serialized);
  const preview = JSON.parse(
    store.format(document, context, () => true, undefined, undefined, 8000),
  );
  expect(countTextTokens(JSON.stringify(preview))).toBeLessThanOrEqual(8000);
  let offset = 0,
    recovered = "";
  do {
    const page = (await store.read(
      { resultRef: preview.resultRef, offset },
      context,
      undefined,
      16000,
    )) as { content: string; nextOffset: number; hasMore: boolean };
    expect(countTextTokens(JSON.stringify(page))).toBeLessThanOrEqual(16000);
    recovered += page.content;
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
    if (!page.hasMore) break;
  } while (offset < serialized.length);
  expect(recovered).toBe(serialized);
});

it("returns a complete document when the caller budget fits and fills large retained pages within UTF-8 bounds", async () => {
  const store = new ToolResultStore();
  const document = { content: '文档😀\\"\n'.repeat(12000), complete: true };
  const serialized = JSON.stringify(document);
  const completeBudget = Buffer.byteLength(serialized, "utf8") + 512;
  expect(store.format(document, context, () => true, completeBudget)).toBe(
    serialized,
  );
  const preview = JSON.parse(
    store.format(document, context, () => true, 12000),
  );
  expect(preview.resultRef).toBeDefined();
  let offset = 0,
    recovered = "",
    pages = 0;
  do {
    const page = (await store.read(
      { resultRef: preview.resultRef, offset },
      context,
      64000,
    )) as {
      content: string;
      nextOffset: number;
      hasMore: boolean;
    };
    const bytes = Buffer.byteLength(JSON.stringify(page), "utf8");
    expect(bytes).toBeLessThanOrEqual(64000);
    if (page.hasMore) expect(bytes).toBeGreaterThan(63000);
    recovered += page.content;
    offset = page.nextOffset;
    pages++;
    if (!page.hasMore) break;
  } while (offset < serialized.length);
  expect(recovered).toBe(serialized);
  expect(pages).toBeLessThan(5);
  const excerpt = (await store.read(
    { resultRef: preview.resultRef, length: 128 },
    context,
  )) as { content: string };
  expect(excerpt.content).toBe(serialized.slice(0, 128));
});

it("scopes references and respects revocation with bounded paging", async () => {
  const store = new ToolResultStore();
  let allowed = true;
  const ref = store.put("x".repeat(150000), context, () => allowed)!;
  expect(await store.read({ resultRef: ref }, context)).toMatchObject({
    hasMore: true,
    nextOffset: 128000,
  });
  await expect(
    store.read({ resultRef: ref }, { ...context, sessionId: "other" }),
  ).rejects.toThrow("UNAVAILABLE");
  await expect(
    store.read({ resultRef: ref }, { ...context, projectId: "other" }),
  ).rejects.toThrow("UNAVAILABLE");
  expect(
    await store.read({ resultRef: ref, length: 256001 }, context),
  ).toMatchObject({ content: "x".repeat(150000), hasMore: false });
  allowed = false;
  expect(store.has(context)).toBe(false);
  await expect(store.read({ resultRef: ref }, context)).rejects.toThrow(
    "UNAVAILABLE",
  );
});

it("preserves plain instruction text, pages UTF-8 oversized text, and leaves JSON tools unchanged", async () => {
  const store = new ToolResultStore();
  const text = "第一行\n第二行";
  expect(store.format(text, context, () => true, undefined, "text")).toBe(text);
  expect(JSON.parse(store.format(text, context, () => true))).toBe(text);
  const large = "指令\n".repeat(1000);
  const envelope = store.format(large, context, () => true, 1024, "text");
  expect(Buffer.byteLength(envelope, "utf8")).toBeLessThanOrEqual(1024);
  const ref = JSON.parse(envelope).resultRef;
  let output = "",
    offset = 0;
  while (offset < large.length) {
    const page = (await store.read({ resultRef: ref, offset }, context)) as {
      content: string;
      nextOffset: number;
    };
    output += page.content;
    offset = page.nextOffset;
  }
  expect(output).toBe(large);
  expect(() =>
    store.format({}, context, () => true, undefined, "text"),
  ).toThrow("INVALID_TEXT_TOOL_RESULT");
});

it("revokes retained skill instructions when that skill is disabled even if other skills remain", async () => {
  const tools = new ToolRegistry();
  let enabled = true;
  const skills = new SkillRegistry(
    tools,
    (owner) => owner === "other" || enabled,
  );
  skills.register("large", {
    id: "large",
    name: "Large",
    description: "Large guidance",
    read: async () => "instruction\n".repeat(3000),
  });
  skills.register("other", {
    id: "other",
    name: "Other",
    description: "Other guidance",
    read: async () => "other",
  });
  const executor = new ToolExecutor(tools, async () => true);
  const result = JSON.parse(
    await executor.execute(
      { id: "large", name: "skill_execute", input: { skill: "large" } },
      context,
      1024,
    ),
  );
  expect(result.resultRef).toBeDefined();
  enabled = false;
  expect(
    executor.definitions(context).some((tool) => tool.id === "skill_execute"),
  ).toBe(true);
  const page = await executor.execute(
    {
      id: "revoked",
      name: "tool_result_read",
      input: { resultRef: result.resultRef },
    },
    context,
  );
  expect(JSON.parse(page).error).toBe("RESULT_REFERENCE_UNAVAILABLE");
  skills.close();
});

it("delivers complete skill instructions in one execution when the model context has room", async () => {
  const tools = new ToolRegistry();
  const skills = new SkillRegistry(tools, () => true);
  const body = "Skill instructions\n".repeat(2000) + "END_OF_COMPLETE_SKILL";
  skills.register("visualize", {
    id: "visualize",
    name: "visualize",
    description: "Visualize",
    read: async () => body,
  });
  const executor = new ToolExecutor(tools, async () => true);
  const result = await executor.execute(
    { id: "load-once", name: "skill_execute", input: { skill: "visualize" } },
    context,
    100_000,
  );
  expect(result).toContain(body);
  expect(result.startsWith("<command-message>")).toBe(true);
  expect(result).not.toContain("Partial result preview");
  expect(executor.definitions(context).map((tool) => tool.id)).not.toContain(
    "tool_result_read",
  );
  skills.close();
});

it("evicts by capacity and expires references", async () => {
  const store = new ToolResultStore(10);
  const first = store.put("123456", context, () => true)!;
  store.put("abcdef", context, () => true);
  await expect(store.read({ resultRef: first }, context)).rejects.toThrow(
    "UNAVAILABLE",
  );
  expect(store.put("x".repeat(11), context, () => true)).toBeUndefined();
  const expired = new ToolResultStore(10, 0);
  const ref = expired.put("a", context, () => true)!;
  await expect(expired.read({ resultRef: ref }, context)).rejects.toThrow(
    "UNAVAILABLE",
  );
});

it("retrieves full oversized results without rerunning the source and stops on disable", async () => {
  const registry = new ToolRegistry();
  let calls = 0;
  const data = { content: "test".repeat(8000), end: "final" };
  registry.register("source", {
    definition: {
      id: "large",
      title: "large",
      description: "",
      inputSchema: {},
      requiredPermissions: [],
    },
    execute: async () => {
      calls++;
      return data;
    },
  });
  const executor = new ToolExecutor(registry, async () => true);
  const result = JSON.parse(
    await executor.execute({ id: "call", name: "large", input: {} }, context),
  );
  expect(result.resultRef).toBeDefined();
  let offset = 0,
    text = "";
  do {
    const page = JSON.parse(
      await executor.execute(
        {
          id: `page${offset}`,
          name: "tool_result_read",
          input: { resultRef: result.resultRef, offset },
        },
        context,
      ),
    );
    text += page.content;
    offset = page.nextOffset;
    if (!page.hasMore) break;
  } while (offset < 100_000);
  expect(JSON.parse(text)).toEqual(data);
  expect(calls).toBe(1);
  registry.setEnabled("source", false, true);
  expect(
    JSON.parse(
      await executor.execute(
        {
          id: "blocked",
          name: "tool_result_read",
          input: { resultRef: result.resultRef },
        },
        context,
      ),
    ).error,
  ).toBe("RESULT_REFERENCE_UNAVAILABLE");
});

it("awaits remote retained-result verification and rechecks synchronous revocation after it settles", async () => {
  const store = new ToolResultStore();
  let finish!: (value: boolean) => void;
  let available = true;
  const reference = store.put(
    "retained",
    context,
    () => available,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  )!;
  const first = store.read({ resultRef: reference }, context);
  available = false;
  finish(true);
  await expect(first).rejects.toThrow("RESULT_REFERENCE_UNAVAILABLE");
  available = true;
  const second = store.read({ resultRef: reference }, context);
  finish(false);
  await expect(second).rejects.toThrow("RESULT_REFERENCE_UNAVAILABLE");
});

it("retains complete large results and earlier references without default count, capacity or expiry quotas", async () => {
  vi.useFakeTimers();
  try {
    const store = new ToolResultStore();
    const content = "x".repeat(8_000_001);
    const first = store.put(content, context, () => true)!;
    for (let i = 0; i < 70; i++) store.put(String(i), context, () => true);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(
      await store.read({ resultRef: first, length: content.length }, context),
    ).toMatchObject({ content, hasMore: false });
  } finally {
    vi.useRealTimers();
  }
});
