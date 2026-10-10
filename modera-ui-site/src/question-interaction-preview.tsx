import { useState } from "react";
import { createRoot } from "react-dom/client";
import { UiProvider } from "@modera/ui";
import QuestionResult from "../../../plugins/plugin-interaction/ui/question-result";
import TodoPanel from "../../../plugins/plugin-todo/ui/todo-panel";
import type {
  Question,
  Answer,
} from "../../../plugins/plugin-interaction/src/questions";
import { normalizeQuestion } from "../../../plugins/plugin-interaction/src/questions";
import type { AskUserAnswer } from "@modera/ui";
import "@modera/ui/styles.css";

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
function Preview() {
  const [answer, setAnswer] = useState<Answer>();
  const [failed, setFailed] = useState(false);
  const [dark, setDark] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  return (
    <UiProvider theme={dark ? "dark" : "light"}>
      <main
        style={{
          maxWidth: 720,
          margin: "0 auto",
          padding: "32px 24px",
          minHeight: "100vh",
          color: "var(--mu-ink)",
          background: "var(--mu-page)",
          fontFamily: "var(--mu-font)",
        }}
      >
        <button onClick={() => setDark(!dark)}>切换主题</button>
        <p>为了确认交付范围，请回答下面几个问题。</p>
        <QuestionResult
          call={{ id: "questions", name: "ask_user_question", input: question }}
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
createRoot(document.getElementById("root")!).render(<Preview />);
