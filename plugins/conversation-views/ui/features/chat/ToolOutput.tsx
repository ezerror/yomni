import { AgentToolOutput } from "@yomni/ui/agent-tool-results";
import { AgentResultProvider } from "@yomni/ui/agent-result-link";
import { QuestionInteraction, type AskUserAnswer } from "@yomni/ui";
import type { ToolPresentation } from "@yomni/contracts";
import { ToolResultLink } from "@yomni/ui-runtime";
/** The app and catalog share result layouts; the host supplies navigation. */
export function ToolOutput({
  value,
  kind,
  zh,
  name,
  input,
  followOutput = false,
}: {
  value: unknown;
  kind?: ToolPresentation["kind"] | undefined;
  zh: boolean;
  name: string;
  input?: unknown;
  followOutput?: boolean;
}) {
  // An archived conversation can outlive its renderer. Only consume complete
  // question receipts here, leaving other plugin output to the normal fallback.
  if (value && typeof value === "object" && "responses" in value &&
      Array.isArray(value.responses) && "answered" in value && "cancelled" in value) {
    if (value.cancelled === true && kind === "question")
      return <span>{zh ? "已取消" : "Cancelled"}</span>;
    const rows: unknown[] = value.responses;
    if (rows.length && rows.every(isAnswerRow)) {
      const questions = rows.map(({ question, selectedOptions }) => ({
        title: question,
        options: selectedOptions.map(title => ({ title })),
      }));
      const answers = Object.fromEntries(rows.map((row, i) => {
        const questionId = "q-" + i;
        return [questionId, {
          questionId,
          selectedIds: row.selectedOptions.map((_, j) => "o-" + j),
          otherText: row.otherText,
          skipped: row.skipped,
          ...(row.attachments?.length ? { attachments: row.attachments } : {}),
        }];
      }));
      return <QuestionInteraction variant="transcript" questions={questions}
        answers={answers} status="answered" locale={zh ? "zh" : "en"} />;
    }
  }
  return (
    <AgentResultProvider link={ToolResultLink}>
      <AgentToolOutput
        name={name}
        input={input}
        value={value}
        kind={kind}
        locale={zh ? "zh" : "en"}
        followOutput={followOutput}
      />
    </AgentResultProvider>
  );
}

function isAnswerRow(value: unknown): value is {
  question: string;
  selectedOptions: string[];
  otherText: string;
  skipped: boolean;
  attachments?: AskUserAnswer["attachments"];
} {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.question === "string" && typeof row.otherText === "string" &&
    typeof row.skipped === "boolean" && Array.isArray(row.selectedOptions) &&
    row.selectedOptions.every(option => typeof option === "string") &&
    (row.attachments === undefined || (Array.isArray(row.attachments) &&
      row.attachments.every(file => typeof file?.id === "string" && typeof file.name === "string")));
}
