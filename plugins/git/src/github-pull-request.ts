export interface PullRequestState {
  state: "open" | "merged" | "closed";
  comments: number;
  review: number;
  conflicts: boolean | null;
  failed: string[];
}

export function githubRepository(remote: string) {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)\/?$/i.exec(
      remote.trim(),
    );
  const repo = match?.[1]?.replace(/\.git$/i, "").toLowerCase();
  return repo &&
    repo.split("/").every((part) => part !== "." && part !== ".." && part)
    ? repo
    : undefined;
}

export function pullRequestNumber(value: string, repository: string) {
  const number = /^#?(\d+)$/.exec(value.trim())?.[1];
  const link =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?(?:[#?].*)?$/i.exec(
      value.trim(),
    );
  const result = Number(
    number ?? (link?.[1]?.toLowerCase() === repository ? link?.[2] : 0),
  );
  if (!Number.isSafeInteger(result) || result < 1)
    throw new Error("Invalid pull request");
  return result;
}

export class GitHubReadError extends Error {
  constructor(
    readonly status: number,
    readonly retryAt: number,
  ) {
    super("GitHub request failed");
  }
}

export async function readPullRequest(
  transport: typeof fetch,
  repository: string,
  number: number,
  signal: AbortSignal,
): Promise<PullRequestState> {
  async function request(path: string) {
    const response = await transport(
      `https://api.github.com/repos/${repository}/${path}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "Yomni-Change-Review",
        },
        signal,
        redirect: "error",
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      const retry = Number(response.headers.get("retry-after")) * 1000;
      const reset =
        response.headers.get("x-ratelimit-remaining") === "0"
          ? Number(response.headers.get("x-ratelimit-reset")) * 1000
          : 0;
      throw new GitHubReadError(
        response.status,
        Math.max(Date.now() + retry, reset),
      );
    }
    return response;
  }
  async function pages<T>(
    path: string,
    extract: (data: any) => T[],
    lastOnly = false,
  ) {
    const items: T[] = [];
    let page = 1;
    for (;;) {
      const response = await request(
        `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
      );
      const links = response.headers.get("link") ?? "";
      const data = extract(await response.json());
      const target = lastOnly && page === 1 ? "last" : "next";
      const next = links
        .split(",")
        .find((link) => link.includes('rel="' + target + '"'))
        ?.match(/[?&]page=(\d+)/)?.[1];
      if (!lastOnly || !next) items.push(...data);
      if (!next || Number(next) <= page) return items;
      page = Number(next);
    }
  }
  const pr = await (await request(`pulls/${number}`)).json();
  const state: PullRequestState = {
    state: pr.merged ? "merged" : pr.state === "closed" ? "closed" : "open",
    comments: pr.comments + pr.review_comments,
    review: 0,
    conflicts: typeof pr.mergeable === "boolean" ? !pr.mergeable : null,
    failed: [],
  };
  if (state.state !== "open") return state;
  if (!/^[0-9a-f]{40,64}$/i.test(pr.head?.sha))
    throw new Error("Missing pull request head");
  const [reviews, checks, status] = await Promise.all([
    pages<{ id: number }>(`pulls/${number}/reviews`, (rows) => rows, true),
    pages<{ name: string; id: number; conclusion: string | null }>(
      `commits/${pr.head.sha}/check-runs?filter=latest`,
      (data) => data.check_runs,
    ),
    request(`commits/${pr.head.sha}/status?per_page=1`).then((response) =>
      response.json(),
    ),
  ]);
  state.review = reviews.reduce((id, item) => Math.max(id, item.id), 0);
  state.failed = checks
    .filter((run) =>
      ["failure", "timed_out", "action_required", "startup_failure"].includes(
        run.conclusion ?? "",
      ),
    )
    .map((run) => run.name + "#" + run.id);
  if (status.state === "failure" || status.state === "error")
    state.failed.push("status#" + pr.head.sha);
  state.failed.sort();
  return state;
}

export function pullRequestChanges(
  last: PullRequestState,
  next: PullRequestState,
  zh: boolean,
) {
  const changes = [];
  if (last.state !== next.state && next.state !== "open")
    return [
      next.state === "merged"
        ? zh
          ? "已合并"
          : "Merged"
        : zh
          ? "已关闭"
          : "Closed",
    ];
  if (next.comments > last.comments)
    changes.push(zh ? "有新评论" : "New comments");
  if (next.review > last.review) changes.push(zh ? "有新审查" : "New review");
  if (next.conflicts && !last.conflicts)
    changes.push(zh ? "出现合并冲突" : "Merge conflict");
  if (next.failed.some((id) => !last.failed.includes(id)))
    changes.push(zh ? "持续集成检查失败" : "CI checks failed");
  return changes;
}
