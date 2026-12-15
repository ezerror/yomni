import { workflowEffort, workflowText } from "./i18n";

export function nativeOptionLabel(
  { id, label }: { id: string; label: string },
  locale: string,
) {
  return label === id ? workflowEffort(id, locale, label) : label;
}

export const workflowNativeValue = (id: string) =>
  JSON.stringify(["native", id]);
export const workflowNativeLabel = (
  id: string | undefined,
  options: readonly { id: string; label: string }[],
  locale: string,
) => {
  if (id === undefined) return "—";
  const option = options.find((item) => item.id === id);
  return option
    ? nativeOptionLabel(option, locale)
    : workflowText(locale)("Option unavailable", "选项不可用");
};
