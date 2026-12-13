import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  UiProvider,
  AskUserQuestions,
  TodoList,
  type AskUserAnswer,
} from "@yomni/ui";
import "@yomni/ui/styles.css";

function Preview() {
  const [answers, setAnswers] = useState<Record<string, AskUserAnswer>>();
  const [dark, setDark] = useState(true);
  const [complete, setComplete] = useState(false);
  const [fail, setFail] = useState(true);
  const [error, setError] = useState("");
  return (
    <UiProvider
      theme={dark ? "dark" : "light"}
      locale={
        new URLSearchParams(location.search).get("locale") === "en"
          ? "en"
          : "zh-CN"
      }
    >
      <main
        style={{
          minHeight: "100dvh",
          background: dark ? "#151515" : "#fcfcfc",
          padding: 24,
        }}
      >
        <div
          style={{ maxWidth: 720, margin: "0 auto", display: "grid", gap: 24 }}
        >
          <button onClick={() => setDark(!dark)}>切换主题</button>
          <AskUserQuestions
            questions={[
              {
                id: "direction",
                title: "How do you plan to use Fluid Functionalism?",
                allowOther: false,
                options: [
                  {
                    id: "designer",
                    title: "Designer",
                    description: "Prototyping flows and pages",
                  },
                  {
                    id: "engineer",
                    title: "Engineer",
                    description: "Shipping production UI",
                  },
                  {
                    id: "pm",
                    title: "PM",
                    description: "Aligning the team on patterns",
                  },
                  {
                    id: "founder",
                    title: "Founder",
                    description: "Bootstrapping a product",
                  },
                ],
              },
              {
                id: "features",
                title: "需要支持哪些交互？",
                multiSelect: true,
                chipPosition: "left",
                allowOther: true,
                skippable: false,
                options: [
                  { id: "single", title: "单选" },
                  { id: "multiple", title: "多选" },
                  { id: "text", title: "文字补充" },
                ],
              },
              {
                id: "details",
                title: "还有其他要求吗？",
                freeText: true,
                freeTextMultiline: true,
                skippable: true,
              },
            ]}
            inert={!!answers}
            onComplete={(values) => {
              if (fail) {
                setFail(false);
                setError("提交失败，请重试。草稿已保留。");
                return;
              }
              setError("");
              setAnswers(values);
            }}
          />
          {error && <p role="alert">{error}</p>}
          {answers && (
            <output data-testid="answers">{JSON.stringify(answers)}</output>
          )}
          <TodoList
            title="Implementation plan"
            items={[
              {
                id: "inspect",
                title: "Inspect the current data flow",
                status: "completed",
              },
              {
                id: "schema",
                title: "Update the response schema",
                status: "completed",
              },
              {
                id: "cover",
                title: "Add coverage for edge cases",
                status: complete ? "completed" : "in-progress",
                progress: 100,
                detail: "100%",
              },
              {
                id: "verify",
                title: "Run checks and prepare the result",
                status: complete ? "completed" : "pending",
              },
            ]}
          />
          <button onClick={() => setComplete(!complete)}>
            {complete ? "加入新任务" : "完成全部任务"}
          </button>
          <textarea
            aria-label="对话输入框"
            placeholder="输入消息…"
            style={{
              padding: 16,
              minHeight: 70,
              border: "1px solid var(--yomni-line)",
              borderRadius: 16,
              background: "var(--yomni-card)",
              color: "var(--yomni-ink)",
              font: "inherit",
            }}
          />
        </div>
      </main>
    </UiProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);
