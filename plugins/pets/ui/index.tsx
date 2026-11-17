import { yomni } from "@yomni/plugin-sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  Dialog,
  DialogNotice,
  IconButton,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  UiProvider,
} from "@yomni/ui";
import { X } from "@yomni/ui/icons";
import { SettingsPage } from "@yomni/ui/settings";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import "@yomni/ui/styles.css";
import "./pets.css";

interface Pet {
  id: string;
  name: string;
  description: string;
  version: 1 | 2 | 3;
  builtin?: boolean;
}
interface PetSnapshot {
  pets: Pet[];
  selectedId: string | null;
  enabled: boolean;
  error?: string;
}

type Preview = { kind: "image" | "spritesheet"; src: string };
type PreviewChunk = {
  kind: Preview["kind"];
  mimeType: string;
  chunk: string;
  nextOffset: number | null;
};
const previewCache = new Map<string, Promise<Preview>>();
function loadPreview(id: string, animated = false): Promise<Preview> {
  const cacheKey = `${id}:${animated ? "animated" : "still"}`;
  const cached = previewCache.get(cacheKey);
  if (cached) return cached;
  const loading = (async () => {
    let offset = 0;
    let kind: Preview["kind"] = "image";
    let mimeType = "";
    const chunks: string[] = [];
    for (let count = 0; count < 350; count++) {
      const result = await yomni.command.execute<PreviewChunk>(
        "yomni.pets.preview",
        { id, offset, animated },
      );
      if (
        !result?.chunk ||
        !["image", "spritesheet"].includes(result.kind) ||
        !["image/png", "image/webp"].includes(result.mimeType)
      )
        throw new Error("预览数据无效");
      kind = result.kind;
      mimeType = result.mimeType;
      chunks.push(result.chunk);
      if (result.nextOffset === null)
        return { kind, src: `data:${mimeType};base64,${chunks.join("")}` };
      if (
        !Number.isSafeInteger(result.nextOffset) ||
        result.nextOffset <= offset
      )
        throw new Error("预览数据不完整");
      offset = result.nextOffset;
    }
    throw new Error("预览资源超过大小限制");
  })().catch((error) => {
    previewCache.delete(cacheKey);
    throw error;
  });
  previewCache.set(cacheKey, loading);
  return loading;
}

