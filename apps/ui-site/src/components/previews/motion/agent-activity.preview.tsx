import { useEffect, useState } from "react";
import { AgentActivity, AgentQuestion, AgentWebResults, AgentDocumentResult, Button, useUi, type AgentQuestionProps, type AgentActivityItem } from "@anypal/ui";
export default function AgentActivityPreview() {
  const { locale } = useUi();
  const en = locale === "en";
  const [frame, setFrame] = useState(0);
  const [run, setRun] = useState(0);
  const [answer, setAnswer] = useState<AgentQuestionProps["answer"]>();
  useEffect(() => {
    if (frame === 2 || frame === 4) return;
    const timer = setTimeout(() => setFrame(value => value + 1), 1000);
    return () => clearTimeout(timer);
  }, [frame, run]);
  const items: AgentActivityItem[] = [{ id: "plan", kind: "step", title: en ? "Plan the search" : "确认检索范围", status: frame === 0 ? "running" : "complete" }];
  if (frame > 0) items.push({ id: "search", kind: "search", title: en ? "Search today's news" : "搜索今日新闻", status: frame === 1 ? "running" : "complete", content: frame > 1 ? <AgentWebResults items={[{ title: en ? "Today's headlines (demo)" : "今日要闻（模拟）", url: "https://example.com/news", snippet: en ? "A preview source." : "用于演示的来源内容。" }]} /> : undefined });
  if (frame > 1) items.push({ id: "question", kind: "approval", title: en ? "Choose a focus" : "选择关注方向", status: frame === 2 ? "waiting" : "complete", interactive: frame === 2, content: <AgentQuestion key={run} question={en ? "Which topics interest you?" : "你希望关注哪些内容？"} options={en ? ["Technology", "Economy"] : ["科技", "经济"]} multiple locale={en ? "en" : "zh"} answer={answer} onSubmit={async value => { setAnswer({ selectedOptions: value.selected.map(index => (en ? ["Technology", "Economy"] : ["科技", "经济"])[index]), customAnswer: value.text }); setFrame(3); return true; }} onCancel={async () => { setAnswer({ cancelled: true }); setFrame(4); return true; }} /> });
  if (frame > 2 && answer && !answer.cancelled) items.push({ id: "read", kind: "tool", title: en ? "Read the source" : "读取来源网页", detail: "example.com/news", status: frame === 3 ? "running" : "complete", content: frame === 4 ? <AgentDocumentResult label={en ? "Preview" : "内容预览"} value={en ? "Source text for the selected topics." : "已根据你选择的方向整理来源内容。"} /> : undefined });
  return <><AgentActivity key={run} items={items} label={answer?.cancelled ? en ? "Cancelled" : "已取消" : frame === 4 ? en ? "Completed" : "已完成" : frame === 2 ? en ? "Waiting for your answer" : "等待你的回答" : en ? "Working…" : "正在处理…"} status={answer?.cancelled ? "denied" : frame === 4 ? "complete" : frame === 2 ? "waiting" : "running"} collapseOnComplete maxHeight={240} /><Button variant="quiet" onClick={() => { setAnswer(undefined); setFrame(0); setRun(value => value + 1); }}>{en ? "Replay" : "重放过程"}</Button></>;
}
