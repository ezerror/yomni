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
