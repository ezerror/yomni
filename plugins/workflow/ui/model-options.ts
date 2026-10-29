import { workflowText } from "./i18n";

export const FOLLOW_CLI_VALUE = "follow-cli";
export const workflowNativeValue = (id: string | undefined) =>
  id === undefined ? FOLLOW_CLI_VALUE : JSON.stringify(["native", id]);
export const workflowNativeLabel = (
  id: string | undefined,
  options: readonly { id: string; label: string }[],
  locale: string,
) =>
  id === undefined
    ? workflowText(locale)("Follow CLI default", "跟随 CLI 默认")
    : (options.find((option) => option.id === id)?.label ??
      workflowText(locale)("Option unavailable", "选项不可用"));
