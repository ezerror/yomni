import React, { useEffect, useRef, useState } from "react";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import { yomni } from "@yomni/plugin-sdk";
import { Button, Input, ToggleRow, UiProvider } from "@yomni/ui";
import "@yomni/ui/styles.css";
import "./worktree-group-panel.css";

interface Data {
  repositories: { id: string; name: string }[];
  groups: { id: string; branch: string; names: string[]; ready: boolean }[];
}
function WorktreeGroupPanel() {
  const { snapshot, error: loadError } = usePluginSnapshot();
  const [data, setData] = useState<Data>();
  const [branch, setBranch] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const initialized = useRef(false);
  const request = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const t = (en: string, zh: string) =>
    snapshot?.locale.startsWith("zh") ? zh : en;
  useEffect(() => {
    if (!snapshot?.view.data) return;
    const next = snapshot.view.data as Data;
    setData(next);
    if (!initialized.current) {
      setChosen(
        next.repositories.length <= 8 ? next.repositories.map((r) => r.id) : [],
      );
      initialized.current = true;
    }
  }, [snapshot]);
  const start = async (id?: string) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const input = id
        ? { id }
        : {
            id: (request.current ??= crypto.randomUUID()),
            branch,
            repositories: chosen,
          };
      const result = await yomni.command.execute<{ sessionId: string }>(
        "yomni.project-actions.create-worktree-group",
        input,
      );
      const next = await yomni.snapshot();
      setData(next.view.data as Data);
      request.current = undefined;
      setBranch("");
      await yomni.openConversation(result.sessionId);
    } catch {
      setError(true);
      await yomni
        .snapshot()
        .then((value) => setData(value.view.data as Data))
        .catch(() => {});
    } finally {
      setBusy(false);
    }
  };
  return (
    <UiProvider
      locale={snapshot?.locale.startsWith("zh") ? "zh-CN" : "en"}
      theme={snapshot?.theme?.mode ?? "system"}
      density="compact"
      accent={snapshot?.theme?.accent}
      style={Object.fromEntries(
        Object.entries(snapshot?.theme?.colors ?? {}).map(([key, value]) => [
          "--yomni-" + key,
          value,
        ]),
      )}
    >
      <main className="worktree-group-panel">
        {data && (
          <>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void start();
              }}
            >
              <Input
                label={t("New branch", "新分支")}
                value={branch}
                required
                disabled={busy}
                onChange={(value) => {
                  setBranch(value);
                  request.current = undefined;
                }}
              />
              <fieldset disabled={busy}>
                <legend>{t("Repositories", "仓库")}</legend>
                {data.repositories.map((repo) => (
                  <ToggleRow
                    key={repo.id}
                    label={repo.name}
                    checked={chosen.includes(repo.id)}
                    onCheckedChange={(on) => {
                      setChosen((prev) =>
                        on
                          ? [...prev, repo.id]
                          : prev.filter((item) => item !== repo.id),
                      );
                      request.current = undefined;
                    }}
                  />
                ))}
              </fieldset>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !branch.trim() || chosen.length < 2}
              >
                {t("Create conversation", "创建会话")}
              </Button>
            </form>
            {data.groups.map((group) => (
              <section key={group.id}>
                <strong>{group.branch}</strong>
                <span>{group.names.join(" · ")}</span>
                <Button
                  size="small"
                  disabled={busy}
                  onClick={() => void start(group.id)}
                >
                  {group.ready
                    ? t("Open conversation", "打开会话")
                    : t("Retry", "重试")}
                </Button>
              </section>
            ))}
          </>
        )}
        {(error || loadError) && (
          <p role="alert">
            {t(
              "Check that each repository has a commit, the branch name is available, and workspace permissions are enabled. Then retry.",
              "请确认各仓库已有提交、分支名可用，并检查工作区权限后重试。",
            )}
          </p>
        )}
      </main>
    </UiProvider>
  );
}
mountPlugin(<WorktreeGroupPanel />);
