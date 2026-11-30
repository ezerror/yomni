import { MODEL_NO_VISIBLE_RESPONSE } from "@yomni/contracts";

export class NoVisibleModelResponseError extends Error {
  constructor() {
    super(MODEL_NO_VISIBLE_RESPONSE);
  }
}

/** Expected lifetime limits need recovery guidance, not internal error codes. */
export function runFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const limit = /^RUN_(TOKEN|STEP|TIME)_BUDGET_EXCEEDED(?: \(\d+\))?$/.exec(
    message,
  );
  if (!limit) return message;
  const reason = {
    TOKEN: "本次运行的累计 Token 用量已达到上限（包含各轮输入和输出）",
    STEP: "本次运行的执行步数已达到上限",
    TIME: "本次运行的执行时间已达到上限",
  }[limit[1]!];
  return `${reason}。已完成的内容仍保留，可以发送消息继续；如需调整上限，请在智能体设置中修改后新建会话。`;
}
