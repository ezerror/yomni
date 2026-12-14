import type {
  AgentSessionHistoryEntry,
  AgentSessionHistoryQuery,
} from "@yomni/contracts/model-cli";

const params = new URLSearchParams(location.search);
const locale =
  document.documentElement.dataset.locale ?? params.get("lang") ?? "en";
const mode =
  document.documentElement.dataset.theme ?? params.get("theme") ?? "light";
const zh = locale.startsWith("zh");
document.documentElement.lang = locale;

const entries: AgentSessionHistoryEntry[] = [
  {
    key: "sign-in",
    agent: "codex",
    title: zh ? "修复登录回调" : "Fix sign-in callback",
    preview: zh
      ? "检查回调地址和登录后的跳转逻辑。"
      : "Check the callback URL and post-login redirect.",
    model: "GPT-5.4",
    messageCount: 8,
    updatedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
  },
  {
    key: "api-tests",
    agent: "claude",
    title: zh ? "整理接口测试" : "Organize API tests",
    preview: zh
      ? "按接口分组，补齐异常场景。"
      : "Group tests by endpoint and cover error cases.",
    messageCount: 5,
    updatedAt: new Date(Date.now() - 44 * 60_000).toISOString(),
  },
].map((entry) => ({ ...entry, project: "Yomni" }));

let query: AgentSessionHistoryQuery = {};
let selected: string | undefined;

async function snapshot() {
  const needle = query.text?.toLowerCase() ?? "";
  const matches = entries.filter(
    (entry) =>
      (!query.agents || query.agents.includes(entry.agent)) &&
      [entry.title, entry.preview, entry.agent].some((part) =>
        part?.toLowerCase().includes(needle),
      ),
  );
  const entry = matches.find((item) => item.key === selected);
  return {
    locale,
    theme: { mode },
    view: {
      data: {
        entries: matches,
        total: matches.length,
        agents: ["codex", "claude"],
        localWorkspace: true,
        partial: false,
        details: entry && {
          entry,
          firstPrompt: entry.preview,
          messages: [],
          actions: [],
          subagents: [],
        },
      },
    },
  };
}

Object.assign(globalThis, {
  yomniPlugin: {
    ready: async () => {},
    snapshot,
    onChanged: () => () => {},
    onThemeChanged: () => () => {},
    toast: { show: async () => {} },
    async action(id: string, value?: string) {
      if (id === "query") query = JSON.parse(value ?? "{}");
      if (id === "details") selected = value;
      if (id === "close-details") selected = undefined;
      return snapshot();
    },
  },
});

void import("../../../plugins/model-cli/ui/index");