function PetPreview({
  pet,
  zh,
  animated = false,
}: {
  pet: Pet;
  zh: boolean;
  animated?: boolean;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [failed, setFailed] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const play =
    animated && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => {
    let active = true;
    let requested = false;
    setPreview(undefined);
    setFailed(false);
    const load = () => {
      if (requested) return;
      requested = true;
      void loadPreview(pet.id, play)
        .then((result) => {
          if (active) setPreview(result);
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    };
    const observer =
      wrapper.current && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              if (entries.some((entry) => entry.isIntersecting)) load();
            },
            { rootMargin: "160px" },
          )
        : null;
    if (observer && wrapper.current) observer.observe(wrapper.current);
    else load();
    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [pet.id, play]);
  useEffect(() => {
    if (preview?.kind !== "spritesheet" || !canvas.current) return;
    const image = new Image();
    let timer: ReturnType<typeof setInterval> | undefined;
    image.onload = () => {
      const context = canvas.current?.getContext("2d");
      let frame = 0;
      const draw = () => {
        context?.clearRect(0, 0, 192, 208);
        context?.drawImage(image, frame * 192, 0, 192, 208, 0, 0, 192, 208);
        frame = (frame + 1) % 6;
      };
      draw();
      if (play) timer = setInterval(draw, 150);
    };
    image.onerror = () => setFailed(true);
    image.src = preview.src;
    return () => {
      image.onload = null;
      image.onerror = null;
      if (timer) clearInterval(timer);
    };
  }, [preview, play]);
  return (
    <div
      ref={wrapper}
      className="pets-preview"
      role="img"
      aria-label={zh ? `${pet.name} 预览` : `${pet.name} preview`}
    >
      {!failed && preview?.kind === "image" && (
        <img src={preview.src} alt="" onError={() => setFailed(true)} />
      )}
      {!failed && preview?.kind === "spritesheet" && (
        <canvas ref={canvas} width={192} height={208} />
      )}
      {!preview && !failed && (
        <span className="pets-preview-loading" aria-hidden="true" />
      )}
      {failed && (
        <span className="pets-preview-error">
          {zh ? "预览不可用" : "Preview unavailable"}
        </span>
      )}
    </div>
  );
}

function PetSettings() {
  const { snapshot, error } = usePluginSnapshot();
  const [data, setData] = useState<PetSnapshot>();
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"file" | "address">("file");
  const [fileSource, setFileSource] = useState("");
  const [addressSource, setAddressSource] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const zh = (snapshot?.locale || "zh-CN").startsWith("zh");
  const t = (cn: string, en: string) => (zh ? cn : en);
  const highlighted =
    data?.pets.find((pet) => pet.id === data.selectedId) ??
    data?.pets.find((pet) => pet.builtin) ??
    data?.pets[0];
  const otherPets =
    data?.pets.filter((pet) => pet.id !== highlighted?.id) ?? [];
  const filteredPets = otherPets.filter((pet) =>
    `${pet.name} ${pet.description ?? ""}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  const importSource =
    importMode === "file" ? fileSource : addressSource.trim();
  const selectedFile = fileSource.split(/[\\/]/).pop() || fileSource;
  const run = useCallback(async (action: string, value?: string) => {
    setBusy(true);
    setActionError("");
    try {
      const result = await yomni.command.execute<PetSnapshot>(
        `yomni.pets.${action}`,
        action === "import"
          ? { source: value }
          : value === undefined
            ? {}
            : { id: value },
      );
      setData(result);
      return true;
    } catch (cause) {
      const text =
        cause instanceof Error && cause.message
          ? cause.message
          : "操作未完成，请检查宠物资源后重试。";
      setActionError(text);
      if (action !== "import")
        await yomni.toast.show({ text, level: "error" }).catch(() => {});
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void yomni.ready().catch(() => {});
  }, []);
  useEffect(() => {
    if (snapshot) void run("snapshot");
  }, [snapshot, run]);
  const browse = async () => {
    setBusy(true);
    setActionError("");
    try {
      const path = await yomni.settings.pickFile();
      if (path) setFileSource(path);
    } catch (cause) {
      const text = t(
        "无法选择文件，请重试。",
        "Unable to choose a file. Please retry.",
      );
      setActionError(text);
    } finally {
      setBusy(false);
    }
  };
  const closeImport = () => {
    setImportOpen(false);
    setActionError("");
    setFileSource("");
    setAddressSource("");
    setImportMode("file");
  };
  const install = async () => {
    if (!importSource || busy) return;
    if (await run("import", importSource)) closeImport();
  };
  return (
    <UiProvider
      theme={snapshot?.theme?.mode ?? "system"}
      locale={zh ? "zh-CN" : "en"}
      className="pets-settings yomni-settings-codex"
    >
      <SettingsPage
        title={t("桌面宠物", "Desktop pets")}
        description={t(
          "选择桌面伙伴，预览待机动作，并管理它的显示状态。",
          "Choose a desktop companion, preview its idle animation, and control its visibility.",
        )}
        actions={
          <Button
            variant="outline"
            onClick={() => {
              setActionError("");
              setImportOpen(true);
            }}
          >
            {t("添加宠物", "Add pet")}
          </Button>
        }
      >
        {(error || (!importOpen && actionError) || data?.error) && (
          <DialogNotice tone="error">
            {error
              ? t(
                  "无法连接插件，请重试。",
                  "Unable to connect to the plugin. Please retry.",
                )
              : actionError || data?.error}
          </DialogNotice>
        )}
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
              <div className="pets-library-heading">
                <h2>{t("我的宠物", "My pets")}</h2>
                <span className="pets-library-count">
                  {data.pets.length} {t("只宠物", "pets")}
                </span>
              </div>
            </header>
            {!data.pets.length && (
              <p className="pets-empty">
                {t(
                  "还没有宠物。点击右上角的“添加宠物”开始。",
                  "No pets yet. Use Add pet above to get started.",
                )}
              </p>
            )}
            {highlighted && (
              <div className="pets-current">
                <PetPreview pet={highlighted} zh={zh} animated />
                <div className="pets-current-copy">
                  <span>{t("当前选择", "Selected pet")}</span>
                  <strong>{highlighted.name}</strong>
                  <small className="pets-current-status">
                    <i
                      className={data.enabled ? "is-visible" : ""}
                      aria-hidden="true"
                    />
                    {data.enabled
                      ? t("正在桌面显示", "Visible on desktop")
                      : t("已隐藏", "Hidden")}
                  </small>
                </div>
                <Button
                  variant="outline"
                  size="small"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      data.enabled ? "hide" : "select",
                      data.enabled ? undefined : highlighted.id,
                    )
                  }
                >
                  {data.enabled
                    ? t("隐藏宠物", "Hide pet")
                    : t("显示宠物", "Show pet")}
                </Button>
              </div>
            )}
            {otherPets.length > 0 && (
              <div className="pets-gallery-tools">
                <h3>{t("选择宠物", "Choose a pet")}</h3>
                {otherPets.length > 3 && (
                  <Input
                    label={t("搜索宠物", "Search pets")}
                    hideLabel
                    placeholder={t("搜索宠物", "Search pets")}
                    value={query}
                    onChange={setQuery}
                  />
                )}
              </div>
            )}
            {otherPets.length > 0 && (
              <ul className="pets-gallery">
                {filteredPets.map((pet) => {
                  return (
                    <li key={pet.id}>
                      <Button
                        variant="quiet"
                        className="pets-card-select"
                        aria-label={`${t("选择", "Select")} ${pet.name}`}
                        disabled={busy}
                        onClick={() => void run("select", pet.id)}
                      >
                        <PetPreview pet={pet} zh={zh} />
                        <span className="pets-card-body">
                          <strong>{pet.name}</strong>
                          <small>
                            {pet.builtin
                              ? t("内置", "Built in")
                              : pet.version === 3
                                ? t("动画", "Animated")
                                : `Codex v${pet.version}`}
                          </small>
                        </span>
                      </Button>
                      {!pet.builtin && (
                        <IconButton
                          variant="quiet"
                          size="icon"
                          className="pets-card-remove"
                          disabled={busy}
                          title={`${t("移除", "Remove")} ${pet.name}`}
                          aria-label={`${t("移除", "Remove")} ${pet.name}`}
                          onClick={() => void run("remove", pet.id)}
                        >
                          <X size={14} aria-hidden="true" />
                        </IconButton>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {otherPets.length > 0 && query && filteredPets.length === 0 && (
              <p className="pets-empty">
                {t("没有匹配的宠物", "No matching pets")}
              </p>
            )}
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
      <Dialog
        open={importOpen}
        onOpenChange={(open) => {
          if (!busy) {
            if (open) setImportOpen(true);
            else closeImport();
          }
        }}
        title={t("添加宠物", "Add pet")}
        description={t(
          "安装宠物包后，它会出现在“我的宠物”中。",
          "Install a pet package to add it to My pets.",
        )}
        size="compact"
        footer={
          <>
            <Button variant="outline" disabled={busy} onClick={closeImport}>
              {t("取消", "Cancel")}
            </Button>
            <Button
              disabled={busy || !importSource}
              onClick={() => void install()}
            >
              {busy
                ? t("安装中…", "Installing…")
                : t("安装宠物", "Install pet")}
            </Button>
          </>
        }
      >
        <div className="pets-import-dialog">
          {actionError && (
            <DialogNotice tone="error">{actionError}</DialogNotice>
          )}
          <Tabs
            value={importMode}
            onValueChange={(value) => {
              if (value === "file" || value === "address") {
                setImportMode(value);
                setActionError("");
              }
            }}
            variant="segment"
            tone="neutral"
            size="small"
            stretch
            className="pets-import-tabs"
          >
            <TabsList aria-label={t("添加方式", "Add method")}>
              <TabsTrigger value="file" disabled={busy}>
                {t("宠物包文件", "Package file")}
              </TabsTrigger>
              <TabsTrigger value="address" disabled={busy}>
                {t("链接或路径", "Link or path")}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="file">
              <Button
                variant="outline"
                className="pets-import-file"
                disabled={busy}
                onClick={() => void browse()}
              >
                <strong>
                  {fileSource
                    ? selectedFile
                    : t("选择宠物包", "Choose a pet package")}
                </strong>
                <span>
                  {fileSource
                    ? t("点击更换文件", "Click to choose another file")
                    : t(
                        ".yomnipet、ZIP，或兼容的 Codex 宠物文件",
                        ".yomnipet, ZIP, or a compatible Codex pet file",
                      )}
                </span>
              </Button>
            </TabsContent>
            <TabsContent value="address">
              <Input
                label={t("链接或本地路径", "Link or local path")}
                placeholder={t(
                  "粘贴安装链接或宠物目录路径",
                  "Paste an install link or pet folder path",
                )}
                value={addressSource}
                onChange={setAddressSource}
                disabled={busy}
              />
              <p className="pets-import-hint">
                {t(
                  "兼容 Codex 宠物目录、pet.json 和精灵图。",
                  "Also accepts Codex pet folders, pet.json, and spritesheets.",
                )}
              </p>
            </TabsContent>
          </Tabs>
        </div>
      </Dialog>
    </UiProvider>
  );
}

mountPlugin(<PetSettings />);
