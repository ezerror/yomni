import { useEffect, useRef, useState, type ComponentProps } from "react";
import {
  X,
  Paperclip,
  Archive,
  Copy,
  Folder,
  FolderPlus,
  ListFilter,
  MessageSquarePlus,
  Pencil,
  Pin,
  Settings2,
  Sparkles,
  Trash2,
} from "@modera/ui/icons";
import moderaIcon from "./assets/modera.png";
import lucaIcon from "./assets/luca.png";
import WebResult from "../../../plugins/plugin-websearch/ui/web-result";
import {
  CardContent,
  CardDescription,
  AgentWebResults,
  ChatAttachments,
  type ChatAttachment,
  Select,
  Dialog,
  Input,
  Button,
  AgentActivity,
  AgentContextUsage,
  AgentReasoning,
  AgentToolApproval,
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarFooter,
  AnimatedSidebarGroup,
  AnimatedSidebarHeader,
  AnimatedSidebarItem,
  ChatApp,
  ChatComposerDock,
  ChatEmptyState,
  ChatMessage,
  ChatMessageList,
  ChatSidebarSection,
  ChatSidebarSectionHeader,
  ChatSidePanelButton,
  ChatStage,
  ChatToolbarButton,
  ChatTopbar,
  ConversationList,
  Menu,
  ModelSelector,
  PromptInput,
  ScrollArea,
  useUi,
  type Locale,
} from "@modera/ui";

type Stage =
  | "thinking"
  | "searching"
  | "approval"
  | "reading"
  | "finishing"
  | "complete"
  | "denied"
  | "stopped"
  | "failed";
