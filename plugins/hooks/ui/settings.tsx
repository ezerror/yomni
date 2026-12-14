import { SettingsStepper } from "@yomni/ui/settings";
import { Dialog } from "@yomni/ui/dialog";
import { Tooltip } from "@yomni/ui/tooltip";
import { SettingsEntry } from "@yomni/ui/settings";
import { Workflow, Pencil, Trash2 } from "@yomni/ui/icons";
import { useEffect, useRef, useState } from "react";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import { yomni } from "@yomni/plugin-sdk";
import {
  Button,
  UiProvider,
  Input,
  Select,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
  DialogNotice,
} from "@yomni/ui";
import {
  SettingsPage,
  SettingsPanel,
  SettingsToolbar,
  SettingsEmptyState,
  SettingsDisclosure,
  Form,
  FormItem,
} from "@yomni/ui/settings";
import "@yomni/ui/styles.css";
import "./settings.css";

type Event =
  | "beforePrompt"
  | "beforeTool"
  | "afterTool"
  | "sessionCreated"
  | "runFinished";
interface Rule {
  id: string;
  name: string;
  event: Event;
  command: string;
  enabled: boolean;
  timeoutMs: number;
  toolPattern?: string;
}
interface State {
  revision: number;
  rules: Rule[];
  inherited: Rule[];
  projectId: string | null;
  records: {
    at: string;
    name: string;
    event: Event;
    outcome: "passed" | "warned" | "blocked" | "failed";
    durationMs: number;
  }[];
}
const events: Event[] = [
  "beforePrompt",
  "beforeTool",
  "afterTool",
  "sessionCreated",
  "runFinished",
];
const label: Record<Event, string> = {
  beforePrompt: "发送消息前",
  beforeTool: "工具调用前",
  afterTool: "工具结果后",
  sessionCreated: "创建会话后",
  runFinished: "运行结束后",
};
const fresh = (): Rule => ({
  id: crypto.randomUUID(),
  name: "新钩子",
  event: "beforePrompt",
  command: "",
  enabled: true,
  timeoutMs: 10000,
});

