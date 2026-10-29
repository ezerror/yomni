export const workflowText =
  (locale = "en") =>
  (english: string, chinese: string) =>
    locale.startsWith("zh") ? chinese : english;

export function workflowEffort(effort: string, locale: string): string {
  const t = workflowText(locale);
  return (
    (
      {
        none: t("None", "无"),
        minimal: t("Minimal", "最低"),
        low: t("Low", "低"),
        medium: t("Medium", "中"),
        high: t("High", "高"),
        xhigh: t("Extra high", "极高"),
        max: t("Maximum", "最高"),
        default: t("Model default", "模型默认"),
      } as Record<string, string>
    )[effort] ?? t("Unavailable", "不可用")
  );
}

export function workflowError(cause: unknown, locale: string): string {
  const t = workflowText(locale);
  const detail = String(cause);
  if (/shared.*same agent|共享.*智能体/i.test(detail))
    return t(
      "Shared conversations need the same agent for every task. Choose one shared agent, or switch to predecessor results or independent conversations.",
      "共享会话中的所有任务需使用同一智能体，请选择共享智能体，或改为交接前置结果、独立会话。",
    );
  if (/executor|智能体|role|provider.*unavailable/i.test(detail))
    return t(
      "The selected agent is unavailable. Enable its plugin or choose another agent.",
      "所选智能体不可用，请启用来源插件或选择其他智能体。",
    );
  if (/model|profile|模型|配置/i.test(detail))
    return t(
      "Choose an available model configuration and try again.",
      "请选择可用的模型配置后重试。",
    );
  if (/busy|running|运行中|正在执行/i.test(detail))
    return t(
      "This workflow is already running. Open its current run or wait for it to finish.",
      "此工作流正在运行，请查看当前运行或等待完成。",
    );
  if (/trigger|触发/i.test(detail))
    return t(
      "Connect every task to the single manual trigger and try again.",
      "请将所有任务连接到唯一的手动触发器后重试。",
    );
  if (
    /graph|node|edge|cycle|condition|script|节点|连线|依赖|判断|脚本/i.test(
      detail,
    )
  )
    return t(
      "Check task prompts, script parameters, conditions and connections before saving.",
      "请检查任务提示词、脚本参数、条件和连线后保存。",
    );
  return t(
    "The action could not finish. Refresh the workflow and try again.",
    "操作未完成，请刷新工作流后重试。",
  );
}

export function workflowStatus(status: string, locale: string): string {
  const t = workflowText(locale);
  return (
    (
      {
        draft: t("Draft", "草稿"),
        pending: t("Pending", "待执行"),
        scheduled: t("Waiting", "等待中"),
        running: t("Running", "运行中"),
        completed: t("Completed", "已完成"),
        failed: t("Failed", "失败"),
        cancelled: t("Cancelled", "已取消"),
        skipped: t("Skipped", "已跳过"),
      } as Record<string, string>
    )[status] ?? t("Unavailable", "不可用")
  );
}
