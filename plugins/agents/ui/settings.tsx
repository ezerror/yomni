import { useEffect, useRef, useState } from "react";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import { yomni } from "@yomni/plugin-sdk";
import {
  Button,
  Input,
  Textarea,
  Select,
  Combobox,
  MultiSelect,
  UiProvider,
  Dialog,
  DialogNotice,
  Tooltip,
  Tabs,
  TabsList,
  TabsTrigger,
  SettingsRecords,
  SettingsRecord,
  SettingsRecordEditor,
  SettingsEditorSection,
} from "@yomni/ui";
import {
  Bot,
  Code2,
  Compass,
  BookOpen,
  Sparkles,
  Users,
  Plus,
  Search,
  RefreshCw,
  Copy,
  Archive,
  ArchiveRestore,
  Folder,
  Check,
} from "@yomni/ui/icons";
import type { PluginDelegationApi } from "@yomni/contracts";
import type { Profile } from "../src/store.ts";
import {
  availableReasoningEfforts,
  isSelectionAvailable,
  MODEL_SELECTION_UNAVAILABLE_MESSAGE,
  reasoningEffortLabel,
  selectAgentModel,
} from "../src/model-selection.ts";
import "@yomni/ui/styles.css";

type Scope = "personal" | "project";
type Row = Profile & { scope: Scope };
interface State {
  revision: number;
  rows: Row[];
  options: Awaited<ReturnType<NonNullable<PluginDelegationApi["options"]>>>;
  projectId: string | null;
}
type Editing = {
  profile: Profile;
  scope: Scope;
  baseline: string;
  revision: number;
  isNew: boolean;
};
const icons = {
  bot: Bot,
  code: Code2,
  compass: Compass,
  book: BookOpen,
  sparkles: Sparkles,
  users: Users,
};
const iconNames = {
  bot: "助手",
  code: "代码",
  compass: "探索",
  book: "研究",
  sparkles: "创意",
  users: "团队",
};
function Avatar({ profile }: { profile: Profile }) {
  const Icon =
    icons[profile.icon ?? (profile.kind === "team" ? "users" : "bot")];
  return <Icon size={20} />;
}
const clean = (row: Row): Profile => {
  const { scope: _, ...profile } = row;
  return profile;
};
const messageOf = (error: unknown, locale: string) => {
  const text = error instanceof Error ? error.message : "";
  if (text.includes(MODEL_SELECTION_UNAVAILABLE_MESSAGE))
    return locale.startsWith("zh")
      ? "请选择可用模型及其支持的推理强度后保存。"
      : MODEL_SELECTION_UNAVAILABLE_MESSAGE;
  const expected = text.match(
    /(?:配置已|请|此配置|工具配置|模型配置|执行限制|智能体数量)[^\n]*/,
  )?.[0];
  return (
    expected?.slice(0, 180) ??
    "未能完成操作，请重试；若仍然失败，请检查插件是否已启用。"
  );
};

