import { useEffect, useRef, useState } from "react";
import { Archive, Folder, FolderPlus, ListFilter, MessageSquarePlus, Search, Settings2, Sparkles } from "lucide-react";
import moderaIcon from "./assets/modera.png";
import lucaIcon from "./assets/luca.png";
import { AgentActivity, AgentApproval, AgentContextUsage, AgentReasoning, AgentToolExecution, AnimatedSidebar, AnimatedSidebarContent, AnimatedSidebarFooter, AnimatedSidebarGroup, AnimatedSidebarHeader, AnimatedSidebarItem, ChatApp, ChatComposerDock, ChatEmptyState, ChatMessage, ChatMessageList, ChatSidebarSection, ChatSidebarSectionHeader, ChatSidePanelButton, ChatStage, ChatToolbarButton, ChatTopbar, ConversationList, ModelSelector, PromptInput, type Locale } from "@modera/ui";

type Stage = "thinking" | "tool" | "approval" | "finishing" | "complete" | "denied";
type Message = { role: "user" | "assistant"; text: string; stage?: Stage; prompt?: string };
type Conversation = { id: string; title: string; messages: Message[] };
const initial: Conversation[] = ["今日新闻", "今日新闻", "1+1", "1+1", "4+4", "1+1", "1+1", "1+1", "1+1", "1+1", "1+1", "1+1"].map((title, index) => ({ id: `chat-${index}`, title, messages: [{ role: "user", text: title }, { role: "assistant", text: title === "4+4" ? "8" : title === "1+1" ? "2" : "已整理今日新闻。" }] }));
const models = [{ id: "deepseek-flash", label: "deepseek-flash", provider: "DeepSeek", icon: <span className="sample-deepseek-mark">◈</span> }, { id: "gpt-5.5", label: "gpt-5.5", provider: "Atlas", icon: <span>✦</span> }, { id: "gpt-6-sol", label: "gpt-6-sol", provider: "Atlas", icon: <Sparkles size={15} /> }, { id: "claude-sonnet", label: "Claude Sonnet", provider: "North", icon: <span>✳</span> }];
export default function ChatAppSample({ locale }: { locale: Locale }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [conversations, setConversations] = useState(initial);
  const [active, setActive] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [model, setModel] = useState("deepseek-flash");
  const [effort, setEffort] = useState("off");
  const [project, setProject] = useState("Default");
  const stageRef = useRef<HTMLDivElement>(null);
  const current = conversations.find((item) => item.id === active);
  const updateMessage = (conversationId: string, index: number, update: Partial<Message>) => setConversations((items) => items.map((item) => item.id === conversationId ? { ...item, messages: item.messages.map((message, i) => i === index ? { ...message, ...update } : message) } : item));
  useEffect(() => {
    const pending = conversations.flatMap((conversation) => conversation.messages.map((message, index) => ({ conversation, message, index }))).find(({ message }) => message.stage === "thinking" || message.stage === "tool" || message.stage === "finishing");
    if (!pending) return;
    const timer = window.setTimeout(() => {
      const { conversation, message, index } = pending;
      if (message.stage === "thinking") updateMessage(conversation.id, index, { stage: "tool" });
      if (message.stage === "tool") updateMessage(conversation.id, index, { stage: "approval" });
      if (message.stage === "finishing") updateMessage(conversation.id, index, { stage: "complete", text: locale === "en" ? `I completed the simulated steps for “${message.prompt}” and found three results.` : `已完成“${message.prompt}”的模拟执行，并整理了 3 条结果。` });
    }, pending.message.stage === "tool" ? 1800 : 950);
    return () => window.clearTimeout(timer);
  }, [conversations, locale]);
  useEffect(() => { stageRef.current?.scrollTo({ top: stageRef.current.scrollHeight, behavior: "smooth" }); }, [conversations, active]);
  const send = () => {
    const text = draft.trim(); if (!text) return;
    const messages: Message[] = [{ role: "user", text }, { role: "assistant", text: "", prompt: text, stage: "thinking" }];
    if (active) setConversations((items) => items.map((item) => item.id === active ? { ...item, messages: [...item.messages, ...messages] } : item));
    else { const id = `chat-${Date.now()}`; setConversations((items) => [{ id, title: text.slice(0, 32), messages }, ...items]); setActive(id); }
    setDraft("");
  };
  const renderActivity = (message: Message, index: number) => <AgentActivity label={message.stage === "complete" || message.stage === "denied" ? t("用时 4秒", "Worked for 4s") : t("正在执行", "Working")} status={message.stage === "complete" ? "complete" : message.stage === "denied" ? "denied" : "running"} defaultOpen>
    <AgentReasoning title={message.stage === "thinking" ? t("正在思考", "Thinking") : t("思考完毕", "Thought")} content={t("我先确认需求，再调用工具获取结果。", "I will inspect the request and gather results with a tool.")} running={message.stage === "thinking"} duration={message.stage === "thinking" ? undefined : "0.2s"} tokens={message.stage === "thinking" ? undefined : "≈45 tokens"} />
    {message.stage !== "thinking" && <><p>{t("我来帮你处理这个请求。先搜索相关信息。", "I will work through this request and search for relevant information.")}</p><AgentToolExecution title={t("网络搜索", "Web search")} subtitle={message.prompt} status={message.stage === "tool" ? "running" : message.stage === "denied" ? "denied" : message.stage === "approval" ? "pending" : "complete"} icon={<Search size={18} />} details={JSON.stringify({ query: message.prompt, limit: 3 }, null, 2)}>{message.stage === "tool" ? t("正在查找并整理相关结果…", "Searching and organizing results…") : t("已找到 3 条相关结果。", "Found three relevant results.")}</AgentToolExecution></>}
    {(message.stage === "approval" || message.stage === "finishing" || message.stage === "complete" || message.stage === "denied") && <AgentApproval title={t("执行审批", "Execution approval")} description={t("允许读取模拟结果并生成回复？", "Allow reading simulated results and preparing a reply?")} status={message.stage === "approval" ? "pending" : message.stage === "denied" ? "denied" : "approved"} onApprove={() => current && updateMessage(current.id, index, { stage: "finishing" })} onDeny={() => current && updateMessage(current.id, index, { stage: "denied", text: t("已拒绝执行。", "Execution denied.") })} />}
    {message.text && <p>{message.text}</p>}
  </AgentActivity>;
  const sidebar = <AnimatedSidebar aria-label={t("会话侧栏", "Conversation sidebar")}><AnimatedSidebarContent className="sample-chat-sidebar-content"><AnimatedSidebarHeader className="sample-chat-brand"><img className="sample-chat-mascot" src={moderaIcon} alt="" /><strong>Modera</strong></AnimatedSidebarHeader><AnimatedSidebarItem icon={<MessageSquarePlus size={16} />} active={active === null} onClick={() => { setActive(null); setDraft(""); }}>{t("新对话", "New conversation")}</AnimatedSidebarItem><AnimatedSidebarGroup label={`${t("项目", "Projects")}  1`}><AnimatedSidebarItem icon={<Folder size={15} />} active={project === "Default"} onClick={() => setProject("Default")}>{project}</AnimatedSidebarItem><ChatToolbarButton className="sample-chat-open-projects" aria-label={t("打开项目", "Open projects")}><Folder size={15} /></ChatToolbarButton><ChatToolbarButton className="sample-chat-new-project" aria-label={t("新建项目", "New project")} onClick={() => setProject(t("新项目", "New project"))}><FolderPlus size={15} /></ChatToolbarButton></AnimatedSidebarGroup><ChatSidebarSection><ChatSidebarSectionHeader title={t("对话列表", "Conversations")} actions={<><ListFilter size={14} /><Archive size={14} /></>} /><ConversationList groups={[{ label: t("今天", "Today"), items: conversations.slice(0, 6) }, { label: t("昨天", "Yesterday"), items: conversations.slice(6) }]} activeId={active ?? undefined} onSelect={setActive} /></ChatSidebarSection><AnimatedSidebarFooter><AnimatedSidebarItem icon={<Settings2 size={16} />} onClick={() => { location.hash = "/sample/settings"; }}>{t("设置", "Settings")}</AnimatedSidebarItem></AnimatedSidebarFooter></AnimatedSidebarContent></AnimatedSidebar>;
  return <ChatApp className="sample-chat-app" sidebar={sidebar} sidebarWidth={320}><ChatTopbar title={current?.title ?? t("新对话", "New conversation")} actions={<><ChatToolbarButton className="sample-chat-luca"><img src={lucaIcon} alt="" />{t("卢卡的小屋", "Luca's room")}</ChatToolbarButton><ChatSidePanelButton aria-label={t("打开侧边面板", "Open side panel")} /></>} /><ChatStage ref={stageRef}>{current ? <ChatMessageList>{current.messages.map((message, index) => <ChatMessage key={`${current.id}-${index}`} role={message.role} variant={message.stage ? "plain" : "bubble"}>{message.stage ? renderActivity(message, index) : message.text}</ChatMessage>)}</ChatMessageList> : <ChatEmptyState icon={<img src={moderaIcon} alt="" />} title={t("我们要做些什么?", "What shall we do?")} description={t("核心保持精简，具体能力通过明确授权的插件提供。", "Keep the core focused; plugins provide capabilities with clear permission.")} />}</ChatStage><ChatComposerDock><PromptInput value={draft} onValueChange={setDraft} onSubmit={send} placeholder={t("告诉 Modera 你想完成什么……", "Tell Modera what you want to do…")} submitLabel={t("发送消息", "Send message")} options={<><ModelSelector models={models} value={model} onValueChange={setModel} reasoningOptions={[{ value: "off", label: t("关闭", "Off") }, { value: "minimal", label: t("最小", "Minimal") }, { value: "medium", label: t("中", "Medium") }, { value: "high", label: t("高", "High") }]} reasoningValue={effort} onReasoningChange={setEffort} locale={locale === "en" ? "en" : "zh"} onSettings={() => { location.hash = "/sample/settings"; }} /><AgentContextUsage locale={locale === "en" ? "en" : "zh"} context={{ inputTokens: 30500 + (current?.messages.length ?? 0) * 60, inputBudget: 566000, outputTokens: 689, usage: { inputTokens: 14500, outputTokens: 689, cacheReadTokens: 11400 } }} /></>} /></ChatComposerDock></ChatApp>;
}
