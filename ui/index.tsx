import { useCallback, useEffect, useState } from "react";
import { Button, DialogNotice, Input, UiProvider } from "@pal/ui";
import {
  SettingsPage,
  SettingsPanel,
  FormItem,
  FieldRow,
} from "@pal/ui/settings";
import {
  frontend,
  mountPlugin,
  usePluginSnapshot,
} from "@pal/plugin-sdk/react";
import "@pal/ui/styles.css";
import "./pets.css";

interface Pet {
  id: string;
  name: string;
  description: string;
  version: 1 | 2 | 3;
}
interface PetSnapshot {
  pets: Pet[];
  selectedId: string | null;
  enabled: boolean;
  error?: string;
}

function PetSettings() {
  const { snapshot, error } = usePluginSnapshot();
  const [data, setData] = useState<PetSnapshot>();
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const zh = (snapshot?.locale || "zh-CN").startsWith("zh");
  const t = (cn: string, en: string) => (zh ? cn : en);
  const run = useCallback(async (action: string, value?: string) => {
    setBusy(true);
    setActionError("");
    try {
      const result = await frontend().settings.commands!.execute<PetSnapshot>(
        `pal.pets.${action}`,
        action === "import"
          ? { source: value }
          : value === undefined
            ? {}
            : { id: value },
      );
      setData(result);
      if (action === "import") setSource("");
    } catch (cause) {
      const text = "操作未完成，请检查宠物资源后重试。";
      setActionError(text);
      await frontend()
        .toast.show({ text, level: "error" })
        .catch(() => {});
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void frontend()
      .ready()
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (snapshot) void run("snapshot");
  }, [snapshot, run]);
  const browse = async () => {
    setBusy(true);
    setActionError("");
    try {
      const path = await frontend().settings.pickFile();
      if (path) {
        setSource(path);
      }
    } catch (cause) {
      const text = t(
        "无法选择文件，请重试。",
        "Unable to choose a file. Please retry.",
      );
      setActionError(text);
      await frontend()
        .toast.show({ text, level: "error" })
        .catch(() => {});
    } finally {
      setBusy(false);
    }
  };
  return (
    <UiProvider
      theme={snapshot?.theme?.mode ?? "system"}
      locale={zh ? "zh-CN" : "en"}
      className="pets-settings mu-settings-codex"
    >
      <SettingsPage
        title={t("桌面宠物", "Desktop pets")}
        description={t(
          "导入 Codex 宠物或按状态制作的动画宠物，让它在桌面陪伴你的工作。",
          "Import a Codex pet or a state-based animated pet for your desktop.",
        )}
      >
        {(error || actionError || data?.error) && (
          <DialogNotice tone="error">
            {error
              ? t(
                  "无法连接插件，请重试。",
                  "Unable to connect to the plugin. Please retry.",
                )
              : actionError || data?.error}
          </DialogNotice>
        )}
        <SettingsPanel title={t("导入", "Import")} variant="preferences">
          <form
            className="pets-import"
            onSubmit={(event) => {
              event.preventDefault();
              if (source.trim() && !busy) void run("import", source.trim());
            }}
          >
            <FormItem
              variant="inline"
              className="settings-path-row"
              label={t("宠物资源", "Pet source")}
              description={t(
                "支持动画清单、Codex 宠物清单、精灵图、本地路径与安装链接。",
                "Accepts animation manifests, Codex manifests, spritesheets, local paths and install links.",
              )}
            >
              <FieldRow>
                <Input
                  label={t("宠物资源", "Pet source")}
                  hideLabel
                  placeholder={t(
                    "链接或本地文件路径",
                    "URL or local file path",
                  )}
                  value={source}
                  onChange={setSource}
                  disabled={busy}
                />
                <Button
                  variant="outline"
                  type="button"
                  disabled={busy}
                  onClick={() => void browse()}
                >
                  {t("浏览", "Browse")}
                </Button>
              </FieldRow>
            </FormItem>
            <div className="pets-actions">
              <Button type="submit" disabled={busy || !source.trim()}>
                {busy ? t("处理中…", "Working…") : t("导入宠物", "Import pet")}
              </Button>
            </div>
          </form>
        </SettingsPanel>
        {!data && !busy && !actionError && (
          <DialogNotice>
            {t("正在连接插件…", "Connecting to plugin…")}
          </DialogNotice>
        )}
        {data && (
          <section
            className="pets-library"
            aria-label={t("我的宠物", "My pets")}
          >
            <header>
              <h2>{t("我的宠物", "My pets")}</h2>
              {data.enabled && (
                <Button
                  variant="outline"
                  size="small"
                  disabled={busy}
                  onClick={() => void run("hide")}
                >
                  {t("隐藏桌面宠物", "Hide desktop pet")}
                </Button>
              )}
            </header>
            {!data.pets.length && (
              <p className="pets-empty">
                {t(
                  "还没有宠物。导入动画宠物包或 Codex 宠物资源即可开始。",
                  "No pets yet. Import an animated pet package or Codex pet assets to get started.",
                )}
              </p>
            )}
            <ul>
              {data.pets.map((pet) => (
                <li key={pet.id}>
                  <div className="pets-details">
                    <h3>
                      {pet.name}
                      <span>
                        {pet.version === 3
                          ? t("动画", "Animated")
                          : `v${pet.version}`}
                      </span>
                    </h3>
                    {pet.description && <p>{pet.description}</p>}
                    {data.enabled && data.selectedId === pet.id && (
                      <p className="pets-active">
                        {t("正在桌面显示", "Visible on desktop")}
                      </p>
                    )}
                  </div>
                  <div className="pets-actions">
                    <Button
                      variant="outline"
                      size="small"
                      disabled={
                        busy || (data.enabled && data.selectedId === pet.id)
                      }
                      onClick={() => void run("select", pet.id)}
                    >
                      {t("显示", "Show")}
                    </Button>
                    <Button
                      variant="quiet"
                      size="small"
                      disabled={busy}
                      onClick={() => void run("remove", pet.id)}
                    >
                      {t("移除", "Remove")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            {!!data.pets.length && (
              <p className="pets-help">
                {t(
                  "拖动宠物调整位置，单击互动，右键隐藏。任务运行和等待时会切换动作。",
                  "Drag to reposition, click to interact, and right-click to hide. Animations respond to running and waiting tasks.",
                )}
              </p>
            )}
          </section>
        )}
      </SettingsPage>
    </UiProvider>
  );
}

mountPlugin(<PetSettings />);
