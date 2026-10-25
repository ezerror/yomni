import type { PluginUiView } from "@anypal/contracts";

/** Calls are streamed before execution starts and before their results are persisted.
 * These are normal UI states, not errors to forward to success-only plugin renderers. */
export function toolUiState(
  result: string | undefined,
  locale: string,
): PluginUiView | undefined {
  const zh = locale.startsWith("zh");
  if (result === undefined)
    return {
      title: zh ? "等待工具结果" : "Waiting for tool result",
      live: true,
      children: [
        {
          type: "progress",
          label: zh ? "正在准备工具…" : "Preparing tool…",
          description: zh
            ? "工具开始执行后将显示实时状态"
            : "Live status will appear when execution starts",
        },
      ],
    };
  try {
    const value: unknown = JSON.parse(result);
    if (value && typeof value === "object" && "error" in value) {
      return {
        title: zh ? "工具执行失败" : "Tool failed",
        children: [{ type: "text", text: String(value.error).slice(0, 4000) }],
      };
    }
  } catch {
    /* Non-JSON results belong to the plugin's own renderer. */
  }
  return undefined;
}
