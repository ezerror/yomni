import { useCallback, useEffect, useState } from "react";
import { yomni } from "@yomni/plugin-sdk";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import {
  Button,
  Dialog,
  DialogNotice,
  Input,
  Switch,
  UiProvider,
} from "@yomni/ui";
import {
  FieldRow,
  Form,
  FormItem,
  SettingsEmptyState,
  SettingsPanel,
} from "@yomni/ui/settings";
import type { PiPackageSnapshot, PackageAction } from "../src/package-store";
import "@yomni/ui/styles.css";
import "./settings.css";

function packageLabel(source: string) {
  return /^(npm:|git:|https?:|git@)/.test(source)
    ? source
    : source
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .at(-1) || source;
}

function PiSettings() {
  const { snapshot } = usePluginSnapshot();
  const zh = snapshot?.locale?.startsWith("zh") ?? false;
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [state, setState] = useState<PiPackageSnapshot>();
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<string>();
  const refresh = useCallback(async () => {
    try {
      setState(
        await yomni.command.execute<PiPackageSnapshot>(
          "yomni.pi-agent.packages.read",
          {},
        ),
      );
    } catch {
      setError(
        zh
          ? "无法读取扩展，请重试。"
          : "Could not read extensions. Retry to refresh.",
      );
    }
  }, [zh]);
  useEffect(() => {
    void refresh();
    void yomni.ready();
  }, [refresh]);
  async function mutate(action: PackageAction, target = "") {
    setBusy(true);
    setError("");
    setRemoving(undefined);
    try {
      setState(
        await yomni.command.execute<PiPackageSnapshot>(
          "yomni.pi-agent.packages.mutate",
          { action, source: target },
        ),
      );
      if (action === "install") setSource("");
    } catch {
      await refresh();
      setError(
        t(
          "Could not change this package. Check its source, wait for Pi runs to finish, and retry.",
          "无法调整扩展包，请检查来源并等待 Pi 运行结束后重试。",
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  const locked = busy || !!state?.activeRuns;
  return (
    <UiProvider
      theme={snapshot?.theme?.mode ?? "system"}
      locale={zh ? "zh-CN" : "en"}
      className="pi-settings yomni-settings-codex"
    >
      <main className="yomni-settings-page">
        <SettingsPanel
          title={t("Packages", "扩展包")}
          variant="preferences"
          help={t(
            `Pi ${state?.version ?? "1.5.2"}. Install npm:, git:, or local Pi packages. Standard extension tools, hooks, commands and basic dialogs are supported. Terminal UI is unavailable. Packages run in Yomni's isolated Pi home.`,
            `Pi ${state?.version ?? "1.5.2"}。支持 npm:、git: 或本地 Pi 扩展包，支持原生工具、钩子、命令和基础对话框，不提供终端 UI。扩展包保存在 Yomni 独立的 Pi 目录中。`,
          )}
          actions={
            <FieldRow>
              <Button
                size="small"
                variant="ghost"
                disabled={busy}
                onClick={() => void refresh()}
              >
                {t("Refresh", "刷新")}
              </Button>
              <Button
                size="small"
                variant="outline"
                disabled={
                  locked || !state?.packages.some((item) => item.enabled)
                }
                onClick={() => void mutate("update")}
              >
                {t("Update all", "全部更新")}
              </Button>
            </FieldRow>
          }
        >
          <Form
            onSubmit={(event) => {
              event.preventDefault();
              if (!locked && source.trim())
                void mutate("install", source.trim());
            }}
          >
            <div className="pi-install-row">
              <Input
                label={t("Package source", "扩展包来源")}
                hideLabel
                placeholder="npm:pi-package / git:github.com/user/repo"
                value={source}
                onChange={setSource}
                disabled={locked}
              />
              <Button
                type="submit"
                size="small"
                disabled={locked || !source.trim()}
                loading={busy}
              >
                {t("Install", "安装")}
              </Button>
            </div>
          </Form>
          {error && <DialogNotice tone="error">{error}</DialogNotice>}
          {!!state?.activeRuns && (
            <DialogNotice>
              {t(
                "Wait for active Pi runs to finish before changing packages.",
                "请等待当前 Pi 运行结束后再调整扩展包。",
              )}
            </DialogNotice>
          )}
          {!state ? (
            <DialogNotice>{t("Loading…", "正在加载…")}</DialogNotice>
          ) : !state.packages.length ? (
            <SettingsEmptyState
              title={t("No Pi packages installed", "尚未安装 Pi 扩展包")}
            />
          ) : (
            <Form>
              {state.packages.map((item) => (
                <FormItem
                  key={item.source}
                  label={packageLabel(item.source)}
                  variant="inline"
                  bordered
                  className="pi-package-row"
                >
                  <FieldRow>
                    <Switch
                      label={`${t("Enable", "启用")} ${packageLabel(item.source)}`}
                      checked={item.enabled}
                      disabled={locked}
                      onCheckedChange={(enabled) =>
                        void mutate(enabled ? "enable" : "disable", item.source)
                      }
                    />
                    <Button
                      size="small"
                      variant="ghost"
                      disabled={locked}
                      onClick={() => setRemoving(item.source)}
                    >
                      {t("Remove", "移除")}
                    </Button>
                  </FieldRow>
                </FormItem>
              ))}
            </Form>
          )}
        </SettingsPanel>
      </main>
      <Dialog
        open={removing !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemoving(undefined);
        }}
        title={t("Remove Pi package", "移除 Pi 扩展包")}
        size="compact"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(undefined)}>
              {t("Cancel", "取消")}
            </Button>
            <Button onClick={() => void mutate("remove", removing!)}>
              {t("Remove", "移除")}
            </Button>
          </>
        }
      >
        <p>{removing ? packageLabel(removing) : ""}</p>
      </Dialog>
    </UiProvider>
  );
}
mountPlugin(<PiSettings />);
