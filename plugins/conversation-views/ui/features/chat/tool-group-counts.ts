import type { ToolPresentation } from "@yomni/contracts";

type GroupCategory = "command" | "terminal" | "file" | "edit" | "search" | "web" | "other";

type GroupEntry = {
  definition?: { presentation?: Pick<ToolPresentation, "kind"> | undefined } | undefined;
  call?: { name: string } | undefined;
  cli?: { icon: ToolPresentation["icon"] } | undefined;
};

export function toolGroupCounts(
  entries: readonly GroupEntry[],
): ReadonlyMap<GroupCategory, number> {
  const counts = new Map<GroupCategory, number>();
  for (const { definition, cli, call } of entries) {
    const kind = definition?.presentation?.kind;
    let category: GroupCategory = "other";
    if (cli?.icon === "terminal") category = "command";
    else if (kind === "terminal") category = "terminal";
    else if (kind === "edit" || cli?.icon === "edit") category = "edit";
    else if (kind === "file" || cli?.icon === "file") category = "file";
    else if (kind === "web" || kind === "browser" || call?.name === "cli.webSearch") category = "web";
    else if (kind === "search" || cli?.icon === "search") category = "search";
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return counts;
}

export function toolGroupSummary(
  entries: readonly GroupEntry[],
  label: (zh: string, en: string) => string,
  locale: string,
): string {
  const counts = toolGroupCounts(entries);
  const commandCount = (counts.get("command") ?? 0) + (counts.get("terminal") ?? 0);
  const command = label("运行了命令", commandCount === 1 ? "ran a command" : "ran commands");
  const actions: Record<GroupCategory, string> = {
    command,
    terminal: command,
    file: label("读取了文件", "read files"),
    edit: label("修改了文件", "edited files"),
    web: label("查阅了网络资料", "reviewed web sources"),
    search: label("进行了搜索", "searched"),
    other: label("调用了工具", counts.get("other") === 1 ? "called a tool" : "called tools"),
  };
  const parts = new Set([...counts.keys()].map((category) => actions[category]));
  return new Intl.ListFormat(locale, { type: "conjunction" })
    .format([...parts])
    .replace(/^./u, (letter) => letter.toUpperCase());
}