function AgentSettings() {
  const { snapshot, error: bridgeError } = usePluginSnapshot();
  const locale = snapshot?.locale ?? "en";
  const t = (english: string, chinese: string) =>
    locale.startsWith("zh") ? chinese : english;
  const [state, setState] = useState<State>();
  const [editing, setEditing] = useState<Editing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [discard, setDiscard] = useState(false);
  const [operation, setOperation] = useState<"archive" | "reset">();
  const restoredDraft = useRef(false);
  const dirty =
    !!editing &&
    (editing.isNew || JSON.stringify(editing.profile) !== editing.baseline);
  const profile = editing?.profile;
  const call = async (command: string, input: unknown) =>
    (await yomni.command.execute(
      `pal.agents.settings.${command}`,
      input,
    )) as unknown as State;
  async function load() {
    setBusy(true);
    setError("");
    try {
      setState(await call("read", {}));
      if (!restoredDraft.current) {
        restoredDraft.current = true;
        try {
          const stored = JSON.parse(
            localStorage.getItem("agents-settings-draft-v1") ?? "null",
          ) as Editing | null;
          if (
            stored &&
            (stored.scope === "personal" || stored.scope === "project") &&
            Number.isSafeInteger(stored.revision) &&
            typeof stored.baseline === "string" &&
            typeof stored.profile?.id === "string" &&
            typeof stored.profile?.name === "string" &&
            typeof stored.profile?.prompt === "string" &&
            Array.isArray(stored.profile?.members)
          ) {
            setEditing(stored);
            setNotice("已恢复未保存的修改");
          }
        } catch {
          /* Ignore an obsolete or incomplete local draft. */
        }
      }
    } catch (e) {
      setError(messageOf(e, locale));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (snapshot) void load();
  }, [!!snapshot]);
  useEffect(() => {
    if (!state || !restoredDraft.current) return;
    try {
      if (dirty && editing)
        localStorage.setItem(
          "agents-settings-draft-v1",
          JSON.stringify(editing),
        );
      else localStorage.removeItem("agents-settings-draft-v1");
    } catch {
      setError("无法保留未保存的草稿，请先保存更改再关闭设置。");
    }
  }, [editing, dirty, !!state]);
  useEffect(() => {
    if (snapshot) void yomni.ready();
  }, [snapshot]);
  // Hidden settings pages remain mounted. Preserve the draft while navigating the host.
  const edit = (row: Row) => {
    setEditing({
      profile: clean(row),
      scope: row.scope,
      baseline: JSON.stringify(clean(row)),
      revision: state!.revision,
      isNew: false,
    });
    setNotice("");
    setError("");
    window.scrollTo(0, 0);
  };
  const patch = (patch: Partial<Profile>) =>
    setEditing((current) =>
      current
        ? { ...current, profile: { ...current.profile, ...patch } }
        : current,
    );
  const back = () => {
    if (busy) return;
    if (dirty) setDiscard(true);
    else {
      setEditing(undefined);
      setError("");
    }
  };
  function create(kind: "agent" | "team") {
    const profile: Profile = {
      id: crypto.randomUUID(),
      name: "",
      description: "",
      kind,
      icon: kind === "team" ? "users" : "bot",
      prompt:
        kind === "team"
          ? "协调团队成员完成用户任务。通过 agent_roles 查看成员，使用 agent_spawn 分配范围明确的子任务，核验报告后交付。"
          : "",
      members: [],
      archived: false,
      ...(kind === "team" ? { tools: "inherit" as const } : {}),
    };
    setEditing({
      profile,
      scope: "personal",
      baseline: "",
      revision: state!.revision,
      isNew: true,
    });
    setNotice("");
    setError("");
    window.scrollTo(0, 0);
  }
  async function save(andLeave = false) {
    if (!editing || busy) return;
    if (!isSelectionAvailable(state?.options, editing.profile.selection)) {
      setError(
        t(
          "Choose an available model and one of its supported reasoning efforts before saving.",
          "请选择可用模型及其支持的推理强度后保存。",
        ),
      );
      return;
    }
    if (!editing.profile.name.trim() || !editing.profile.prompt.trim()) {
      setError("请填写名称和工作指令后保存。");
      return;
    }
    if (editing.profile.kind === "team" && !editing.profile.members.length) {
      setError("请至少选择一位团队成员。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const next = await call("save", {
        revision: editing.revision,
        scope: editing.scope,
        profile: editing.profile,
      });
      setState(next);
      const row = next.rows.find((row) => row.id === editing.profile.id)!;
      if (andLeave) setEditing(undefined);
      else
        setEditing({
          profile: clean(row),
          scope: row.scope,
          baseline: JSON.stringify(clean(row)),
          revision: next.revision,
          isNew: false,
        });
      setNotice("已保存，将在新会话中生效");
      setDiscard(false);
    } catch (e) {
      setError(messageOf(e, locale));
      setDiscard(false);
    } finally {
      setBusy(false);
    }
  }
  async function mutate(kind: "copy" | "archive" | "override" | "reset") {
    if (!editing || busy || dirty) return;
    setBusy(true);
    setError("");
    try {
      const next = await call("mutate", {
        revision: editing.revision,
        scope: editing.scope,
        id: editing.profile.id,
        operation: kind,
      });
      setState(next);
      const row =
        kind === "copy"
          ? next.rows.find(
              (row) => !state!.rows.some((old) => old.id === row.id),
            )
          : next.rows.find((row) => row.id === editing.profile.id);
      if (row && kind !== "archive")
        setEditing({
          profile: clean(row),
          scope: row.scope,
          baseline: JSON.stringify(clean(row)),
          revision: next.revision,
          isNew: false,
        });
      else setEditing(undefined);
      setNotice(kind === "copy" ? "已创建副本" : "已更新配置");
      setOperation(undefined);
    } catch (e) {
      setError(messageOf(e, locale));
      setOperation(undefined);
    } finally {
      setBusy(false);
    }
  }
  const options = state?.options;
  const availableEfforts = profile?.selection
    ? availableReasoningEfforts(options, profile.selection)
    : [];
  const selectionAvailable = isSelectionAvailable(options, profile?.selection);
  const modelValue = profile?.selection
    ? JSON.stringify([profile.selection.profileId, profile.selection.model])
    : "inherit";
  const models = [
    { value: "inherit", label: t("Use conversation model", "沿用会话模型") },
    ...(options?.models ?? []).flatMap((p) =>
      p.models.map((model) => ({
        value: JSON.stringify([p.profileId, model]),
        label: model,
        group: p.name,
      })),
    ),
  ];
  if (!models.some((model) => model.value === modelValue))
    models.push({
      value: modelValue,
      label: t("Configured model unavailable", "已配置模型（当前不可用）"),
    });
  const tools = (options?.tools ?? []).map((tool) => ({
    value: tool.id,
    label: tool.title,
  }));
  for (const id of Array.isArray(profile?.tools) ? profile.tools : [])
    if (!tools.some((tool) => tool.value === id))
      tools.push({ value: id, label: "不可用工具（请移除或重新启用）" });
  const members = (state?.rows ?? [])
    .filter((row) => row.kind === "agent" && !row.archived)
    .map((row) => ({
      value: row.id,
      label: row.name,
      description: row.description,
    }));
  for (const id of profile?.members ?? [])
    if (!members.some((row) => row.value === id))
      members.push({
        value: id,
        label: "不可用成员（请移除或恢复）",
        description: "",
      });
  const updateLimit = (
    key: "maxSteps" | "maxTokens" | "maxDurationMs",
    value: string,
    scale = 1,
  ) => {
    const limits = { ...profile!.limits };
    if (value === "") delete limits[key];
    else limits[key] = Number(value) * scale;
    patch({ limits: Object.keys(limits).length ? limits : undefined });
  };
  const errorNotice = (error || bridgeError) && (
    <DialogNotice tone="error">
      {error || "设置页面连接中断，请重新打开设置。"}
      {!editing && (
        <Button variant="ghost" onClick={() => void load()} disabled={busy}>
          重试
        </Button>
      )}
    </DialogNotice>
  );
  return (
    <UiProvider
      theme={snapshot?.theme?.mode ?? "system"}
      accent={snapshot?.theme?.accent}
      density="compact"
      className="agent-settings-ui mu-settings-codex"
      locale={locale.startsWith("zh") ? "zh-CN" : "en"}
      style={Object.fromEntries(
        Object.entries(snapshot?.theme?.colors ?? {})
          .filter(([key]) =>
            [
              "page",
              "card",
              "control",
              "ink",
              "muted",
              "line",
              "soft",
            ].includes(key),
          )
          .map(([key, value]) => [`--mu-${key}`, value]),
      )}
    >
      {editing && profile ? (
        <SettingsRecordEditor
          disabled={busy}
          title={
            profile.name ||
            (profile.kind === "team" ? "新建团队" : "新建智能体")
          }
          subtitle={
            editing.scope === "project"
              ? "当前项目的独立配置"
              : "个人配置，可在所有项目中使用"
          }
          icon={<Avatar profile={profile} />}
          backLabel="智能体与团队"
          onBack={back}
          actions={
            !editing.isNew && (
              <>
                <Tooltip content="复制配置">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="复制配置"
                    disabled={busy || dirty}
                    onClick={() => void mutate("copy")}
                  >
                    <Copy size={15} />
                  </Button>
                </Tooltip>
                <Tooltip
                  content={profile.archived ? "恢复智能体" : "归档智能体"}
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={profile.archived ? "恢复智能体" : "归档智能体"}
                    disabled={busy || dirty}
                    onClick={() => setOperation("archive")}
                  >
                    {profile.archived ? (
                      <ArchiveRestore size={15} />
                    ) : (
                      <Archive size={15} />
                    )}
                  </Button>
                </Tooltip>
              </>
            )
          }
          footer={
            <>
              <span role="status">
                {dirty ? "有未保存的修改" : notice || "修改将在新会话中生效"}
              </span>
              <div>
                <Button variant="ghost" onClick={back} disabled={busy}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  disabled={!dirty || busy || !selectionAvailable}
                  loading={busy}
                  onClick={() => void save()}
                >
                  保存更改
                </Button>
              </div>
            </>
          }
        >
          {errorNotice}
          <SettingsEditorSection
            title="基本信息"
            description="给它一个明确的身份，让你随时知道该找谁。"
          >
            <div
              className="mu-editor-icon-choices"
              role="group"
              aria-label="智能体图标"
            >
              {Object.entries(icons).map(([key, Icon]) => (
                <Tooltip
                  key={key}
                  content={iconNames[key as keyof typeof icons]}
                >
                  <Button
                    variant="outline"
                    aria-label={`图标：${iconNames[key as keyof typeof icons]}`}
                    aria-pressed={
                      (profile.icon ??
                        (profile.kind === "team" ? "users" : "bot")) === key
                    }
                    onClick={() => patch({ icon: key as Profile["icon"] })}
                  >
                    <Icon size={17} />
                  </Button>
                </Tooltip>
              ))}
            </div>
            <Input
              label="名称"
              value={profile.name}
              placeholder={
                profile.kind === "team"
                  ? "例如：产品研发团队"
                  : "例如：代码审查员"
              }
              maxLength={120}
              onChange={(name) => patch({ name })}
            />
            <Input
              label="简介"
              value={profile.description}
              placeholder="用一句话说明它擅长什么"
              maxLength={2000}
              onChange={(description) => patch({ description })}
            />
          </SettingsEditorSection>
          <SettingsEditorSection
            title="工作指令"
            description={
              profile.kind === "team"
                ? "定义协调者的职责、分工方式和交付要求。"
                : "定义职责、处理步骤和输出要求。越具体，协作越稳定。"
            }
          >
            <Textarea
              label="工作指令"
              hideLabel
              value={profile.prompt}
              maxLength={32000}
              rows={8}
              spellCheck={false}
              placeholder="描述这个智能体如何工作，以及需要遵循的约定…"
              onChange={(e) => patch({ prompt: e.target.value })}
            />
            <p className="mu-editor-hint">
              {profile.prompt.length.toLocaleString()} / 32,000
              字符。项目约定与宿主权限仍然生效。
            </p>
          </SettingsEditorSection>
          <SettingsEditorSection
            title={t("Model and tools", "模型与工具")}
            description={t(
              "Choose the model and tools used for this agent's tasks.",
              "设置执行任务使用的模型，以及可以调用的工具。",
            )}
          >
            <Combobox
              label={t("Model", "模型")}
              options={models}
              value={modelValue}
              onValueChange={(value) => {
                if (value === "inherit") patch({ selection: undefined });
                else {
                  const [profileId, model] = JSON.parse(value);
                  try {
                    patch({
                      selection: selectAgentModel(
                        options,
                        profileId,
                        model,
                        profile.selection,
                      ),
                    });
                    setError("");
                  } catch {
                    setError(
                      t(
                        "This model has no available reasoning options. Refresh and choose another model.",
                        "此模型没有可用推理选项，请刷新后选择其他模型。",
                      ),
                    );
                  }
                }
              }}
            />
            {profile.selection && (
              <Select
                label={t("Reasoning effort", "推理强度")}
                value={profile.selection.reasoningEffort}
                options={[
                  ...availableEfforts.map((value) => ({
                    value,
                    label: reasoningEffortLabel(value, locale),
                  })),
                  ...(!availableEfforts.includes(
                    profile.selection.reasoningEffort,
                  )
                    ? [
                        {
                          value: profile.selection.reasoningEffort,
                          label: t(
                            "Configured effort unavailable",
                            "已配置推理强度不可用",
                          ),
                          disabled: true,
                        },
                      ]
                    : []),
                ]}
                onValueChange={(value) =>
                  patch({
                    selection: {
                      ...profile.selection!,
                      reasoningEffort: value as NonNullable<
                        Profile["selection"]
                      >["reasoningEffort"],
                    },
                  })
                }
              />
            )}
            {!selectionAvailable && (
              <DialogNotice tone="error">
                {t(
                  "Choose an available model and one of its supported reasoning efforts before saving.",
                  "请选择可用模型及其支持的推理强度后保存。",
                )}
              </DialogNotice>
            )}
            <Select
              label="工具范围"
              value={
                profile.tools === "inherit"
                  ? "inherit"
                  : Array.isArray(profile.tools)
                    ? "custom"
                    : "read"
              }
              options={[
                { value: "read", label: "只读工具" },
                { value: "inherit", label: "继承当前可用工具" },
                { value: "custom", label: "自定义工具" },
              ]}
              onValueChange={(value) =>
                patch({
                  tools:
                    value === "inherit"
                      ? "inherit"
                      : value === "custom"
                        ? []
                        : undefined,
                })
              }
            />
            {Array.isArray(profile.tools) && (
              <MultiSelect
                label="允许使用的工具"
                placeholder="搜索并选择工具"
                value={profile.tools}
                options={tools}
                onValueChange={(tools) => patch({ tools })}
              />
            )}
            <p className="mu-editor-hint">
              工具范围限制可调用的能力，不会跳过宿主审批。仅支持由宿主运行的 API
              模型。
            </p>
          </SettingsEditorSection>
          {profile.kind === "team" && (
            <SettingsEditorSection
              title="团队成员"
              description="协调者会读取成员配置，将范围明确的任务分配给合适的人。"
            >
              <MultiSelect
                label="选择成员"
                placeholder="搜索智能体"
                value={profile.members}
                options={members}
                onValueChange={(members) => patch({ members })}
              />
              <p className="mu-editor-hint">
                最多四个子任务同时运行。成员共享项目目录，指令中应明确文件分工。
              </p>
            </SettingsEditorSection>
          )}
          <SettingsEditorSection
            title="执行限制"
            description="留空时主会话和子任务均不设累计上限。填写后才限制步数、时长或 Token；Token 按各轮输入和输出累计。配置会在新会话创建时固定。"
          >
            <div className="mu-editor-three-columns">
              <Input
                label="最大步数"
                type="number"
                min={1}
                step={1}
                value={profile.limits?.maxSteps ?? ""}
                placeholder="默认"
                onChange={(v) => updateLimit("maxSteps", v)}
              />
              <Input
                label="最长时间（秒）"
                type="number"
                min={1}
                step={1}
                value={
                  profile.limits?.maxDurationMs === undefined
                    ? ""
                    : profile.limits.maxDurationMs / 1000
                }
                placeholder="默认"
                onChange={(v) => updateLimit("maxDurationMs", v, 1000)}
              />
              <Input
                label="Token 上限"
                type="number"
                min={1}
                step={1}
                value={profile.limits?.maxTokens ?? ""}
                placeholder="默认"
                onChange={(v) => updateLimit("maxTokens", v)}
              />
            </div>
          </SettingsEditorSection>
          <SettingsEditorSection
            title="配置范围"
            description="项目覆盖只影响当前项目，其他项目继续使用个人配置。"
          >
            <div className="mu-editor-note">
              <Folder size={15} />
              {editing.scope === "project" ? "当前项目覆盖" : "个人配置"}
              {profile.archived && "，已归档"}
            </div>
            {state?.projectId && !editing.isNew && (
              <div>
                <Button
                  variant="outline"
                  disabled={busy || dirty}
                  onClick={() =>
                    editing.scope === "personal"
                      ? void mutate("override")
                      : setOperation("reset")
                  }
                >
                  {editing.scope === "personal"
                    ? "为当前项目创建覆盖"
                    : "移除项目覆盖"}
                </Button>
                {dirty && (
                  <p className="mu-editor-hint">保存更改后可调整配置范围。</p>
                )}
              </div>
            )}
          </SettingsEditorSection>
        </SettingsRecordEditor>
      ) : (
        <SettingsRecords
          title="智能体与团队"
          description="把常用的工作方式保存下来，让合适的智能体接手任务。"
          actions={
            <>
              <Tooltip content="刷新列表">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="刷新列表"
                  disabled={busy}
                  onClick={() => void load()}
                >
                  <RefreshCw size={15} />
                </Button>
              </Tooltip>
              <Button
                variant="outline"
                disabled={!state || busy}
                onClick={() => create("team")}
              >
                <Users size={15} />
                新建团队
              </Button>
              <Button
                variant="primary"
                disabled={!state || busy}
                onClick={() => create("agent")}
              >
                <Plus size={15} />
                新建智能体
              </Button>
            </>
          }
          toolbar={
            <>
              <Input
                label="搜索智能体"
                hideLabel
                placeholder="搜索名称或简介"
                leftIcon={<Search size={15} />}
                value={query}
                onChange={setQuery}
              />
              <Tabs
                variant="quiet"
                value={filter}
                onValueChange={(value) => setFilter(value as typeof filter)}
              >
                <TabsList aria-label="智能体筛选">
                  {[
                    ["all", "全部"],
                    ["agent", "智能体"],
                    ["team", "团队"],
                    ["archived", "已归档"],
                  ].map(([value, label]) => (
                    <TabsTrigger key={value} value={value!}>
                      {label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </>
          }
        >
          {errorNotice}
          {notice && (
            <p className="mu-editor-hint" role="status">
              <Check size={12} /> {notice}
            </p>
          )}
          {!state ? (
            <div className="mu-records-empty" role="status">
              {busy ? "正在读取智能体…" : "无法加载智能体，请重试。"}
            </div>
          ) : (
            (() => {
              const rows = state.rows.filter(
                (row) =>
                  (filter === "archived"
                    ? row.archived
                    : !row.archived &&
                      (filter === "all" || row.kind === filter)) &&
                  `${row.name} ${row.description}`
                    .toLowerCase()
                    .includes(query.toLowerCase()),
              );
              return rows.length ? (
                rows.map((row) => (
                  <SettingsRecord
                    key={row.id}
                    title={row.name}
                    description={row.description}
                    icon={<Avatar profile={row} />}
                    metadata={`${row.kind === "team" ? `${row.members.length} 位成员` : "智能体"} · ${row.scope === "project" ? "当前项目" : "个人"}`}
                    onOpen={() => edit(row)}
                  />
                ))
              ) : (
                <div className="mu-records-empty">
                  {query
                    ? "没有匹配的智能体，试试其他关键词。"
                    : filter === "archived"
                      ? "没有已归档的智能体。"
                      : "这里还没有配置，创建一个开始吧。"}
                </div>
              );
            })()
          )}
        </SettingsRecords>
      )}
      <Dialog
        open={discard}
        onOpenChange={setDiscard}
        title="保留这次修改？"
        description="你还有未保存的配置，可以保存后返回，或者继续编辑。"
        size="compact"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDiscard(false)}>
              继续编辑
            </Button>
            <Button
              onClick={() => {
                setDiscard(false);
                setEditing(undefined);
                setError("");
              }}
            >
              放弃修改
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() => void save(true)}
            >
              保存并返回
            </Button>
          </>
        }
      >
        <p className="mu-editor-hint">已有会话始终保留启动时的配置。</p>
      </Dialog>
      <Dialog
        open={!!operation}
        onOpenChange={(open) => {
          if (!open) setOperation(undefined);
        }}
        title={
          operation === "reset"
            ? "移除项目覆盖？"
            : profile?.archived
              ? "恢复智能体？"
              : "归档智能体？"
        }
        description={
          operation === "reset"
            ? "恢复使用个人配置，已有会话不受影响。"
            : profile?.archived
              ? "恢复后可以在新会话中选择。"
              : "归档后不再出现在新会话选择中，已有会话保留配置。"
        }
        size="compact"
        footer={
          <>
            <Button onClick={() => setOperation(undefined)}>取消</Button>
            <Button
              data-tone={
                operation === "reset"
                  ? "danger"
                  : profile?.archived
                    ? undefined
                    : "warning"
              }
              variant="primary"
              loading={busy}
              onClick={() => operation && void mutate(operation)}
            >
              确认
            </Button>
          </>
        }
      >
        <p className="mu-editor-hint">此操作可以在设置中撤销。</p>
      </Dialog>
    </UiProvider>
  );
}
mountPlugin(<AgentSettings />);
