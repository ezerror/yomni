import { useState } from "react";
import { MessageSquare, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  AgentActivity,
  AgentReasoning,
  AgentQuestion,
  AgentDocumentResult,
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarHeader,
  AnimatedSidebarItem,
  Button,
  ChatApp,
  ChatTopbar,
  ChatStage,
  ChatMessageList,
  ChatMessage,
  ChatComposerDock,
  PromptInput,
  ToolExecution,
  type AgentQuestionProps,
} from "@modera/ui";
import { SettingsPanel } from "@modera/ui/settings";

/** Local preview state only; all layout and execution rendering use shared components. */
export function ThemePreview() {
  const { i18n } = useTranslation();
  const locale = i18n.language.startsWith("zh") ? "zh" : "en";
  const t = (zh: string, en: string) => (locale === "zh" ? zh : en);
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState("");
  const [answer, setAnswer] = useState<AgentQuestionProps["answer"]>();
  const [run, setRun] = useState(0);
  const options = [t("科技", "Technology"), t("全部领域", "All topics")];
  const reset = () => {
    setDraft("");
    setMessage("");
    setAnswer(undefined);
    setRun((value) => value + 1);
  };
  return (
    <SettingsPanel
      title={t("聊天与执行效果预览", "Chat and execution preview")}
      description={t(
        "仅使用演示数据，不发送网络请求。切换主题保留输入，回答需手动提交。",
        "Demo data only; no network requests. Theme changes preserve your input. Submit answers manually.",
      )}
    >
      <ChatApp
        sidebar={
          <AnimatedSidebar>
            <AnimatedSidebarContent>
              <AnimatedSidebarHeader>Modera</AnimatedSidebarHeader>
              <AnimatedSidebarItem icon={<Plus size={16} />} onClick={reset}>
                {t("重置预览", "Reset preview")}
              </AnimatedSidebarItem>
              <AnimatedSidebarItem icon={<MessageSquare size={16} />} active>
                {t("今日新闻", "Today's news")}
              </AnimatedSidebarItem>
            </AnimatedSidebarContent>
          </AnimatedSidebar>
        }
      >
        <ChatTopbar title={t("主题预览", "Theme preview")} />
        <ChatStage>
          <ChatMessageList>
            <ChatMessage role="user">
              {message || t("查找今日新闻", "Find today's news")}
            </ChatMessage>
            <AgentActivity
              key={run}
              label={
                answer
                  ? t("演示完成", "Demo completed")
                  : t("等待你的回答", "Waiting for your answer")
              }
              status={answer ? "complete" : "waiting"}
              defaultOpen
            >
              <AgentReasoning
                title={t("思考完毕", "Reasoning complete")}
                content={t(
                  "先确认关注领域，再整理来源。",
                  "Confirm the topic before collecting sources.",
                )}
                duration="0.2s"
                tokens="45"
              />
              <ToolExecution
                name="ask_user_question"
                kind="question"
                title={t("用户问答", "Question")}
                state={answer ? "done" : "running"}
                awaitingInput={!answer}
                locale={locale}
              >
                <AgentQuestion
                  locale={locale}
                  question={t("关注哪些新闻？", "Which news topics?")}
                  options={options}
                  {...(answer ? { answer } : {})}
                  onSubmit={async (value) => {
                    setAnswer({
                      selectedOptions: value.selected.flatMap((index) =>
                        options[index] ? [options[index]!] : [],
                      ),
                      customAnswer: value.text,
                    });
                    return true;
                  }}
                  onCancel={async () => {
                    setAnswer({ cancelled: true });
                    return true;
                  }}
                />
              </ToolExecution>
              {answer && !answer.cancelled && (
                <ToolExecution
                  name="web_fetch"
                  kind="web"
                  title={t("读取网页", "Read webpage")}
                  state="done"
                  metric="0.8s"
                  locale={locale}
                  defaultOpen
                >
                  <AgentDocumentResult
                    label={t("示例结果", "Example result")}
                    value={t(
                      "这里展示新闻正文，方便预览内容字体、行高、颜色及工具结果的展示风格。",
                      "Example news content for previewing typography, line height, colors and the tool result style.",
                    )}
                  />
                </ToolExecution>
              )}
            </AgentActivity>
          </ChatMessageList>
        </ChatStage>
        <ChatComposerDock>
          <PromptInput
            value={draft}
            onValueChange={setDraft}
            onSubmit={() => {
              setMessage(draft.trim());
              setDraft("");
              setAnswer(undefined);
              setRun((value) => value + 1);
            }}
            placeholder={t("输入一条预览消息…", "Enter a preview message…")}
            submitLabel={t("预览发送", "Send preview")}
            attachments={<></>}
          />
        </ChatComposerDock>
      </ChatApp>
      <Button variant="quiet" onClick={reset}>
        {t("重置演示数据", "Reset demo data")}
      </Button>
    </SettingsPanel>
  );
}
