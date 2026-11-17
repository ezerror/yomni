import { afterEach, expect, it, vi } from "vitest";
import { FEATURED_SKILLS, skillMarket } from "../src/market";

afterEach(() => vi.unstubAllGlobals());

it("browses featured packages offline without downloading or executing anything", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(await skillMarket(" ", new AbortController().signal)).toEqual({
    entries: FEATURED_SKILLS,
    source: "featured",
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("searches the directory and only maps installable, distinct GitHub skill sources", async () => {
  const fetch = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        skills: [
          {
            id: "example/skills/pdf",
            name: "pdf",
            source: "example/skills",
            installs: 12,
          },
          {
            id: "example/skills/pdf",
            name: "pdf",
            source: "example/skills",
            installs: 12,
          },
          { id: "website.test/pdf", name: "pdf", source: "website.test" },
          { id: "bad", name: "../escape", source: "example/skills" },
        ],
      }),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const result = await skillMarket("pdf & word", new AbortController().signal);
  const request = new URL(fetch.mock.calls[0]![0]);
  expect(request.origin).toBe("https://skills.sh");
  expect(request.searchParams.get("q")).toBe("pdf & word");
  expect(result.entries).toEqual([
    {
      id: "example/skills/pdf",
      name: "pdf",
      repository: "example/skills",
      source: "example/skills@pdf",
      url: "https://skills.sh/example/skills/pdf",
      installs: 12,
    },
  ]);
});

it("reports directory failures and rejects cancelled discovery instead of returning a false empty result", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response("", { status: 503 })),
  );
  await expect(
    skillMarket("pdf", new AbortController().signal),
  ).rejects.toThrow(/unavailable/);
  const controller = new AbortController();
  controller.abort();
  await expect(skillMarket("", controller.signal)).rejects.toThrow();
});

it("browses the online directory by page and preserves the stable installer slug", async () => {
  const fetch = vi.fn().mockImplementation(async () =>
    Response.json({
      skills: [
        {
          source: "example/skills",
          skillId: "popular-skill",
          name: "Popular skill",
          installs: 100,
        },
        {
          source: "example/skills",
          skillId: "popular-skill",
          name: "Popular skill",
          installs: 100,
        },
        { source: "website.test", skillId: "web-only", name: "Web only" },
      ],
      hasMore: true,
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const first = await skillMarket("", new AbortController().signal, 0);
  expect(fetch.mock.calls[0]?.[0]).toBe(
    "https://skills.sh/api/skills/all-time/0",
  );
  expect(first.entries).toHaveLength(FEATURED_SKILLS.length + 1);
  expect(first.entries[0]).toMatchObject({
    name: "Popular skill",
    source: "example/skills@popular-skill",
  });
  expect(first.nextPage).toBe(1);
  const next = await skillMarket("", new AbortController().signal, 1);
  expect(next.entries).toHaveLength(1);
  expect(next.nextPage).toBe(2);
});

it("falls back to featured skills only for an unavailable first page and reports a later-page failure", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => new Response("", { status: 503 })),
  );
  expect(await skillMarket("", new AbortController().signal, 0)).toEqual({
    entries: FEATURED_SKILLS,
    source: "featured",
  });
  await expect(
    skillMarket("", new AbortController().signal, 1),
  ).rejects.toThrow(/unavailable/);
});

it("never disguises a cancelled online request as an offline result", async () => {
  const controller = new AbortController();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => {
      controller.abort();
      throw controller.signal.reason;
    }),
  );
  await expect(skillMarket("", controller.signal, 0)).rejects.toThrow();
});
