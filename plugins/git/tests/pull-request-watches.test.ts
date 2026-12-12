import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  githubRepository,
  pullRequestNumber,
  pullRequestChanges,
  readPullRequest,
  type PullRequestState,
} from "../src/github-pull-request";
import { PullRequestWatches } from "../src/pull-request-watches";

const sha = "a".repeat(40);
const open: PullRequestState = {
  state: "open",
  conflicts: false,
  comments: 0,
  review: 0,
  failed: [],
};
const subscription = {
  sessionId: "s1",
  projectId: "p",
  repository: "example/repo",
  number: 7,
  locale: "en",
};
const dirs: string[] = [];
const signal = new AbortController().signal;
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function dir() {
  const path = await mkdtemp(join(tmpdir(), "yomni-pr-"));
  dirs.push(path);
  return path;
}
describe("GitHub pull request subscriptions", () => {
  it("binds copied links and numbers to the checked-out repository", () => {
    expect(githubRepository("git@github.com:Example/Repo.git")).toBe(
      subscription.repository,
    );
    expect(
      githubRepository("https://github.com.example.org/a/b"),
    ).toBeUndefined();
    expect(pullRequestNumber("#7", subscription.repository)).toBe(7);
    expect(
      pullRequestNumber(
        "https://github.com/example/repo/pull/7#issuecomment-123",
        subscription.repository,
      ),
    ).toBe(7);
    expect(() =>
      pullRequestNumber(
        "https://github.com/another/repo/pull/7",
        subscription.repository,
      ),
    ).toThrow();
  });
  it("checks the actual PR head and finds reviews and failed checks after the first page", async () => {
    const transport = vi.fn(async (address: RequestInfo | URL) => {
      const url = new URL(String(address));
      expect(url.origin).toBe("https://api.github.com");
      const page = url.searchParams.get("page");
      const nextLink = (rel: string, n: number) => ({
        link: `<https://api.github.com/path?page=${n}>; rel="${rel}"`,
      });
      if (url.pathname.endsWith("/pulls/7"))
        return Response.json({
          state: "open",
          comments: 2,
          review_comments: 1,
          mergeable: false,
          head: { sha },
        });
      if (url.pathname.endsWith("/reviews"))
        return Response.json([{ id: page === "3" ? 42 : 1 }], {
          headers: page === "1" ? nextLink("last", 3) : {},
        });
      if (url.pathname.endsWith(sha + "/check-runs"))
        return Response.json(
          {
            check_runs: [
              {
                id: Number(page),
                name: "build",
                conclusion: page === "2" ? "failure" : "success",
              },
            ],
          },
          { headers: page === "1" ? nextLink("next", 2) : {} },
        );
      if (url.pathname.endsWith(sha + "/status"))
        return Response.json({ state: "failure" });
      throw new Error("Unexpected URL " + url);
    });
    const current = await readPullRequest(
      transport,
      subscription.repository,
      7,
      signal,
    );
    expect(current).toEqual({
      state: "open",
      conflicts: true,
      comments: 3,
      review: 42,
      failed: ["build#2", "status#" + sha],
    });
    expect(pullRequestChanges(open, current, false)).toEqual([
      "New comments",
      "New review",
      "Merge conflict",
      "CI checks failed",
    ]);
  });
  it("restores subscriptions, delivers changes once, retries failed delivery and stops after merge", async () => {
    const path = await dir();
    let state = open;
    const read = vi.fn(async () => structuredClone(state));
    const publish = vi.fn(async () => {});
    const first = new PullRequestWatches(path, read, publish, signal);
    await first.follow(subscription, signal);
    const watcher = new PullRequestWatches(path, read, publish, signal);
    state = { ...open, comments: 2 };
    publish.mockRejectedValueOnce(new Error("temporarily offline"));
    const now = Date.now();
    await watcher.poll(now);
    await watcher.poll(now + 600_001);
    await watcher.poll(now + 1_200_002);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls[0]).toEqual(publish.mock.calls[1]);
    expect(publish).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        body: "New comments",
        target: { type: "conversation", sessionId: "s1" },
      }),
    );
    state = { ...open, state: "merged" };
    await watcher.poll(now + 1_800_003);
    const count = read.mock.calls.length;
    await watcher.poll(now + 2_400_005);
    expect(read).toHaveBeenCalledTimes(count);
    expect(await watcher.get("s1")).toMatchObject({ state: "merged" });
    await watcher.remove("s1");
    expect(
      await new PullRequestWatches(path, read, publish, signal).get("s1"),
    ).toBeNull();
  });
  it("discards polling results when the user stops following during a request", async () => {
    let resolve!: (state: PullRequestState) => void, started!: () => void;
    const reading = new Promise<void>((ready) => {
      started = ready;
    });
    const read = vi
      .fn(async () => open)
      .mockImplementationOnce(async () => open)
      .mockImplementationOnce(() => {
        started();
        return new Promise<PullRequestState>((ready) => {
          resolve = ready;
        });
      });
    const publish = vi.fn();
    const watcher = new PullRequestWatches(await dir(), read, publish, signal);
    await watcher.follow(subscription, signal);
    const polling = watcher.poll(Date.now() + 600_001);
    await reading;
    await watcher.remove("s1");
    resolve({ ...open, comments: 3 });
    await polling;
    expect(publish).not.toHaveBeenCalled();
    expect(await watcher.get("s1")).toBeNull();
  });
});
