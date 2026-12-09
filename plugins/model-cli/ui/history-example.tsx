import { useMemo } from "react";
import type { AgentSessionHistoryDetails } from "@yomni/contracts/model-cli";
import { useUi } from "@yomni/ui";
import { SessionHistory } from "./session-history";

export default function HistoryExample() {
  const { locale } = useUi();
  const records = useMemo(() => {
    const zh = locale === "zh-CN";
    const examples = [
      {
        key: "sign-in",
        agent: "codex",
        title: zh ? "修复登录回调" : "Fix sign-in callback",
        prompt: zh
          ? "检查登录后的跳转逻辑。"
          : "Check where sign-in redirects.",
        reply: zh
          ? "已定位回调地址的校验逻辑。接下来验证登录后能否返回之前的页面。"
          : "The callback validation is in place. Next, verify that sign-in returns to the previous page.",
        model: "GPT-5.4",
        minutes: 12,
      },
      {
        key: "api-tests",
        agent: "claude",
        title: zh ? "整理接口测试" : "Organize API tests",
        prompt: zh ? "按接口整理测试用例。" : "Group the tests by endpoint.",
        reply: zh
          ? "已按接口分组，接下来补齐异常场景。"
          : "The tests are grouped. Next, cover the error cases.",
        model: undefined,
        minutes: 44,
      },
    ];
    return examples.map(
      ({
        key,
        agent,
        title,
        prompt,
        reply,
        model,
        minutes,
      }): AgentSessionHistoryDetails => ({
        entry: {
          key,
          agent,
          title,
          project: "Yomni",
          preview: reply,
          messageCount: 2,
          updatedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
          ...(model ? { model } : {}),
        },
        firstPrompt: prompt,
        messages: [
          { role: "user", text: prompt },
          { role: "assistant", text: reply },
        ],
        subagents: [],
        actions: [],
      }),
    );
  }, [locale]);
  return <SessionHistory example={{ locale, records }} />;
}
