import { useEffect, useRef, useState } from "react";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import { agentText, agentErrorMessage } from "../src/localization.ts";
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
  reasoningEffortLabel,
  selectAgentModel,
} from "../src/model-selection.ts";
import { pruneReportsTo } from "../shared/organization.ts";
import { TeamOrganization } from "./TeamOrganization.tsx";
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
  bot: "Assistant",
  code: "Code",
  compass: "Explore",
  book: "Research",
  sparkles: "Creative",
  users: "Team",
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
const messageOf = (error: unknown, locale: string) =>
  agentErrorMessage(error, locale);

function AgentSettings() {
  const { snapshot, error: bridgeError } = usePluginSnapshot();
  const locale = snapshot?.locale ?? "en";
  const t = (english: string, chinese?: string) =>
    agentText(locale, english, chinese);
  const [state, setState] = useState<State>();
  const [editing, setEditing] = useState<Editing>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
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
      `yomni.agents.settings.${command}`,
      input,
    )) as unknown as State;
  async function load() {
    setLoading(true);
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
            setNotice(t("Restored unsaved changes"));
          }
        } catch {
          /* Ignore an obsolete or incomplete local draft. */
        }
      }
    } catch (e) {
      setError(messageOf(e, locale));
    } finally {
      setLoading(false);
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
      setError(
        t(
          "Could not retain the draft. Save your changes before closing settings.",
        ),
      );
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
          ? t(
              "Coordinate team members to complete the task. Use agent_roles to inspect members and agent_spawn to assign scoped tasks. Verify reports before delivery.",
            )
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
      setError(t("Enter a name and instructions before saving."));
      return;
    }
    if (editing.profile.kind === "team" && !editing.profile.members.length) {
      setError(t("Choose at least one team member."));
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
      setNotice(t("Saved. Applies to new conversations."));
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
      setNotice(
        kind === "copy" ? t("Created a copy") : t("Configuration updated"),
      );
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
      tools.push({
        value: id,
        label: t("Unavailable tool (remove or enable it)"),
      });
  const memberOptions = (state?.rows ?? [])
    .filter((row) => row.kind === "agent" && !row.archived)
    .map((row) => ({
      value: row.id,
      label: row.name,
      description: row.description,
    }));
  const members = [...memberOptions];
  for (const id of profile?.members ?? [])
    if (!members.some((row) => row.value === id))
      members.push({
        value: id,
        label: t("Unavailable member (remove or restore it)"),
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
      {t(error || "Settings connection interrupted. Reopen settings.")}
      {!editing && (
        <Button variant="ghost" onClick={() => void load()} disabled={busy}>
          {t("Retry")}
        </Button>
      )}
    </DialogNotice>
  );
  return (
    <UiProvider
      theme={snapshot?.theme?.mode ?? "system"}
      accent={snapshot?.theme?.accent}
      density="compact"
      className="agent-settings-ui yomni-settings-codex"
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
          .map(([key, value]) => [`--yomni-${key}`, value]),
      )}
    >
      {editing && profile ? (
        <SettingsRecordEditor
          disabled={busy}
          title={
            profile.name ||
            (profile.kind === "team" ? t("New team") : t("New agent"))
          }
          subtitle={
            editing.scope === "project"
              ? t("Project configuration")
              : t("Personal configuration, available in all projects")
          }
          icon={<Avatar profile={profile} />}
          backLabel={t("Agents and teams")}
          onBack={back}
          actions={
            !editing.isNew && (
              <>
                <Tooltip content={t("Copy configuration")}>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("Copy configuration")}
                    disabled={busy || dirty}
                    onClick={() => void mutate("copy")}
                  >
                    <Copy size={15} />
                  </Button>
                </Tooltip>
                <Tooltip
                  content={
                    profile.archived ? t("Restore agent") : t("Archive agent")
                  }
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={
                      profile.archived ? t("Restore agent") : t("Archive agent")
                    }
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
                {dirty
                  ? t("Unsaved changes")
                  : t(notice || "Changes apply to new conversations")}
              </span>
              <div>
                <Button variant="ghost" onClick={back} disabled={busy}>
                  {t("Cancel")}
                </Button>
                <Button
                  variant="primary"
                  disabled={!dirty || busy || !selectionAvailable}
                  loading={busy}
                  onClick={() => void save()}
                >
                  {t("Save changes")}
                </Button>
              </div>
            </>
          }
        >
          {errorNotice}
          <SettingsEditorSection
            title={t("Basic information")}
            help={t("Give it a clear identity so you know whom to ask.")}
          >
            <div
              className="yomni-editor-icon-choices"
              role="group"
              aria-label={t("Agent icon")}
            >
              {Object.entries(icons).map(([key, Icon]) => (
                <Tooltip
                  key={key}
                  content={t(iconNames[key as keyof typeof icons])}
                >
                  <Button
                    variant="outline"
                    aria-label={`${t("Icon")}: ${t(iconNames[key as keyof typeof icons])}`}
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
              label={t("Name")}
              value={profile.name}
              placeholder={
                profile.kind === "team"
                  ? t("For example: Product engineering team")
                  : t("For example: Code reviewer")
              }
              maxLength={120}
              onChange={(name) => patch({ name })}
            />
            <Input
              label={t("Description")}
              value={profile.description}
              placeholder={t("Describe what it does well")}
              maxLength={2000}
              onChange={(description) => patch({ description })}
            />
          </SettingsEditorSection>
          <SettingsEditorSection
            title={t("Instructions")}
            help={
              profile.kind === "team"
                ? t(
                    "Define the coordinator role, responsibilities and delivery requirements.",
                  )
                : t("Define responsibilities, steps and output requirements.")
            }
          >
            <Textarea
              label={t("Instructions")}
              hideLabel
              value={profile.prompt}
              maxLength={32000}
              rows={8}
              spellCheck={false}
              placeholder={t(
                "Describe how this agent works and the rules it should follow…",
              )}
              onChange={(e) => patch({ prompt: e.target.value })}
            />
            <p className="yomni-editor-hint">
              {profile.prompt.length.toLocaleString()}
              {t(
                "/ 32,000 characters. Project rules and host permissions still apply.",
              )}
            </p>
          </SettingsEditorSection>
          <SettingsEditorSection
            title={t("Model and tools", "模型与工具")}
            help={t(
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
              label={t("Tool scope")}
              value={
                profile.tools === "inherit"
                  ? "inherit"
                  : Array.isArray(profile.tools)
                    ? "custom"
                    : "read"
              }
              options={[
                { value: "read", label: t("Read-only tools") },
                { value: "inherit", label: t("Inherit available tools") },
                { value: "custom", label: t("Custom tools") },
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
                label={t("Allowed tools")}
                placeholder={t("Search and select tools")}
                value={profile.tools}
                options={tools}
                onValueChange={(tools) => patch({ tools })}
              />
            )}
            <p className="yomni-editor-hint">
              {t(
                "Tool scope limits capabilities without bypassing approval. Only host-run API models are supported.",
              )}
            </p>
          </SettingsEditorSection>
          {profile.kind === "team" && (
            <SettingsEditorSection
              title={t("Team members")}
              help={t(
                "The coordinator assigns scoped tasks using member configurations.",
              )}
            >
              <MultiSelect
                label={t("Select members")}
                placeholder={t("Search agents")}
                value={profile.members}
                options={members}
                onValueChange={(members) => {
                  const reportsTo = pruneReportsTo(
                    members,
                    profile.reportsTo ?? [],
                  );
                  patch({
                    members,
                    reportsTo: reportsTo.length ? reportsTo : undefined,
                  });
                }}
              />
              <p className="yomni-editor-hint">
                {t(
                  "Up to four child tasks run at once. Members share the project directory; define file ownership in their instructions.",
                )}
              </p>
            </SettingsEditorSection>
          )}
          {profile.kind === "team" && (
            <TeamOrganization
              name={profile.name || t("New team")}
              members={profile.members}
              memberOptions={memberOptions}
              reportsTo={profile.reportsTo}
              locale={locale}
              disabled={busy}
              onChange={(reportsTo) =>
                patch({ reportsTo: reportsTo.length ? reportsTo : undefined })
              }
            />
          )}
          <SettingsEditorSection
            title={t("Execution limits")}
            help={t(
              "Leave blank for no cumulative limits. Optional limits apply to steps, duration or total input and output tokens across turns. Configuration is fixed when a conversation starts.",
            )}
          >
            <div className="yomni-editor-three-columns">
              <Input
                label={t("Maximum steps")}
                type="number"
                min={1}
                step={1}
                value={profile.limits?.maxSteps ?? ""}
                placeholder={t("Default")}
                onChange={(v) => updateLimit("maxSteps", v)}
              />
              <Input
                label={t("Maximum duration (seconds)")}
                type="number"
                min={1}
                step={1}
                value={
                  profile.limits?.maxDurationMs === undefined
                    ? ""
                    : profile.limits.maxDurationMs / 1000
                }
                placeholder={t("Default")}
                onChange={(v) => updateLimit("maxDurationMs", v, 1000)}
              />
              <Input
                label={t("Token limit")}
                type="number"
                min={1}
                step={1}
                value={profile.limits?.maxTokens ?? ""}
                placeholder={t("Default")}
                onChange={(v) => updateLimit("maxTokens", v)}
              />
            </div>
          </SettingsEditorSection>
          <SettingsEditorSection
            title={t("Configuration scope")}
            help={t(
              "Project overrides affect this project only. Other projects use the personal configuration.",
            )}
          >
            <div className="yomni-editor-note">
              <Folder size={15} />
              {editing.scope === "project"
                ? t("Project override")
                : t("Personal configuration")}
              {profile.archived && t(", archived")}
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
                    ? t("Create project override")
                    : t("Remove project override")}
                </Button>
                {dirty && (
                  <p className="yomni-editor-hint">
                    {t("Save changes before changing the scope.")}
                  </p>
                )}
              </div>
            )}
          </SettingsEditorSection>
        </SettingsRecordEditor>
      ) : (
        <SettingsRecords
          title={t("Agents and teams")}
          actions={
            <>
              <Tooltip content={t("Refresh list")}>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("Refresh list")}
                  aria-busy={loading || undefined}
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
                {t("New team")}
              </Button>
              <Button
                variant="primary"
                disabled={!state || busy}
                onClick={() => create("agent")}
              >
                <Plus size={15} />
                {t("New agent")}
              </Button>
            </>
          }
          toolbar={
            <>
              <Input
                label={t("Search agents")}
                hideLabel
                placeholder={t("Search names or descriptions")}
                leftIcon={<Search size={15} />}
                value={query}
                onChange={setQuery}
              />
              <Tabs
                variant="quiet"
                value={filter}
                onValueChange={(value) => setFilter(value as typeof filter)}
              >
                <TabsList aria-label={t("Filter agents")}>
                  {[
                    ["all", t("All")],
                    ["agent", t("Agent")],
                    ["team", t("Team")],
                    ["archived", t("Archived")],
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
            <p className="yomni-editor-hint" role="status">
              <Check size={12} /> {t(notice)}
            </p>
          )}
          {!state ? (
            <div className="yomni-records-empty" role="status">
              {busy ? t("Loading agents…") : t("Could not load agents. Retry.")}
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
                    metadata={`${row.kind === "team" ? `${row.members.length} ${t("members")}` : t("Agent")} · ${row.scope === "project" ? t("Current project") : t("Personal")}`}
                    onOpen={() => edit(row)}
                  />
                ))
              ) : (
                <div className="yomni-records-empty">
                  {query
                    ? t("No matching agents. Try another search.")
                    : filter === "archived"
                      ? t("No archived agents.")
                      : t("Create a configuration to get started.")}
                </div>
              );
            })()
          )}
        </SettingsRecords>
      )}
      <Dialog
        open={discard}
        onOpenChange={setDiscard}
        title={t("Keep these changes?")}
        description={t(
          "You have unsaved changes. Save before returning or continue editing.",
        )}
        size="compact"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDiscard(false)}>
              {t("Continue editing")}
            </Button>
            <Button
              onClick={() => {
                setDiscard(false);
                setEditing(undefined);
                setError("");
              }}
            >
              {t("Discard changes")}
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() => void save(true)}
            >
              {t("Save and return")}
            </Button>
          </>
        }
      >
        <p className="yomni-editor-hint">
          {t("Existing conversations keep their original configuration.")}
        </p>
      </Dialog>
      <Dialog
        open={!!operation}
        onOpenChange={(open) => {
          if (!open) setOperation(undefined);
        }}
        title={
          operation === "reset"
            ? t("Remove project override?")
            : profile?.archived
              ? t("Restore agent?")
              : t("Archive agent?")
        }
        description={
          operation === "reset"
            ? t(
                "Use the personal configuration again. Existing conversations are unaffected.",
              )
            : profile?.archived
              ? t("Restored agents are available in new conversations.")
              : t(
                  "Archived agents are hidden from new conversation choices. Existing conversations retain their configuration.",
                )
        }
        size="compact"
        footer={
          <>
            <Button onClick={() => setOperation(undefined)}>
              {t("Cancel")}
            </Button>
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
              {t("Confirm")}
            </Button>
          </>
        }
      >
        <p className="yomni-editor-hint">
          {t("You can undo this action in settings.")}
        </p>
      </Dialog>
    </UiProvider>
  );
}
mountPlugin(<AgentSettings />);
