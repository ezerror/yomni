import { it, expect } from "vitest";
import { searchView } from "../ui/search-view";
const searchUi = { id: "pal.websearch.result", toolNames:["web_search"], render: searchView };
import { fetchView } from "../ui/fetch-view";
const fetchUi = { id: "pal.websearch.result", toolNames:["web_fetch"], render: fetchView };
import { settings } from "../src/config";
const context = {
  sessionId: "s",
  runId: "r",
  signal: new AbortController().signal,
};
it.each([searchUi, fetchUi])(
  "renders pending, failed, truncated and malformed $id results without throwing",
  async (ui) => {
    const render = (raw?: string) =>
      ui.render(
        {
          id: ui.id,
          sessionId: "s",
          locale: "zh-CN",
          tool: {
            name: ui.toolNames![0]!,
            input: {},
            ...(raw === undefined ? {} : { result: raw }),
          },
        },
        context,
      );
    expect(await render()).toMatchObject({
      live: true,
      data: { pending: true, message: expect.stringContaining("正在") }, children: [],
    });
    expect(
      (await render('{"error":"connect ETIMEDOUT"}')).data,
    ).toMatchObject({ message: "connect ETIMEDOUT", failed: true });
    expect(
      (await render('{"truncated":true,"preview":"partial"}')).data,
    ).toMatchObject({ message: expect.stringContaining("预览") });
    for (const raw of [
      "null",
      "[]",
      "{}",
      "not-json",
      '{"results":null}',
      '{"title":"x","url":"file:///secret","text":"secret","truncated":false}',
    ]) {
      expect((await render(raw)).data).toMatchObject({ message: expect.stringContaining("格式无法识别") });
    }
  },
);
it("defaults to Bing without overriding an explicit engine choice", async () => {
  const host = {
    pluginId: "test",
    storagePath: "",
    signal: context.signal,
    grantedPermissions: new Set<never>(),
  };
  expect((await settings(host)).engine).toBe("bing");
  expect(
    (
      await settings({
        ...host,
        config: {
          read: async () => ({
            revision: 1,
            values: { searchEngine: "duckduckgo" },
            overrides: {},
            inherited: {},
            sources: {},
          }),
        },
      })
    ).engine,
  ).toBe("duckduckgo");
});