type Scenario = "success" | "search-error" | "read-error";
type Message = {
  role: "user" | "assistant";
  text: string;
  stage?: Stage;
  prompt?: string;
  stoppedAt?: Stage;
  attempt?: number;
  scenario?: Scenario;
  attachments?: ChatAttachment[];
};
type Conversation = { id: string; title: string; messages: Message[] };
const initial: Conversation[] = [
  "今日新闻",
  "今日新闻",
  "1+1",
  "1+1",
  "4+4",
  "1+1",
  "1+1",
  "1+1",
  "1+1",
  "1+1",
  "1+1",
  "1+1",
].map((title, index) => ({
  id: `chat-${index}`,
  title,
  messages: [
    { role: "user", text: title },
    {
      role: "assistant",
      text: title === "4+4" ? "8" : title === "1+1" ? "2" : "已整理今日新闻。",
    },
  ],
}));
const models = [
  {
    id: "deepseek-flash",
    label: "deepseek-flash",
    provider: "DeepSeek",
    icon: <span className="sample-deepseek-mark">◈</span>,
  },
  { id: "gpt-5.5", label: "gpt-5.5", provider: "Atlas", icon: <span>✦</span> },
  {
    id: "gpt-6-sol",
    label: "gpt-6-sol",
    provider: "Atlas",
    icon: <Sparkles size={15} />,
  },
  {
    id: "claude-sonnet",
    label: "Claude Sonnet",
    provider: "North",
    icon: <span>✳</span>,
  },
];
export default function ChatAppSample({ locale }: { locale: Locale }) {
  const t = (zh: string, en: string) => (locale === "en" ? en : zh);
  const [conversations, setConversations] = useState(initial);
  const [active, setActive] = useState<string | null>(null);
  const [sidePanel, setSidePanel] = useState(false);
  const [scenario, setScenario] = useState<Scenario>("success");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const [model, setModel] = useState("deepseek-flash");
  const [effort, setEffort] = useState("off");
  const [projects, setProjects] = useState([
    { id: "default", name: "Default" },
  ]);
  const [selectedProject, setSelectedProject] = useState<string | null>(
    "default",
  );
  const [projectDialog, setProjectDialog] = useState<
    "list" | "create" | "rename" | null
  >(null);
  const [editingProject, setEditingProject] = useState<string | null>(null);
  const [projectName, setProjectName] = useState("");
  const [projectByConversation, setProjectByConversation] = useState<
    Record<string, string | null>
  >(() => Object.fromEntries(initial.map((item) => [item.id, "default"])));
  const selectProject = (id: string | null) => {
    setSelectedProject(id);
    setActive(null);
    setDraft("");
    setAttachments([]);
    setProjectDialog(null);
  };
  const saveProject = () => {
    const name = projectName.trim();
    if (!name) return;
    if (projectDialog === "rename" && editingProject)
      setProjects((items) =>
        items.map((item) =>
          item.id === editingProject ? { ...item, name } : item,
        ),
      );
    else {
      const id = `project-${crypto.randomUUID()}`;
      setProjects((items) => [...items, { id, name }]);
      selectProject(id);
    }
    setProjectDialog(null);
  };
  const removeProject = (id: string) => {
    setProjects((items) => items.filter((item) => item.id !== id));
    setProjectByConversation((items) =>
      Object.fromEntries(
        Object.entries(items).map(([conversation, project]) => [
          conversation,
          project === id ? null : project,
        ]),
      ),
    );
    if (selectedProject === id) selectProject(null);
  };
  const [archived, setArchived] = useState<string[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [pinned, setPinned] = useState<string[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);
  const current = conversations.find((item) => item.id === active);
  const updateMessage = (
    conversationId: string,
    index: number,
    update: Partial<Message>,
  ) =>
    setConversations((items) =>
      items.map((item) =>
        item.id === conversationId
          ? {
              ...item,
              messages: item.messages.map((message, i) =>
                i === index ? { ...message, ...update } : message,
              ),
            }
          : item,
      ),
    );
  useEffect(() => {
    const pending = conversations
      .flatMap((conversation) =>
        conversation.messages.map((message, index) => ({
          conversation,
          message,
          index,
        })),
      )
      .find(
        ({ message }) =>
          message.stage === "thinking" ||
          message.stage === "searching" ||
          message.stage === "reading" ||
          message.stage === "finishing",
      );
    if (!pending) return;
    const timer = window.setTimeout(
      () => {
        const { conversation, message, index } = pending;
        if (message.stage === "thinking")
          updateMessage(conversation.id, index, { stage: "searching" });
        if (message.stage === "searching")
          updateMessage(
            conversation.id,
            index,
            message.scenario === "search-error" && !message.attempt
              ? {
                  stage: "failed",
                  stoppedAt: "searching",
                  text: t(
                    "模拟搜索失败，请重试。",
                    "Simulated search failure. Please retry.",
                  ),
                }
              : { stage: "approval" },
          );
        if (message.stage === "reading")
          updateMessage(
            conversation.id,
            index,
            message.scenario === "read-error" && !message.attempt
              ? {
                  stage: "failed",
                  stoppedAt: "reading",
                  text: t(
                    "模拟网页读取失败，请重试。",
                    "Simulated page reading failure. Please retry.",
                  ),
                }
              : { stage: "finishing" },
          );
        if (message.stage === "finishing")
          updateMessage(conversation.id, index, {
            stage: "complete",
            text:
              locale === "en"
                ? `Here is a simulated summary of today’s headlines, based on the search and page-reading steps above.`
                : `以下是今日新闻的模拟摘要，已展示网络搜索和网页读取的过程。`,
          });
      },
      pending.message.stage === "searching" ||
        pending.message.stage === "reading"
        ? 1800
        : 950,
    );
    return () => window.clearTimeout(timer);
  }, [conversations, locale]);
  const runningIndex =
    current?.messages.findIndex(
      (message) =>
        !!message.stage &&
        !["complete", "denied", "stopped", "failed"].includes(message.stage),
    ) ?? -1;
  const stop = () => {
    if (current && runningIndex >= 0)
      updateMessage(current.id, runningIndex, {
        stage: "stopped",
        stoppedAt: current.messages[runningIndex].stage,
        text: t("已停止生成。", "Generation stopped."),
      });
  };
  const send = () => {
    if (runningIndex >= 0) return;
    const text = draft.trim();
    if (!text) return;
    setShowArchived(false);
    setPinnedOnly(false);
    if (active) setArchived((ids) => ids.filter((id) => id !== active));
    const messages: Message[] = [
      { role: "user", text, attachments },
      {
        role: "assistant",
        text: "",
        prompt: text,
        stage: "thinking",
        scenario,
      },
    ];
    if (active)
      setConversations((items) =>
        items.map((item) =>
          item.id === active
            ? { ...item, messages: [...item.messages, ...messages] }
            : item,
        ),
      );
    else {
      const id = `chat-${Date.now()}`;
      setConversations((items) => [
        { id, title: text.slice(0, 32), messages },
        ...items,
      ]);
      setActive(id);
      setProjectByConversation((items) => ({
        ...items,
        [id]: selectedProject,
      }));
    }
    setDraft("");
    setAttachments([]);
  };
  const [renamingConversation, setRenamingConversation] = useState<
    string | null
  >(null);
  const [conversationName, setConversationName] = useState("");
  const renameConversation = (id: string, title: string) => {
    setConversationName(title);
    setRenamingConversation(id);
  };
  const saveConversationName = () => {
    const title = conversationName.trim();
    if (!title || !renamingConversation) return;
    setConversations((items) =>
      items.map((item) =>
        item.id === renamingConversation ? { ...item, title } : item,
      ),
    );
    setRenamingConversation(null);
  };
  const conversationMenu = (item: Pick<Conversation, "id" | "title">) => [
    {
      label: t("重命名", "Rename"),
      icon: Pencil,
      onSelect: () => renameConversation(item.id, item.title),
    },
    {
      label: pinned.includes(item.id)
        ? t("取消置顶", "Unpin")
        : t("置顶", "Pin"),
      icon: Pin,
      onSelect: () =>
        setPinned((ids) =>
          ids.includes(item.id)
            ? ids.filter((id) => id !== item.id)
            : [...ids, item.id],
        ),
    },
    {
      label: t("复制标题", "Copy title"),
      icon: Copy,
      onSelect: () => void navigator.clipboard?.writeText(item.title),
    },
    {
      label: t("项目", "Project"),
      icon: Folder,
      separatorBefore: true,
      children: [
        ...projects.map((project) => ({
          label: project.name,
          icon: Folder,
          onSelect: () =>
            setProjectByConversation((items) => ({
              ...items,
              [item.id]: project.id,
            })),
        })),
        {
          label: t("从项目中移除", "Remove from project"),
          icon: Trash2,
          onSelect: () =>
            setProjectByConversation((items) => ({
              ...items,
              [item.id]: null,
            })),
        },
      ],
    },
    {
      label: archived.includes(item.id)
        ? t("取消归档", "Restore conversation")
        : t("归档", "Archive"),
      icon: Archive,
      onSelect: () => {
        setArchived((ids) =>
          ids.includes(item.id)
            ? ids.filter((id) => id !== item.id)
            : [...ids, item.id],
        );
      },
    },
    {
      label: t("删除", "Delete"),
      icon: Trash2,
      danger: true,
      onSelect: () => {
        setConversations((items) =>
          items.filter((entry) => entry.id !== item.id),
        );
        if (active === item.id) setActive(null);
      },
    },
  ];
  const renderActivity = (message: Message, index: number) => {
    const stopped = message.stage === "stopped";
    const failed = message.stage === "failed";
    const visibleStage = stopped || failed ? message.stoppedAt : message.stage;
    const searchRunning = message.stage === "searching";
    const readRunning = message.stage === "reading";
    const language = locale === "en" ? "en" : "zh";
    const results = [
      {
        title: t("今日要闻速览（模拟）", "Today's headlines (demo)"),
        url: "https://example.com/news",
        snippet: t(
          "国内、国际与科技要闻。",
          "Domestic, international and technology news.",
        ),
      },
      {
        title: t("经济与科技简报（模拟）", "Economy and technology (demo)"),
        url: "https://example.com/technology",
        snippet: t(
          "用于展示来源预览与读取过程。",
          "A source preview used to demonstrate reading.",
        ),
      },
    ];
    return (
      <>
        <AgentActivity
          defaultOpen={failed ? true : undefined}
          key={message.attempt ?? 0}
          label={
            failed
              ? t("执行失败", "Execution failed")
              : stopped
                ? t("已停止", "Stopped")
                : message.stage === "complete" || message.stage === "denied"
                  ? t("用时 6秒", "Worked for 6s")
                  : t("正在查询今日新闻", "Finding today's news")
          }
          status={
            failed
              ? "failed"
              : stopped
                ? "denied"
                : message.stage === "complete"
                  ? "complete"
                  : message.stage === "denied"
                    ? "denied"
                    : message.stage === "approval"
                      ? "waiting"
                      : "running"
          }
        >
          <AgentReasoning
            title={
              message.stage === "thinking"
                ? t("正在思考", "Thinking")
                : t("思考完毕", "Thought")
            }
            content={t(
              "先搜索今日新闻，再读取来源网页并整理摘要。",
              "First search today's news, then read a source page and summarize it.",
            )}
            running={message.stage === "thinking"}
            duration={message.stage === "thinking" ? undefined : "0.2s"}
            tokens={message.stage === "thinking" ? undefined : "≈45 tokens"}
          />
          {visibleStage !== "thinking" && (
            <NewsTool
              call={{
                id: `search-${index}`,
                name: "web_search",
                input: { query: "今日新闻 头条", maxResults: 3 },
              }}
              title={t("网络搜索", "Web search")}
              error={
                failed && visibleStage === "searching"
                  ? message.text
                  : undefined
              }
              state={
                failed && visibleStage === "searching"
                  ? "failed"
                  : stopped && visibleStage === "searching"
                    ? "interrupted"
                    : searchRunning
                      ? "running"
                      : "done"
              }
              locale={language}
              data={{
                kind: "search",
                query: t("今日新闻 头条", "today's headlines"),
                engine: "Demo",
                limit: 3,
                results:
                  searchRunning ||
                  ((stopped || failed) && visibleStage === "searching")
                    ? []
                    : results,
                ...(searchRunning
                  ? { message: t("正在搜索网页…", "Searching the web…") }
                  : {}),
              }}
            />
          )}
          {message.stage === "approval" && (
            <AgentToolApproval
              title={t("执行审批", "Tool approval")}
              warning={t(
                "读取公开网页前需要确认。此处仅模拟，不会访问网络。",
                "Confirm before reading a public web page. This preview makes no network request.",
              )}
              tool="web_fetch"
              arguments={{ url: "https://example.com/news", maxChars: 3000 }}
              onApprove={() =>
                current &&
                updateMessage(current.id, index, { stage: "reading" })
              }
              onDeny={() =>
                current &&
                updateMessage(current.id, index, {
                  stage: "denied",
                  text: t("已拒绝读取网页。", "Page reading denied."),
                })
              }
            />
          )}
          {(visibleStage === "reading" ||
            visibleStage === "finishing" ||
            visibleStage === "complete") && (
            <NewsTool
              call={{
                id: `read-${index}`,
                name: "web_fetch",
                input: { url: "https://example.com/news", maxChars: 3000 },
              }}
              title={t("读取网页", "Read web page")}
              error={
                failed && visibleStage === "reading" ? message.text : undefined
              }
              state={
                failed && visibleStage === "reading"
                  ? "failed"
                  : stopped && visibleStage === "reading"
                    ? "interrupted"
                    : readRunning
                      ? "running"
                      : "done"
              }
              locale={language}
              data={{
                kind: "document",
                url: "https://example.com/news",
                title: t("今日要闻速览（模拟）", "Today's headlines (demo)"),
                characterLabel: "84",
                text:
                  readRunning ||
                  ((stopped || failed) && visibleStage === "reading")
                    ? ""
                    : t(
                        "模拟网页内容：国内、国际和科技领域的新闻摘要。这里展示真实网页工具使用的阅读组件，数据仅用于交互预览。",
                        "Simulated domestic, international and technology headlines. This is the actual reading component, supplied with preview data.",
                      ),
                ...(readRunning
                  ? { message: t("正在读取网页…", "Reading the page…") }
                  : {}),
              }}
            />
          )}
        </AgentActivity>
        {message.text && <p>{message.text}</p>}
        {(stopped || failed || message.stage === "denied") && (
          <Button
            variant="quiet"
            disabled={runningIndex >= 0}
            onClick={() =>
              current &&
              updateMessage(current.id, index, {
                stage: "thinking",
                text: "",
                attempt: (message.attempt ?? 0) + 1,
              })
            }
          >
            {t("重新尝试", "Try again")}
          </Button>
        )}
      </>
    );
  };
  const visibleConversations = conversations.filter(
    (item) =>
      (!selectedProject ||
        projectByConversation[item.id] === selectedProject) &&
      archived.includes(item.id) === showArchived &&
      (!pinnedOnly || pinned.includes(item.id)),
  );
  const groups = showArchived
    ? [{ label: t("已归档", "Archived"), items: visibleConversations }]
    : [
        {
          label: t("置顶", "Pinned"),
          items: visibleConversations.filter((item) =>
            pinned.includes(item.id),
          ),
        },
        {
          label: t("今天", "Today"),
          items: visibleConversations.filter(
            (item) =>
              !pinned.includes(item.id) && conversations.indexOf(item) < 7,
          ),
        },
        {
          label: t("昨天", "Yesterday"),
          items: visibleConversations.filter(
            (item) =>
              !pinned.includes(item.id) && conversations.indexOf(item) >= 7,
          ),
        },
      ];
  const sidebar = (
    <AnimatedSidebar aria-label={t("会话侧栏", "Conversation sidebar")}>
      <AnimatedSidebarContent className="sample-chat-sidebar-content">
        <AnimatedSidebarHeader className="sample-chat-brand">
          <img className="sample-chat-mascot" src={moderaIcon} alt="" />
          <strong>Modera</strong>
        </AnimatedSidebarHeader>
        <AnimatedSidebarItem
          icon={<MessageSquarePlus size={16} />}
          active={active === null}
          onClick={() => {
            setActive(null);
            setDraft("");
            setAttachments([]);
          }}
        >
          {t("新对话", "New conversation")}
        </AnimatedSidebarItem>
        <AnimatedSidebarGroup
          label={`${t("项目", "Projects")}  ${projects.length}`}
          actions={
            <>
              <ChatToolbarButton
                aria-label={t("打开项目", "Open projects")}
                onClick={() => setProjectDialog("list")}
              >
                <Folder size={15} />
              </ChatToolbarButton>
              <ChatToolbarButton
                aria-label={t("新建项目", "New project")}
                onClick={() => {
                  setProjectName("");
                  setProjectDialog("create");
                }}
              >
                <FolderPlus size={15} />
              </ChatToolbarButton>
            </>
          }
        >
          {projects.map((project) => (
            <Menu
              key={project.id}
              items={[
                {
                  label: t("重命名", "Rename"),
                  icon: Pencil,
                  onSelect: () => {
                    setEditingProject(project.id);
                    setProjectName(project.name);
                    setProjectDialog("rename");
                  },
                },
                {
                  label: t("打开项目", "Open project"),
                  icon: Folder,
                  onSelect: () => selectProject(project.id),
                },
                {
                  label: t("移除项目", "Remove project"),
                  icon: Trash2,
                  danger: true,
                  separatorBefore: true,
                  onSelect: () => removeProject(project.id),
                },
              ]}
              label={`${project.name} ${t("项目操作", "Project actions")}`}
            >
              <AnimatedSidebarItem
                icon={<Folder size={15} />}
                active={selectedProject === project.id}
                onClick={() => selectProject(project.id)}
              >
                {project.name}
              </AnimatedSidebarItem>
            </Menu>
          ))}
        </AnimatedSidebarGroup>
        <ChatSidebarSection>
          <ChatSidebarSectionHeader
            title={t("对话列表", "Conversations")}
            actions={
              <>
                <ChatToolbarButton
                  aria-label={t("仅显示置顶", "Show pinned only")}
                  aria-pressed={pinnedOnly}
                  onClick={() => setPinnedOnly((value) => !value)}
                >
                  <ListFilter size={14} />
                </ChatToolbarButton>
                <ChatToolbarButton
                  aria-label={t("显示已归档", "Show archived")}
                  aria-pressed={showArchived}
                  onClick={() => setShowArchived((value) => !value)}
                >
                  <Archive size={14} />
                </ChatToolbarButton>
              </>
            }
          />
          <ScrollArea className="sample-chat-conversations">
            {!visibleConversations.length && (
              <ChatSidebarSectionHeader
                title={t("没有符合条件的对话", "No matching conversations")}
              />
            )}
            <ConversationList
              groups={groups.filter((group) => group.items.length)}
              activeId={active ?? undefined}
              onSelect={(id) => {
                setActive(id);
                const selected = conversations.find((item) => item.id === id);
                if (
                  selected?.title === "今日新闻" &&
                  !selected.messages.some((message) => message.stage)
                )
                  setConversations((items) =>
                    items.map((item) =>
                      item.id === id
                        ? {
                            ...item,
                            messages: [
                              { role: "user", text: item.title },
                              {
                                role: "assistant",
                                text: "",
                                prompt: item.title,
                                stage: "thinking",
                                scenario,
                              },
                            ],
                          }
                        : item,
                    ),
                  );
              }}
              itemMenu={conversationMenu}
            />
          </ScrollArea>
        </ChatSidebarSection>
        <AnimatedSidebarFooter>
          <AnimatedSidebarItem
            icon={<Settings2 size={16} />}
            onClick={() => {
              location.hash = "/sample/settings";
            }}
          >
            {t("设置", "Settings")}
          </AnimatedSidebarItem>
        </AnimatedSidebarFooter>
      </AnimatedSidebarContent>
    </AnimatedSidebar>
  );
  return (
    <>
      <Select
        label={t("新闻演示场景", "News demo scenario")}
        value={scenario}
        onValueChange={(value) => setScenario(value as Scenario)}
        options={[
          { value: "success", label: t("正常流程", "Successful flow") },
          {
            value: "search-error",
            label: t("搜索失败后重试", "Search failure then retry"),
          },
          {
            value: "read-error",
            label: t("读取失败后重试", "Read failure then retry"),
          },
        ]}
      />
      <Dialog
        open={projectDialog !== null}
        onOpenChange={(open) => {
          if (!open) setProjectDialog(null);
        }}
        title={
          projectDialog === "list"
            ? t("打开项目", "Open projects")
            : projectDialog === "rename"
              ? t("重命名项目", "Rename project")
              : t("新建项目", "New project")
        }
        footer={
          projectDialog !== "list" ? (
            <Button disabled={!projectName.trim()} onClick={saveProject}>
              {t("保存项目", "Save project")}
            </Button>
          ) : undefined
        }
      >
        {projectDialog === "list" ? (
          <>
            <Button variant="quiet" onClick={() => selectProject(null)}>
              {t("所有对话", "All conversations")}
            </Button>
            {projects.map((project) => (
              <Button
                key={project.id}
                variant="quiet"
                onClick={() => selectProject(project.id)}
              >
                {project.name}
              </Button>
            ))}
          </>
        ) : (
          <Input
            label={t("项目名称", "Project name")}
            value={projectName}
            onChange={setProjectName}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                saveProject();
              }
            }}
          />
        )}
      </Dialog>
      <Dialog
        open={renamingConversation !== null}
        onOpenChange={(open) => {
          if (!open) setRenamingConversation(null);
        }}
        title={t("重命名对话", "Rename conversation")}
        footer={
          <>
            <Button
              variant="quiet"
              onClick={() => setRenamingConversation(null)}
            >
              {t("取消", "Cancel")}
            </Button>
            <Button
              disabled={!conversationName.trim()}
              onClick={saveConversationName}
            >
              {t("保存名称", "Save name")}
            </Button>
          </>
        }
      >
        <Input
          label={t("对话名称", "Conversation name")}
          value={conversationName}
          onChange={setConversationName}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              saveConversationName();
            }
          }}
        />
      </Dialog>
      <ChatApp
        className="sample-chat-app"
        sidebar={sidebar}
        sidePanel={
          sidePanel ? (
            <>
              <ChatTopbar
                title={t("参考资料", "References")}
                actions={
                  <ChatToolbarButton
                    aria-label={t("关闭侧边面板", "Close side panel")}
                    onClick={() => setSidePanel(false)}
                  >
                    <X size={16} />
                  </ChatToolbarButton>
                }
              />
              <CardContent>
                <CardDescription>
                  {t(
                    "模拟新闻来源与当前消息附件。",
                    "Demo news sources and message attachments.",
                  )}
                </CardDescription>
                <AgentWebResults
                  items={[
                    {
                      title: t("今日要闻（模拟）", "Today's headlines (demo)"),
                      url: "https://example.com/news",
                      snippet: t(
                        "用于展示来源链接，不代表实时新闻。",
                        "Example source; not live news.",
                      ),
                    },
                  ]}
                />
                <ChatAttachments
                  items={
                    current?.messages.flatMap(
                      (message) => message.attachments ?? [],
                    ) ?? []
                  }
                />
              </CardContent>
            </>
          ) : undefined
        }
      >
        <ChatTopbar
          title={current?.title ?? t("新对话", "New conversation")}
          actions={
            <>
              <ChatToolbarButton variant="outline">
                <img src={lucaIcon} alt="" />
                {t("卢卡的小屋", "Luca's room")}
              </ChatToolbarButton>
              <ChatSidePanelButton
                aria-label={t("打开侧边面板", "Open side panel")}
                aria-expanded={sidePanel}
                onClick={() => setSidePanel((value) => !value)}
              />
            </>
          }
        />
        <ChatStage
          ref={stageRef}
          autoFollow
          conversationKey={active}
          className="mu-scroll-area"
        >
          {current ? (
            <ChatMessageList>
              {current.messages.map((message, index) => (
                <ChatMessage
                  key={`${current.id}-${index}`}
                  role={message.role}
                  variant={message.stage ? "plain" : undefined}
                >
                  {message.stage ? (
                    renderActivity(message, index)
                  ) : (
                    <>
                      <ChatAttachments items={message.attachments ?? []} />
                      {message.text}
                    </>
                  )}
                </ChatMessage>
              ))}
            </ChatMessageList>
          ) : (
            <ChatEmptyState
              icon={<img src={moderaIcon} alt="" />}
              title={t("我们要做些什么?", "What shall we do?")}
              description={t(
                "核心保持精简，具体能力通过明确授权的插件提供。",
                "Keep the core focused; plugins provide capabilities with clear permission.",
              )}
            />
          )}
        </ChatStage>
        <ChatComposerDock>
          <ChatAttachments
            items={attachments}
            onRemove={(id) =>
              setAttachments((items) => items.filter((item) => item.id !== id))
            }
            removeLabel={t("移除附件", "Remove attachment")}
          />
          <PromptInput
            attachments={
              <>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  onChange={(event) => {
                    const files = Array.from(event.target.files ?? []);
                    setAttachments((items) => [
                      ...items,
                      ...files.map((file) => ({
                        id: crypto.randomUUID(),
                        name: file.name,
                        size: file.size,
                      })),
                    ]);
                    event.target.value = "";
                  }}
                />
                <ChatToolbarButton
                  aria-label={t("添加附件", "Add attachments")}
                  onClick={() => fileInput.current?.click()}
                >
                  <Paperclip size={16} />
                </ChatToolbarButton>
              </>
            }
            generating={runningIndex >= 0}
            onStop={stop}
            stopLabel={t("停止生成", "Stop generation")}
            value={draft}
            onValueChange={setDraft}
            onSubmit={send}
            placeholder={t(
              "告诉 Modera 你想完成什么……",
              "Tell Modera what you want to do…",
            )}
            submitLabel={t("发送消息", "Send message")}
            options={
              <>
                <ModelSelector
                  models={models}
                  value={model}
                  onValueChange={setModel}
                  reasoningOptions={[
                    { value: "off", label: t("关闭", "Off") },
                    { value: "minimal", label: t("最小", "Minimal") },
                    { value: "medium", label: t("中", "Medium") },
                    { value: "high", label: t("高", "High") },
                  ]}
                  reasoningValue={effort}
                  onReasoningChange={setEffort}
                  locale={locale === "en" ? "en" : "zh"}
                  onSettings={() => {
                    location.hash = "/sample/settings";
                  }}
                />
                <AgentContextUsage
                  locale={locale === "en" ? "en" : "zh"}
                  context={{
                    inputTokens: 30500 + (current?.messages.length ?? 0) * 60,
                    inputBudget: 566000,
                    outputTokens: 689,
                    usage: {
                      inputTokens: 14500,
                      outputTokens: 689,
                      cacheReadTokens: 11400,
                    },
                  }}
                />
              </>
            }
          />
        </ChatComposerDock>
      </ChatApp>
    </>
  );
}

function NewsTool(
  props: Omit<ComponentProps<typeof WebResult>, "open" | "onOpenChange">,
) {
  const [open, setOpen] = useState<boolean>();
  return (
    <WebResult
      {...props}
      open={open ?? props.state === "running"}
      onOpenChange={setOpen}
    />
  );
}
