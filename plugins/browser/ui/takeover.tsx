import React from "react";
import type { PluginToolRendererProps } from "@yomni/plugin-sdk/agent";
import { QuestionInteraction } from "@yomni/ui";

export default function Takeover({
  data,
  locale,
  act,
  busy,
  error,
}: PluginToolRendererProps) {
  const item = data as
    | { id: string; domain: string; reason: string; retry: boolean }
    | undefined;
  if (!item) return null;
  const t = (en: string, zh: string) => (locale === "zh" ? zh : en);
  const login = item.reason === "authentication";
  const manual = item.reason === "user_requested";
  const title = login
    ? t("Done signing in", "完成登录")
    : manual
      ? t("Finish the step", "完成操作")
      : t("Complete verification", "完成验证");
  const instruction = item.retry
    ? t(
        "The page still requires your attention. Check the browser and try again.",
        "页面仍需要你操作，请在浏览器中完成后重试。",
      )
    : login
      ? t("Sign in using the side panel", "请在右侧浏览器中登录")
      : manual
        ? t(
            "Please complete the step in the side panel",
            "请在右侧浏览器中完成操作",
          )
        : t(
            "Please complete verification in the side panel",
            "请在右侧浏览器中完成验证",
          );
  return (
    <QuestionInteraction
      key={item.id}
      status="waiting"
      locale={locale}
      busy={busy}
      error={error}
      questions={[
        {
          id: "manual",
          title: item.domain,
          browserAction: true,
          skippable: true,
          allowOther: false,
          options: [{ id: "complete", title, description: instruction }],
        },
      ]}
      onComplete={(values) =>
        act?.(values.manual?.skipped ? "skip" : "complete", item.id) ??
        Promise.resolve(false)
      }
    />
  );
}
