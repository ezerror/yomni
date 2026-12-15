import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentToolApproval } from "@yomni/ui/agent-activity";
import { AgentFileChange, AgentStepPreview, UiProvider } from "@yomni/ui";
import QuestionResult from "../../../plugins/interaction/ui/question-result";
import TodoPanel from "../../../plugins/todo/ui/todo-panel";
import {
  normalizeQuestion,
  type Answer,
} from "../../../plugins/interaction/shared/question";
import type { AskUserAnswer } from "@yomni/ui";
import "@yomni/ui/styles.css";

const question = normalizeQuestion({
  questions: [
    {
      id: "delivery",
      title: "这个 todo 应用最终以什么形态交付？",
      options: [
        {
          id: "local",
          title: "本地运行",
          description: "提供启动命令和使用说明",
        },
        { id: "web", title: "部署网站", description: "提供可访问的网址" },
      ],
      skippable: false,
      allowOther: false,
    },
    {
      id: "features",
      title: "需要支持哪些功能？",
      options: [
        { id: "create", title: "添加待办" },
        { id: "finish", title: "标记完成" },
        { id: "remove", title: "删除待办" },
      ],
      multiSelect: true,
      allowOther: true,
      skippable: false,
    },
    {
      id: "details",
      title: "还有其他交付要求吗？",
      freeText: true,
      skippable: true,
    },
  ],
});
const attachmentPreview = new URLSearchParams(window.location.search).has("attachments");
if (attachmentPreview) {
  for (const item of question.questions) if (item.allowOther || item.freeText) item.attachmentDraftId = item.id;
}
function Preview() {
  const [answer, setAnswer] = useState<Answer>();
  const [failed, setFailed] = useState(false);
  const [dark, setDark] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  return (
    <UiProvider locale="zh-CN" theme={dark ? "dark" : "light"}>
      <main
        style={{
          maxWidth: 720,
          margin: "0 auto",
          padding: "32px 24px",
          minHeight: "100vh",
          color: "var(--yomni-ink)",
          background: "var(--yomni-page)",
          fontFamily: "var(--yomni-font)",
        }}
      >
        <button onClick={() => setDark(!dark)}>切换主题</button>
        <p>为了确认交付范围，请回答下面几个问题。</p>
        <QuestionResult
          call={{ id: "questions", name: "ask_user_question", input: question }}
          pickAttachments={attachmentPreview ? async draftId => [{
            id: crypto.randomUUID(), name: `${draftId}.txt`, size: 12, mimeType: "text/plain",
          }] : undefined}
          state={cancelled ? "interrupted" : answer ? "done" : "running"}
          title="询问用户"
          locale="zh"
          open
          onOpenChange={() => {}}
          data={{ question, answer: cancelled ? { cancelled: true } : answer }}
          act={async (action, value) => {
            if (action !== "answer") return false;
            if (!failed) {
              setFailed(true);
              return false;
            }
            const answers = JSON.parse(value!).answers as Record<
              string,
              AskUserAnswer
            >;
            setAnswer({
              answered: true,
              cancelled: false,
              responses: question.questions.map((q) => ({
                questionId: q.id,
                question: q.title,
                selectedIds: answers[q.id]?.selectedIds ?? [],
                selectedOptions: (answers[q.id]?.selectedIds ?? []).map(
                  (id) => q.options?.find((o) => o.id === id)?.title ?? id,
                ),
                otherText: answers[q.id]?.otherText ?? "",
                attachments: answers[q.id]?.attachments,
                skipped: answers[q.id]?.skipped ?? false,
              })),
            } as Answer);
            return true;
          }}
        />
        <button onClick={() => setCancelled(true)}>模拟取消</button>
        <div style={{ marginTop: 32 }}>
          <TodoPanel
            call={{ id: "todos", name: "todo_manage", input: {} }}
            state="done"
            title="实现计划"
            locale="zh"
            open
            onOpenChange={() => {}}
            data={{
              todos: Array.from({ length: 8 }, (_, index) => ({
                id: String(index),
                content: `任务 ${index + 1}`,
                status:
                  index < 2
                    ? "completed"
                    : index === 2
                      ? "inProgress"
                      : "pending",
              })),
            }}
          />
        </div>
        <textarea
          aria-label="对话输入框"
          placeholder="输入消息…"
          style={{
            display: "block",
            width: "100%",
            boxSizing: "border-box",
            minHeight: 80,
            marginTop: 12,
          }}
        />
      </main>
    </UiProvider>
  );
}
function DecisionPreview() {
  const [done, setDone] = useState("");
  return <UiProvider locale="en" theme="dark">
    <main style={{ maxWidth:720,margin:"auto",padding:12,background:"var(--yomni-page)",color:"var(--yomni-ink)" }}>
      <AgentStepPreview steps={[
        {id:"review",label:"Review",detail:"Check both changes",next:["edit"],completed:true},
        {id:"edit",label:"Edit",detail:"Save the project files"}
      ]}/>
      {done ? <p role="status">{done}</p> :
        <AgentToolApproval title="Project permissions" tool="Edit two files?" warning=""
          onApprove={()=>setDone("Once")} onAlwaysApprove={()=>setDone("Remembered")} onDeny={()=>setDone("Denied")}>
          <AgentFileChange locale="en" value={{approval:true,files:[
            {path:"permissions.ts",before:"review()",after:"review(files)"},
            {path:"search.ts",before:"find(title)",after:"find(title, content)"}
          ]}}/>
        </AgentToolApproval>}
    </main>
  </UiProvider>
}
createRoot(document.getElementById("root")!).render(
  new URLSearchParams(window.location.search).has("approvals") ? <DecisionPreview /> : <Preview />
);
