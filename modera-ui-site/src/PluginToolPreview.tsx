import { useState } from "react";
import type { ComponentType } from "react";
import type { PluginToolRendererProps } from "../../modera-app/core/packages/contracts/src/plugin-ui";
import QuestionResult from "../../../plugins/plugin-interaction/ui/question-result";
import TerminalResult from "../../../plugins/pal-terminal/ui/terminal-result";
import WebResult from "../../../plugins/plugin-websearch/ui/web-result";
import WriteResult from "../../../plugins/plugin-filesystem/ui/write-result";
import TodoResult from "../../../plugins/plugin-todo/ui/todo-result";
import questionSource from "../../../plugins/plugin-interaction/ui/question-result.tsx?raw";
import terminalSource from "../../../plugins/pal-terminal/ui/terminal-result.tsx?raw";
import webSource from "../../../plugins/plugin-websearch/ui/web-result.tsx?raw";
import writeSource from "../../../plugins/plugin-filesystem/ui/write-result.tsx?raw";
import todoSource from "../../../plugins/plugin-todo/ui/todo-result.tsx?raw";
import type { Fixture } from "./ToolGalleryData";
import type { ToolExecutionState } from "@modera/ui";

export const pluginRenderers: Record<
  string,
  ComponentType<PluginToolRendererProps>
> = {
  ask_user_question: QuestionResult,
  terminal_execute: TerminalResult,
  terminal_session: TerminalResult,
  web_search: WebResult,
  web_fetch: WebResult,
  filesystem_create: WriteResult,
  filesystem_replace_edit: WriteResult,
  filesystem_copy: WriteResult,
  filesystem_batch_edit: WriteResult,
  todo_manage: TodoResult,
};
export const pluginRendererSource: Record<string, string> = {
  ask_user_question: questionSource,
  terminal_execute: terminalSource,
  terminal_session: terminalSource,
  web_search: webSource,
  web_fetch: webSource,
  filesystem_create: writeSource,
  filesystem_replace_edit: writeSource,
  filesystem_copy: writeSource,
  filesystem_batch_edit: writeSource,
  todo_manage: todoSource,
};

/** Only the host adapter is simulated; the rendered component is the actual plugin module. */
export function PluginToolPreview({
  fixture,
  state,
  title,
  locale,
  onStateChange,
}: {
  fixture: Fixture;
  state: Exclude<ToolExecutionState, "pending">;
  title: string;
  locale: "zh" | "en";
  onStateChange: (state: ToolExecutionState) => void;
}) {
  const [open, setOpen] = useState(true);
  const [response, setResponse] = useState<Record<string, unknown>>();
  const [terminalInput, setTerminalInput] = useState("");
  const [error, setError] = useState("");
  const [panel, setPanel] = useState(false);
  const input = fixture.input as Record<string, unknown>;
  const output = response ?? (fixture.output as Record<string, unknown>);
  const Renderer = pluginRenderers[fixture.tool];
  let data: unknown = output;
  if (fixture.tool === "ask_user_question")
    data = {
      question: input,
      ...(state !== "running"
        ? {
            answer:
              response ??
              (state === "interrupted" ? { cancelled: true } : output),
          }
        : {}),
    };
  if (fixture.tool === "terminal_execute")
    data =
      state === "running"
        ? {
            ...input,
            cwd: "D:/projects/modera",
            status: "running",
            inputReady: true,
            canStop: true,
            output: `Preparing build…\nContinue? [y/n]${terminalInput}`,
          }
        : output;
  if (fixture.tool === "web_search")
    data =
      state === "running"
        ? { pending: true, message: "正在搜索网页…" }
        : { ...output, kind: "search", limit: 5 };
  if (fixture.tool === "web_fetch")
    data =
      state === "running"
        ? { pending: true, message: "正在读取网页…" }
        : {
            ...output,
            kind: "document",
            characterLabel: `${String(output.text ?? "").length} 字符`,
          };
  if (fixture.tool === "todo_manage")
    data = { ...output, panelId: "modera.todo.panel" };
  if (state === "failed") {
    data =
      fixture.tool === "ask_user_question"
        ? { question: input, answer: { error: "模拟执行失败" } }
        : { ...output, ...input, status: "failed", error: "模拟执行失败" };
  }
  if (state === "interrupted" && fixture.tool === "terminal_execute")
    data = { ...output, ...input, status: "cancelled", output: terminalInput };
  async function act(action: string, value?: string) {
    setError("");
    if (action === "answer") {
      const submitted = JSON.parse(value ?? "{}") as {
        answers: Record<
          string,
          {
            questionId: string;
            selectedIds: string[];
            otherText?: string;
            skipped?: boolean;
          }
        >;
      };
      const questions = input.questions as {
        id: string;
        title: string;
        options?: { id: string; title: string }[];
      }[];
      setResponse({
        answered: Object.values(submitted.answers).some((a) => !a.skipped),
        cancelled: false,
        responses: questions.map((q) => {
          const a = submitted.answers[q.id]!;
          return {
            ...a,
            question: q.title,
            selectedOptions: (q.options ?? [])
              .filter((o) => a.selectedIds.includes(o.id))
              .map((o) => o.title),
          };
        }),
      });
      onStateChange("done");
    } else if (action === "cancel" || action === "stop") {
      setResponse({
        question: input.question,
        cancelled: true,
        status: "cancelled",
        stoppedBy: "user",
        reason: "user",
        output: terminalInput,
      });
      onStateChange("interrupted");
    } else if (action === "input") {
      const next = `${terminalInput}\n> ${value ?? ""}`;
      setTerminalInput(next);
      if (/^(y|yes)$/i.test(value?.trim() ?? "")) {
        setResponse({
          ...output,
          output: `${next}\n${output.output ?? "Build completed successfully."}`,
        });
        onStateChange("done");
      } else if (/^(n|no)$/i.test(value?.trim() ?? "")) {
        setResponse({
          ...output,
          status: "cancelled",
          output: `${next}\nCancelled.`,
        });
        onStateChange("interrupted");
      } else setError("请输入 y 继续，或 n 取消。");
    }
    return true;
  }
  return (
    <>
      <Renderer
        call={{ id: fixture.id, name: fixture.tool, input }}
        state={state}
        title={title}
        locale={locale}
        open={open}
        onOpenChange={setOpen}
        data={data}
        error={error}
        act={act}
        openSlot={() => setPanel(!panel)}
        {...(state === "running"
          ? {}
          : {
              result: JSON.stringify(
                state === "failed"
                  ? { ...output, error: "模拟执行失败" }
                  : output,
              ),
            })}
      />
      {panel && (
        <TodoResult
          call={{ id: fixture.id, name: fixture.tool, input }}
          result={JSON.stringify(output)}
          state="done"
          title="完整待办列表"
          locale={locale}
          open
          onOpenChange={() => setPanel(false)}
        />
      )}
    </>
  );
}
