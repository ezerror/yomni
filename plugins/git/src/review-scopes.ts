import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { git, repository } from "./git-backend";
export type ReviewScope = {
  kind: "turn" | "uncommitted" | "unstaged" | "staged" | "commit" | "branch";
  ref?: string;
};
export interface GitReviewOptions {
  commits: { ref: string; label: string; date?: string }[];
  currentBranch: string;
  defaultTargetBranch?: string;
  branches: { ref: string; label: string }[];
}
export async function reviewOptions(
  context: ToolContext,
  rootHint?: string,
): Promise<GitReviewOptions | undefined> {
  const root = rootHint ?? (await repository(context).catch(() => undefined));
  if (!root) return undefined;
  const [log, refs] = await Promise.all([
    git(root, ["log", "-20", "--format=%H%x09%s%x09%aI"], context.signal).catch(
      () => "",
    ),
    git(
      root,
      [
        "for-each-ref",
        "--count=100",
        "--format=%(refname)%09%(refname:short)%09%(symref)%09%(HEAD)",
        "refs/heads/",
        "refs/remotes/",
      ],
      context.signal,
    ),
  ]);
  // Resolve the checked-out branch from the same ref snapshot. A detached
  // HEAD, unborn branch or truncated list still needs the symbolic-ref fallback.
  const checkedOut = refs.split("\n").find(line => line.trimEnd().endsWith("\t*"));
  const currentBranch = checkedOut?.split("\t")[1] ??
    await git(root, ["symbolic-ref", "--short", "HEAD"], context.signal).catch(() => "HEAD");
  const parse = (value: string) =>
    value
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [ref, label, target] = line.trim().split("\t");
        return { ref: ref!, label: label!, target };
      });
  const branches = parse(refs).filter((item) => !item.target);
  const defaultTargetBranch = parse(refs).find(
    (item) => item.ref === "refs/remotes/origin/HEAD",
  )?.target;
  return {
    ...(defaultTargetBranch &&
    branches.some((item) => item.ref === defaultTargetBranch)
      ? { defaultTargetBranch }
      : {}),
    commits: log
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [ref, label, date] = line.split("\t");
        return { ref: ref!, label: label!, date };
      }),
    branches: branches.map(({ ref, label }) => ({ ref, label })),
    currentBranch: currentBranch.trim(),
  };
}
