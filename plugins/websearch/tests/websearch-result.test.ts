import { it, expect, vi } from "vitest";
import { searchView } from "../ui/search-view";
const searchUi = {
  id: "yomni.websearch.result",
  toolNames: ["web_search"],
  render: searchView,
};
import { fetchView } from "../ui/fetch-view";
const fetchUi = {
  id: "yomni.websearch.result",
  toolNames: ["web_fetch"],
  render: fetchView,
};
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
      data: { pending: true, message: expect.stringContaining("正在") },
      children: [],
    });
    expect((await render('{"error":"connect ETIMEDOUT"}')).data).toMatchObject({
      message: "connect ETIMEDOUT",
      failed: true,
    });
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
      expect((await render(raw)).data).toMatchObject({
        message: expect.stringContaining("格式无法识别"),
      });
    }
  },
);
it("defaults to Bing and Startpage without overriding an existing Bing choice", async () => {
  const host = {
    pluginId: "test",
    storagePath: "",
    signal: context.signal,
    grantedPermissions: new Set<never>(),
  };
  expect((await settings(host)).engines).toEqual(["bing", "startpage"]);
  expect(
    (
      await settings({
        ...host,
        config: {
          read: async () => ({
            revision: 1,
            values: { searchEngine: "bing" },
            overrides: {},
            inherited: {},
            sources: {},
          }),
        },
      })
    ).engines,
  ).toEqual(["bing"]);
});

it("uses the declared application network service even when legacy search proxy values remain", async () => {
  let endpoint = "http://app.example:8080";
  const call = vi.fn(async () => endpoint);
  const host = {
    pluginId: "example.search-consumer",
    storagePath: "",
    signal: context.signal,
    grantedPermissions: new Set<never>(),
    services: { networkQuery: { call } },
    config: {
      read: async () => ({
        values: { proxyEnabled: true, proxyUrl: "http://legacy.example:7890" },
      }),
    },
  };
  const options = await settings(host as never, "project");
  expect(await options.resolveProxy("https://example.com/")).toBe(endpoint);
  expect(call).toHaveBeenLastCalledWith(
    "resolve",
    { url: "https://example.com/" },
    { projectId: "project" },
  );
  endpoint = "";
  expect(await options.resolveProxy("https://example.com/")).toBe("");
  call.mockRejectedValueOnce(new Error("network unavailable"));
  await expect(options.resolveProxy("https://example.com/")).rejects.toThrow(
    "network unavailable",
  );
});
