import { useEffect, useRef, useState } from "react";
import { mountPlugin, usePluginSnapshot } from "@anypal/plugin-sdk/react";
import { pal } from "@anypal/plugin-sdk";
import { Button, UiProvider } from "@anypal/ui";
import { SettingsPage } from "@anypal/ui/settings";
import "@anypal/ui/styles.css";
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
    void pal.ready().catch(() => {});
  }, []);
  const { snapshot, error: snapshotError } = usePluginSnapshot();
  const projectId = (
    snapshot?.view.data as { projectId?: string | null } | undefined
  )?.projectId;
  const zh = snapshot?.locale.startsWith("zh") ?? true;
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [scope, setScope] = useState<"global" | "project">("global");
  const [state, setState] = useState<State>();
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
      const next = await pal.command.execute<State>("pal.hooks.read", {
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
      const next = await pal.command.execute<State>("pal.hooks.save", {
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
      theme={snapshot?.theme?.mode ?? "system"}
      locale={zh ? "zh-CN" : "en"}
    >
      <SettingsPage
        className="hooks-page"
        title={t("生命周期钩子", "Lifecycle hooks")}
        description={t(
          "在项目工作区执行命令。事件以 JSON 写入标准输入。",
          "Run commands in the project workspace. Events arrive as JSON on stdin.",
        )}
      >
        <div className="hooks-actions">
          <div className="hooks-scopes">
            <Button
              variant={scope === "global" ? "primary" : "quiet"}
              onClick={() => selectScope("global")}
            >
              {t("全局", "Global")}
            </Button>
            <Button
              variant={scope === "project" ? "primary" : "quiet"}
              disabled={!projectId}
              onClick={() => selectScope("project")}
            >
              {t("当前项目", "Current project")}
            </Button>
          </div>
          <div className="hooks-scopes">
            <Button
              onClick={() => setRules((old) => [...old, fresh()])}
              disabled={busy || rules.length >= 64}
            >
              {t("添加规则", "Add rule")}
            </Button>
            <Button
              variant="quiet"
              onClick={() =>
                void load(scope === "project" && !projectId ? "global" : scope)
              }
              disabled={busy || !state}
            >
              {t("重新加载", "Reload")}
            </Button>
            <Button
              variant="primary"
              onClick={() => void save()}
              disabled={busy || !dirty || projectChanged}
            >
              {t("保存", "Save")}
            </Button>
          </div>
        </div>
        <p className="hooks-hint">
          {t(
            "退出码：0 放行，1 警告，2 及以上阻止前置操作。超时或命令失败也会阻止前置操作。",
            "Exit codes: 0 pass, 1 warn, 2+ deny before events. Timeouts and command errors also deny before events.",
          )}
        </p>
        {(error || snapshotError) && (
          <p className="hooks-error" role="alert">
            {error ||
              t(
                "无法加载设置，请重新打开插件设置页。",
                "Cannot load settings. Reopen the plugin settings page.",
              )}
          </p>
        )}
        {message && <p role="status">{message}</p>}
        {rules.map((rule, index) => (
          <section className="hooks-rule" key={rule.id}>
            <div className="hooks-rule-head">
              <label>
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  onChange={(event) =>
                    change(index, { enabled: event.target.checked })
                  }
                />{" "}
                {t("启用", "Enabled")}
              </label>
              <input
                aria-label={t("规则名称", "Rule name")}
                value={rule.name}
                maxLength={120}
                onChange={(event) =>
                  change(index, { name: event.target.value })
                }
              />
              <Button
                variant="quiet"
                onClick={() =>
                  setRules((old) => old.filter((_, i) => i !== index))
                }
              >
                {t("删除", "Delete")}
              </Button>
            </div>
            <div className="hooks-fields">
              <label>
                {t("事件", "Event")}
                <select
                  value={rule.event}
                  onChange={(event) =>
                    change(index, {
                      event: event.target.value as Event,
                      toolPattern: undefined,
                    })
                  }
                >
                  {events.map((item) => (
                    <option key={item} value={item}>
                      {zh ? label[item] : item}
                    </option>
                  ))}
                </select>
              </label>
              {(rule.event === "beforeTool" || rule.event === "afterTool") && (
                <label>
                  {t(
                    "工具名匹配（* 表示全部）",
                    "Tool name pattern (* for all)",
                  )}
                  <input
                    value={rule.toolPattern ?? ""}
                    placeholder="*"
                    onChange={(event) =>
                      change(index, {
                        toolPattern: event.target.value || undefined,
                      })
                    }
                  />
                </label>
              )}
              <label>
                {t("超时（毫秒）", "Timeout (ms)")}
                <input
                  type="number"
                  min={100}
                  max={30000}
                  value={rule.timeoutMs}
                  onChange={(event) =>
                    change(index, { timeoutMs: Number(event.target.value) })
                  }
                />
              </label>
            </div>
            <label className="hooks-command">
              {t("命令", "Command")}
              <textarea
                spellCheck={false}
                value={rule.command}
                onChange={(event) =>
                  change(index, { command: event.target.value })
                }
                placeholder={t("输入 shell 命令", "Enter a shell command")}
              />
            </label>
          </section>
        ))}
        {!rules.length && (
          <p className="hooks-empty">
            {t(
              "暂无规则。添加规则后保存即可启用。",
              "No rules yet. Add and save a rule to enable it.",
            )}
          </p>
        )}
        {scope === "project" && !!state?.inherited.length && (
          <section className="hooks-inherited">
            <h2>{t("继承的全局规则", "Inherited global rules")}</h2>
            {state.inherited.map((rule) => (
              <p key={rule.id}>
                {rule.enabled ? "●" : "○"} {rule.name} ·{" "}
                {zh ? label[rule.event] : rule.event}
              </p>
            ))}
          </section>
        )}
        {!!state?.records.length && (
          <section className="hooks-inherited">
            <h2>{t("最近执行", "Recent executions")}</h2>
            {state.records.map((record, index) => (
              <p key={`${record.at}:${index}`}>
                {new Date(record.at).toLocaleString()} · {record.name} ·{" "}
                {zh ? label[record.event] : record.event}
                {" · "}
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
                {" · "}
                {record.durationMs} ms
              </p>
            ))}
          </section>
        )}
      </SettingsPage>
    </UiProvider>
  );
}
mountPlugin(<HookSettings />);