function HookSettings() {
  useEffect(() => {
    void yomni.ready().catch(() => {});
  }, []);
  const { snapshot, error: snapshotError } = usePluginSnapshot();
  const projectId = (
    snapshot?.view.data as { projectId?: string | null } | undefined
  )?.projectId;
  const zh = snapshot?.locale.startsWith("zh") ?? true;
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [scope, setScope] = useState<"global" | "project">("global");
  const [state, setState] = useState<State>();
  const [rule, edit] = useState<Rule | null>(null),
    [deleting, remove] = useState<Rule | null>(null);
  const patch = (values: Partial<Rule>) =>
    edit((current) => (current ? { ...current, ...values } : null));
  const [rules, setRules] = useState<Rule[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const loadVersion = useRef(0);
  const dirty =
    !!state && JSON.stringify(state.rules) !== JSON.stringify(rules);
  const projectChanged =
    scope === "project" && !!state && state.projectId !== (projectId ?? null);
  const failure = (cause: unknown) =>
    String(cause).includes("revision") || String(cause).includes("其他窗口")
      ? t(
          "规则已在其他窗口修改，请重新加载。",
          "Rules changed in another window. Reload them.",
        )
      : t(
          "操作失败，请检查规则内容或插件权限后重试。",
          "Action failed. Check the rules and plugin permissions, then retry.",
        );

  async function load(nextScope: "global" | "project") {
    const version = ++loadVersion.current;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const next = await yomni.command.execute<State>("yomni.hooks.read", {
        scope: nextScope,
      });
      if (version !== loadVersion.current) return;
      setState(next);
      setRules(next.rules);
      setScope(nextScope);
    } catch (cause) {
      if (version === loadVersion.current) setError(failure(cause));
    } finally {
      if (version === loadVersion.current) setBusy(false);
    }
  }
  useEffect(() => {
    if (!snapshot) return;
    if (scope === "global" && state) return;
    if (projectChanged && dirty) {
      setError(
        t("项目已切换，请重新加载规则。", "Project changed. Reload the rules."),
      );
      setBusy(false);
      return;
    }
    void load(scope === "project" && !projectId ? "global" : scope);
    return () => {
      loadVersion.current++;
    };
  }, [!!snapshot, projectId]);

  async function save() {
    if (!state || busy || projectChanged) return;
    setBusy(true);
    setError("");
    try {
      const next = await yomni.command.execute<State>("yomni.hooks.save", {
        scope,
        revision: state.revision,
        rules,
      });
      setState(next);
      setRules(next.rules);
      setMessage(t("已保存，下一次事件生效", "Saved for the next event"));
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setBusy(false);
    }
  }
  function change(index: number, patch: Partial<Rule>) {
    setRules((old) =>
      old.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)),
    );
  }
  function selectScope(next: "global" | "project") {
    if (next === scope || busy) return;
    if (dirty) {
      setError(
        t(
          "请先保存，或点“重新加载”放弃修改。",
          "Save first, or choose Reload to discard changes.",
        ),
      );
      return;
    }
    void load(next);
  }

  return (
    <UiProvider
      density="compact"
      theme={snapshot?.theme?.mode ?? "system"}
      locale={zh ? "zh-CN" : "en"}
      className="hooks-settings-ui yomni-settings-codex"
    >
      <SettingsPage
        title={t("Hooks", "Hooks")}
        actions={
          <>
            <Button
              variant="primary"
              onClick={() =>
                edit({ ...fresh(), name: t("新钩子", "New hook") })
              }
              disabled={busy || !state || rules.length >= 64}
            >
              {t("添加规则", "Add rule")}
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                void load(scope === "project" && !projectId ? "global" : scope)
              }
              disabled={busy || !state}
            >
              {t("重新加载", "Reload")}
            </Button>
            {dirty && (
              <Button
                variant="primary"
                onClick={() => void save()}
                disabled={busy || !dirty || projectChanged}
                loading={busy}
              >
                {t("保存", "Save")}
              </Button>
            )}
          </>
        }
      >
        <SettingsToolbar>
          <Tabs
            variant="quiet"
            value={scope}
            onValueChange={(next) => selectScope(next as "global" | "project")}
          >
            <TabsList aria-label={t("配置范围", "Configuration scope")}>
              <TabsTrigger value="global">{t("全局", "Global")}</TabsTrigger>
              <TabsTrigger value="project" disabled={!projectId}>
                {t("当前项目", "Current project")}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </SettingsToolbar>
        {(error || snapshotError) && (
          <DialogNotice tone="error">
            {error ||
              t(
                "无法加载设置，请重新打开插件设置页。",
                "Cannot load settings. Reopen the plugin settings page.",
              )}
          </DialogNotice>
        )}
        {message && (
          <p className="hooks-hint" role="status">
            {message}
          </p>
        )}
        <fieldset className="hooks-rules" disabled={busy || projectChanged}>
          {rules.length > 0 && (
            <SettingsPanel title={t("规则", "Rules")}>
              {rules.map((item, index) => (
                <SettingsEntry
                  key={item.id}
                  icon={<Workflow size={21} />}
                  title={item.name || t("新钩子", "New hook")}
                  meta={
                    (zh ? label[item.event] : item.event) +
                    " · " +
                    item.timeoutMs +
                    " ms"
                  }
                  onOpen={() => edit(item)}
                  actions={
                    <>
                      <Switch
                        label={item.name || t("启用规则", "Enable rule")}
                        checked={item.enabled}
                        onCheckedChange={(enabled) =>
                          change(index, { enabled })
                        }
                      />
                      <Tooltip content={t("编辑规则", "Edit rule")}>
                        <Button
                          variant="quiet"
                          size="icon"
                          aria-label={t("编辑规则", "Edit rule")}
                          onClick={() => edit(item)}
                        >
                          <Pencil size={15} />
                        </Button>
                      </Tooltip>
                      <Tooltip content={t("删除规则", "Delete rule")}>
                        <Button
                          variant="quiet"
                          size="icon"
                          aria-label={t("删除规则", "Delete rule")}
                          onClick={() => remove(item)}
                        >
                          <Trash2 size={15} />
                        </Button>
                      </Tooltip>
                    </>
                  }
                />
              ))}
            </SettingsPanel>
          )}
        </fieldset>
        <Dialog
          title={t("删除规则？", "Delete rule?")}
          open={!!deleting}
          onOpenChange={(open) => {
            if (!open) remove(null);
          }}
          footer={
            <>
              <Button variant="quiet" onClick={() => remove(null)}>
                {t("取消", "Cancel")}
              </Button>
              <Button
                disabled={busy || projectChanged}
                onClick={() => {
                  setRules((list) =>
                    list.filter((row) => row.id !== deleting?.id),
                  );
                  remove(null);
                }}
              >
                {t("删除规则", "Delete rule")}
              </Button>
            </>
          }
        >
          {deleting?.name}
        </Dialog>
        {rule && (
          <Dialog
            title={
              rules.some((row) => row.id === rule.id)
                ? t("编辑规则", "Edit rule")
                : t("添加规则", "Add rule")
            }
            open
            onOpenChange={(open) => {
              if (!open) edit(null);
            }}
            footer={
              <>
                <Button variant="quiet" onClick={() => edit(null)}>
                  {t("取消", "Cancel")}
                </Button>
                <Button
                  disabled={
                    busy ||
                    projectChanged ||
                    !rule.command.trim() ||
                    !rule.name.trim()
                  }
                  onClick={() => {
                    setRules((list) =>
                      list.some((row) => row.id === rule.id)
                        ? list.map((row) => (row.id === rule.id ? rule : row))
                        : [...list, rule],
                    );
                    edit(null);
                  }}
                >
                  {t("完成", "Done")}
                </Button>
              </>
            }
          >
            <Form>
              <FormItem variant="inline" label={t("启用规则", "Enable rule")}>
                <Switch
                  label={t("启用规则", "Enable rule")}
                  checked={rule.enabled}
                  onCheckedChange={(enabled) => patch({ enabled })}
                />
              </FormItem>
              <FormItem
                variant="inline"
                controlWidth="long"
                label={t("规则名称", "Rule name")}
              >
                <Input
                  label={t("规则名称", "Rule name")}
                  hideLabel
                  value={rule.name}
                  maxLength={120}
                  onChange={(name) => patch({ name })}
                />
              </FormItem>
              <FormItem variant="inline" label={t("事件", "Event")}>
                <Select
                  label={t("事件", "Event")}
                  value={rule.event}
                  options={events.map((value) => ({
                    value,
                    label: zh ? label[value] : value,
                  }))}
                  onValueChange={(value) =>
                    patch({
                      event: value as Event,
                      toolPattern: undefined,
                    })
                  }
                />
              </FormItem>
              {(rule.event === "beforeTool" || rule.event === "afterTool") && (
                <FormItem
                  variant="inline"
                  label={t("工具名匹配", "Tool name pattern")}
                  help={t("* 表示全部工具。", "* matches all tools.")}
                >
                  <Input
                    label={t("工具名匹配", "Tool name pattern")}
                    hideLabel
                    value={rule.toolPattern ?? ""}
                    placeholder="*"
                    onChange={(toolPattern) =>
                      patch({ toolPattern: toolPattern || undefined })
                    }
                  />
                </FormItem>
              )}
              <FormItem
                variant="inline"
                controlWidth="short"
                label={t("超时（毫秒）", "Timeout (ms)")}
              >
                <SettingsStepper
                  label={t("超时（毫秒）", "Timeout (ms)")}
                  min={100}
                  max={30000}
                  value={rule.timeoutMs}
                  onChange={(value) => {
                    if (value && Number.isFinite(Number(value)))
                      patch({ timeoutMs: Number(value) });
                  }}
                />
              </FormItem>
              <FormItem variant="stacked" label={t("命令", "Command")}>
                <Textarea
                  label={t("命令", "Command")}
                  hideLabel
                  className="hooks-command"
                  spellCheck={false}
                  value={rule.command}
                  onChange={(event) => patch({ command: event.target.value })}
                  placeholder={t("输入 shell 命令", "Enter a shell command")}
                />
              </FormItem>
            </Form>
          </Dialog>
        )}
        {!state && !error && !snapshotError && (
          <DialogNotice>{t("正在读取规则…", "Loading rules…")}</DialogNotice>
        )}
        {state && !rules.length && (
          <SettingsEmptyState title={t("暂无规则", "No rules yet")} />
        )}
        <SettingsDisclosure title={t("执行规则", "Execution behavior")}>
          <p className="hooks-hint">
            {t(
              "退出码：0 放行，1 警告，2 及以上阻止前置操作。超时或命令失败也会阻止前置操作。",
              "Exit codes: 0 pass, 1 warn, 2+ deny before events. Timeouts and command errors also deny before events.",
            )}
          </p>
        </SettingsDisclosure>
        {scope === "project" && !!state?.inherited.length && (
          <SettingsPanel
            className="hooks-history"
            title={t("继承的全局规则", "Inherited global rules")}
          >
            {state.inherited.map((rule) => (
              <div className="hooks-entry" key={rule.id}>
                <strong>
                  {rule.enabled ? "●" : "○"} {rule.name}
                </strong>
                <span>{zh ? label[rule.event] : rule.event}</span>
              </div>
            ))}
          </SettingsPanel>
        )}
        {!!state?.records.length && (
          <SettingsPanel
            className="hooks-history"
            title={t("最近执行", "Recent executions")}
          >
            {state.records.map((record, index) => (
              <div className="hooks-entry" key={`${record.at}:${index}`}>
                <div>
                  <strong>{record.name}</strong>
                  <span>{zh ? label[record.event] : record.event}</span>
                </div>
                <span>
                  {new Date(record.at).toLocaleString(zh ? "zh-CN" : "en")}
                </span>
                <span data-outcome={record.outcome}>
                  {zh
                    ? (
                        {
                          passed: "通过",
                          warned: "警告",
                          blocked: "已阻止",
                          failed: "失败",
                        } as const
                      )[record.outcome]
                    : record.outcome}
                </span>
                <span>{record.durationMs} ms</span>
              </div>
            ))}
          </SettingsPanel>
        )}
      </SettingsPage>
    </UiProvider>
  );
}
mountPlugin(<HookSettings />);
