import data from "./.generated/fixtures.json";
import type { ToolDefinition } from "@anypal/contracts";
import { useEffect, useState } from "react";
import type { ChatMessage, RunMetrics } from "@anypal/contracts";
import { ConversationMessages } from "../../../../plugins/workbench/src/frontend/features/chat/ConversationMessages";
const message = (
  id: string,
  role: ChatMessage["role"],
  content: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({ id, role, content, createdAt: "", ...extra });
const metrics: RunMetrics = {
  model: "preview",
  durationMs: 5200,
  thinkingDurationMs: 1400,
  thinkingTokens: 128,
  thinkingTokensEstimated: true,
  usageSource: "estimate",
  usage: { inputTokens: 860, outputTokens: 245 },
};
const call = {
  id: "preview-call",
  name: "browser_wait",
  title: "等待网页",
  input: { selector: "#results" },
};
export function ProcessPreview() {
  const [phase, setPhase] = useState(3);
  const [replay, setReplay] = useState(0);
  const [scenario, setScenario] = useState("normal");
  useEffect(() => {
    if (phase >= 3) return;
    const timer = setTimeout(() => setPhase((p) => p + 1), 1800);
    return () => clearTimeout(timer);
  }, [phase]);
  const user = message("user", "user", "检查页面并总结结果");
  const step = message(
    "step",
    "assistant",
    "我会先检查页面，等待结果区域出现，再核对实际内容。",
    {
      thinking: "先读取页面并等待结果区域出现。",
      toolCalls: [call],
    },
  );
  const tool = message("tool", "tool", '{"matched":true}', {
    toolCallId: call.id,
  });
  const final = message(
    "final",
    "assistant",
    "页面检查完成，结果区域已加载。",
    { metrics },
  );
  const messages =
    phase >= 2 ? [user, step, tool, ...(phase === 3 ? [final] : [])] : [user];
  const live =
    phase === 0
      ? message("stream", "assistant", "", {
          thinking: "先确认目标页面，再等待结果区域。",
          metrics,
        })
      : phase === 1
        ? { ...step, id: "stream", metrics }
        : phase === 2
          ? message("stream", "assistant", "正在整理检查结果…", { metrics })
          : undefined;
  return (
    <div className="gallery-message">
      <button
        className="gallery-play"
        onClick={() => {
          setReplay((value) => value + 1);
          setPhase(0);
        }}
      >
        重放完整执行过程
      </button>
      <label style={{ marginLeft: 16 }}>
        场景{" "}
        <select
          aria-label="过程场景"
          value={scenario}
          onChange={(event) => setScenario(event.target.value)}
        >
          <option value="normal">正常完成</option>
          <option value="compacting">压缩上下文</option>
          <option value="failed">工具失败</option>
          <option value="cancelled">用户停止</option>
          <option value="commentary">明确的中间正文</option>
        </select>
      </label>
      <p className="gallery-status">
        思考 → 工具等待 → 正文输出 → 自动收起。完成后仍可展开，耗时和用量保留。
      </p>
      <ConversationMessages
        key={replay}
        definitions={data.definitions as ToolDefinition[]}
        messages={
          scenario === "failed"
            ? [
                user,
                step,
                {
                  ...tool,
                  content: JSON.stringify({ error: "页面连接超时", ok: false }),
                },
                message(
                  "failed",
                  "assistant",
                  "页面未能加载，请检查网络后重试。",
                  { outcome: "failed", metrics },
                ),
              ]
            : scenario === "cancelled"
              ? [
                  user,
                  step,
                  {
                    ...tool,
                    content: JSON.stringify({ error: "User cancelled" }),
                  },
                  message("cancelled", "assistant", "已停止。", {
                    outcome: "cancelled",
                    metrics,
                  }),
                ]
              : scenario === "commentary"
                ? [
                    user,
                    message(
                      "commentary",
                      "assistant",
                      "这一段是中间正文说明，不是思考，也不是最终答复。",
                      { phase: "commentary" },
                    ),
                    step,
                    tool,
                    final,
                  ]
                : scenario === "compacting"
                  ? [user, step, tool]
                  : messages
        }
        live={scenario === "normal" ? live : undefined}
        running={
          scenario === "compacting" || (scenario === "normal" && phase < 3)
        }
        compaction={scenario === "compacting" ? "running" : undefined}
      />
    </div>
  );
}
