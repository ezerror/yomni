import React, { useEffect, useRef, useState } from "react";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import { yomni } from "@yomni/plugin-sdk";
import { Button, ToggleRow, Textarea, UiProvider } from "@yomni/ui";
import "@yomni/ui/styles.css";
import "./model-comparison.css";

interface Result {
  model: string;
  profile: string;
  status: string;
  sessionId?: string;
  runId?: string;
  text?: string;
}
interface Data {
  options: { key: string; model: string; profile: string }[];
  results: { id: string; prompt: string; commit: string; members: Result[] }[];
}
function ComparisonPanel() {
  const { snapshot, error: loadError } = usePluginSnapshot();
  const [data, setData] = useState<Data>();
  const [prompt, setPrompt] = useState("");
  const [selected, select] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [newComparison, setNewComparison] = useState(false);
  const [problem, setProblem] = useState<"start" | "open">();
  const request = useRef<string | undefined>(undefined);
  const zh = snapshot?.locale.startsWith("zh") ?? false;
  const t = (en: string, cn: string) => (zh ? cn : en);
  useEffect(() => {
    if (snapshot?.view.data) setData(snapshot.view.data as Data);
  }, [snapshot]);
  const pending = data?.results.some((batch) =>
    batch.members.some((member) =>
      ["running", "starting"].includes(member.status),
    ),
  );
  useEffect(() => {
    if (!pending || snapshot?.visible === false) return;
    let live = true;
    const timer = setInterval(
      () =>
        void yomni
          .snapshot()
          .then((value) => {
            if (live) setData(value.view.data as Data);
          })
          .catch(() => {}),
      2000,
    );
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [pending, snapshot?.visible]);
  async function start(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !prompt.trim() || selected.length < 2) return;
    setBusy(true);
    setProblem(undefined);
    try {
      request.current ??= crypto.randomUUID();
      await yomni.command.execute("yomni.project-actions.start-comparison", {
        id: request.current,
        prompt,
        models: selected,
      });
      const next = await yomni.snapshot();
      setData(next.view.data as Data);
      setPrompt("");
      setNewComparison(false);
      request.current = undefined;
    } catch {
      setProblem("start");
    } finally {
      setBusy(false);
    }
  }
  async function open(
    member: Result,
    kind: "conversation" | "diff" | "preview",
  ) {
    if (!member.sessionId) return;
    setProblem(undefined);
    try {
      if (kind === "conversation")
        await yomni.openConversation(member.sessionId);
      else
        await yomni.command.execute(
          "yomni.project-actions.open-comparison-result",
          { sessionId: member.sessionId, view: kind },
        );
    } catch {
      setProblem("open");
    }
  }
  const names: Record<string, string> = {
    starting: t("Starting", "正在启动"),
    running: t("Running", "运行中"),
    completed: t("Completed", "已完成"),
    failed: t("Failed", "失败"),
    interrupted: t("Interrupted", "已中断"),
    cancelled: t("Cancelled", "已取消"),
    unknown: t("Check conversation", "查看会话"),
  };
  return (
    <UiProvider
      theme={snapshot?.theme?.mode ?? "system"}
      accent={snapshot?.theme?.accent}
      density="compact"
      locale={zh ? "zh-CN" : "en"}
      style={Object.fromEntries(
        Object.entries(snapshot?.theme?.colors ?? {}).map(([k, v]) => [
          "--yomni-" + k,
          v,
        ]),
      )}
    >
      <main className="model-comparison">
        {data && (
          <>
            {data.results.length > 0 && (
              <Button
                className="comparison-new"
                variant="ghost"
                onClick={() => setNewComparison((on) => !on)}
              >
                {newComparison
                  ? t("Close form", "收起表单")
                  : t("New comparison", "新建对比")}
              </Button>
            )}
            {(data.results.length === 0 || newComparison) && (
              <form onSubmit={(event) => void start(event)}>
                <Textarea
                  label={t("Task", "任务")}
                  value={prompt}
                  onChange={(e) => {
                    request.current = undefined;
                    setPrompt(e.target.value);
                  }}
                  rows={3}
                  required
                />
                <fieldset>
                  <legend>{t("Models", "模型")}</legend>
                  {data.options.map((option) => (
                    <ToggleRow
                      key={option.key}
                      checked={selected.includes(option.key)}
                      label={option.profile + " · " + option.model}
                      onCheckedChange={(on) => {
                        request.current = undefined;
                        select((values) =>
                          on
                            ? [...values, option.key]
                            : values.filter((value) => value !== option.key),
                        );
                      }}
                    />
                  ))}
                  {data.options.length < 2 && (
                    <p>
                      {t(
                        "Enable at least two chat models in Settings to compare them.",
                        "请在设置中启用至少两个对话模型。",
                      )}
                    </p>
                  )}
                </fieldset>
                <Button
                  type="submit"
                  disabled={busy || !prompt.trim() || selected.length < 2}
                >
                  {t("Run comparison", "开始对比")}
                </Button>
              </form>
            )}
            {data.results.map((batch) => (
              <section key={batch.id}>
                <h2>{batch.prompt}</h2>
                <code>{batch.commit.slice(0, 10)}</code>
                <div className="comparison-members">
                  {batch.members.map((member) => (
                    <article
                      key={JSON.stringify([member.profile, member.model])}
                    >
                      <header>
                        <strong>{member.model}</strong>
                        <span>{names[member.status]}</span>
                      </header>
                      <small>{member.profile}</small>
                      {member.text && <p>{member.text}</p>}
                      <footer>
                        {member.sessionId && (
                          <Button
                            variant="ghost"
                            onClick={() => void open(member, "conversation")}
                          >
                            {t("Conversation", "会话")}
                          </Button>
                        )}
                        {member.runId && member.status !== "running" && (
                          <>
                            <Button
                              variant="ghost"
                              onClick={() => void open(member, "diff")}
                            >
                              {t("Diff", "差异")}
                            </Button>
                            <Button
                              variant="ghost"
                              onClick={() => void open(member, "preview")}
                            >
                              {t("Preview", "预览")}
                            </Button>
                          </>
                        )}
                      </footer>
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </>
        )}
        {(loadError || problem) && (
          <p role="alert">
            {problem === "open"
              ? t(
                  "Open the result conversation and retry from its changes card.",
                  "请打开结果会话，通过改动卡片重试。",
                )
              : t(
                  "Check the selected models, worktree location and plugin permissions, then try again.",
                  "请检查模型配置、工作树位置和插件权限，然后重试。",
                )}
          </p>
        )}
      </main>
    </UiProvider>
  );
}
mountPlugin(<ComparisonPanel />);
