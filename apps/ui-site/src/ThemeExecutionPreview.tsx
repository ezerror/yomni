import { useState } from "react";
import { AgentActivity, AgentReasoning, AgentQuestion, AgentDocumentResult, ToolExecution, Button, type Locale, type AgentQuestionProps } from "@anypal/ui";
import { SettingsPanel } from "@anypal/ui/settings";

/** Preview data only: rendering and interaction come from the production components. */
export default function ThemeExecutionPreview({ locale }: { locale: Locale }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [answer, setAnswer] = useState<AgentQuestionProps["answer"]>();
  const [run, setRun] = useState(0);
  const options = [t("科技", "Technology"), t("全部领域", "All topics")];
  return <SettingsPanel title={t("执行效果预览", "Execution preview")} description={t("切换执行风格查看同一过程；回答需要手动提交，切换不会清空输入。", "Change the execution style for the same activity. Answers require submission; style changes preserve your input.")}>
    <AgentActivity key={run} label={answer ? t("预览过程已完成", "Preview completed") : t("等待你的回答", "Waiting for your answer")} status={answer ? "complete" : "waiting"} defaultOpen>
      <AgentReasoning title={t("思考完毕", "Reasoning complete")} content={t("先确认关注领域，再整理新闻来源。", "Confirm the topic before collecting news sources.")} duration="0.2s" tokens="45" />
      <ToolExecution name="ask_user_question" kind="question" title={t("用户问答", "Question")} state={answer ? "done" : "running"} awaitingInput={!answer} locale={locale === "en" ? "en" : "zh"}>
        <AgentQuestion locale={locale === "en" ? "en" : "zh"} question={t("你想关注哪些新闻？", "Which news topics interest you?")} options={options} answer={answer} onSubmit={async value => { setAnswer({ selectedOptions: value.selected.map(index => options[index]), customAnswer: value.text }); return true; }} onCancel={async () => { setAnswer({ cancelled: true }); return true; }} />
      </ToolExecution>
      <ToolExecution name="web_fetch" kind="web" title={t("读取网页", "Read webpage")} target="example.com" state="done" metric="0.8s" locale={locale === "en" ? "en" : "zh"} defaultOpen>
        <AgentDocumentResult label={t("示例新闻摘要", "Example news summary")} meta={t("演示数据", "Preview data")} value={t("这里展示网页读取结果的正文。字体、颜色、外框和展开方式由共享组件与当前主题控制。", "This is a webpage result preview. Shared components and the current theme control its typography, colors, borders and disclosure.")} />
      </ToolExecution>
    </AgentActivity>
    <Button variant="quiet" onClick={() => { setAnswer(undefined); setRun(value => value + 1); }}>{t("重置预览", "Reset preview")}</Button>
  </SettingsPanel>;
}
