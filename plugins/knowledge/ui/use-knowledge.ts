import { useEffect, useRef, useState } from "react";
import type { WorkbenchApi } from "./host-api.ts";
import type { PluginSurfaceSnapshot } from "@anypal/contracts";
import type { WorkbenchView } from "../src/view.ts";
import type { KnowledgeDocument } from "../src/store.ts";
import { BLOCK_FORMAT_VERSION, validateBlocks } from "../src/blocks.ts";
import type { ImportedText } from "./import-document.ts";
import { documentTitle, documentFilename } from "./document-title.ts";

export type Draft = Pick<
  KnowledgeDocument,
  "id" | "title" | "content" | "version" | "blocks" | "blockFormatVersion"
>;
const asDraft = (document: KnowledgeDocument): Draft => ({
  id: document.id,
  title: documentTitle(document.title),
  content: document.content,
  version: document.version,
  ...(document.blocks
    ? { blocks: document.blocks, blockFormatVersion: BLOCK_FORMAT_VERSION }
    : {}),
});
const same = (a: Draft, b: Draft) =>
  a.id === b.id &&
  a.title === b.title &&
  a.content === b.content &&
  JSON.stringify(a.blocks) === JSON.stringify(b.blocks);
export type OriginalPreview =
  | { kind: "pdf"; bytes: Uint8Array }
  | { kind: "image"; url: string }
  | { kind: "text"; text: string };

export function useKnowledge(pal: WorkbenchApi) {
  const [snapshot, setSnapshot] = useState<PluginSurfaceSnapshot>();
  const snapshotRef = useRef<PluginSurfaceSnapshot | undefined>(undefined);
  const generation = useRef(0);
  const [draft, setDraft] = useState<Draft>();
  const draftRef = useRef<Draft | undefined>(undefined),
    base = useRef<Draft | undefined>(undefined);
  const [revision, setRevision] = useState(0);
  const [editorReady, setEditorReady] = useState(false);
  const [composing, setComposing] = useState(false);
  const assetQueue = useRef<Promise<unknown>>(Promise.resolve());
  const assetCache = useRef(new Map<string, Promise<string>>());
  const assetUrls = useRef(new Set<string>());
  const assetEpoch = useRef(0);
  const [working, setWorking] = useState(false),
    busy = useRef(false);
  const [saving, setSaving] = useState(false),
    pendingSave = useRef<Promise<boolean> | undefined>(undefined);
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [focusBlock, setFocusBlock] = useState<{
    id: string;
    request: number;
  }>();
  const [preview, setPreview] = useState<OriginalPreview>();
  const [progress, setProgress] = useState<{
    name: string;
    phase: string;
    percent?: number;
  }>();
  const [ocrMode, setOcrMode] = useState(() => {
    try {
      return localStorage.getItem("pal.knowledge.ocr") === "local"
        ? "local"
        : "off";
    } catch {
      return "off";
    }
  });
  const data = snapshot?.view.data as WorkbenchView | undefined;
  const selected = data?.selected;
  const dirty = !!draft && !!selected && !same(draft, asDraft(selected));
  const updateDraft = (value: Draft | undefined) => {
    draftRef.current = value;
    setDraft(value);
  };
  const accept = (value: PluginSurfaceSnapshot) => {
    snapshotRef.current = value;
    setSnapshot(value);
  };
  useEffect(() => {
    let alive = true,
      running = false,
      again = false;
    const refresh = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          const epoch = generation.current;
          const next = await pal.snapshot();
          if (alive && epoch === generation.current) accept(next);
        } while (alive && again);
      } catch {
        if (alive) setNotice("无法加载知识库，请重新打开页面。");
      } finally {
        running = false;
      }
    };
    const changed = pal.onChanged(() => {
      void refresh();
    });
    const theme = pal.onThemeChanged((value) => {
      if (snapshotRef.current) accept({ ...snapshotRef.current, theme: value });
    });
    void pal
      .ready()
      .then(refresh)
      .catch(() => setNotice("无法连接知识库，请重新打开页面。"));
    return () => {
      alive = false;
      changed();
      theme();
    };
  }, []);
  useEffect(() => {
    if (!selected) {
      updateDraft(undefined);
      base.current = undefined;
      return;
    }
    const incoming = asDraft(selected),
      current = draftRef.current;
    const clean = current && base.current && same(current, base.current);
    if (
      !current ||
      current.id !== selected.id ||
      clean ||
      same(current, incoming)
    ) {
      if (current?.id !== selected.id || (clean && !same(current, incoming))) {
        setEditorReady(false);
        setRevision((value) => value + 1);
      }
      updateDraft(incoming);
    }
    base.current = incoming;
  }, [selected?.id, selected?.version]);
  useEffect(() => setQuery(data?.query ?? ""), [data?.query]);
  useEffect(() => setPreview(undefined), [selected?.id, data?.libraryId]);
  const act = async (id: string, value?: string) => {
    generation.current++;
    try {
      const next = await pal.action(id, value);
      generation.current++;
      accept(next);
      return next;
    } catch (error) {
      generation.current++;
      throw error;
    }
  };
  const save = async (): Promise<boolean> => {
    if (pendingSave.current) {
      if (!(await pendingSave.current)) return false;
      return save();
    }
    const current = draftRef.current,
      server = (snapshotRef.current?.view.data as WorkbenchView | undefined)
        ?.selected;
    if (!current || !server || same(current, asDraft(server))) return true;
    if (!editorReady) return false;
    setSaving(true);
    const operation = (async () => {
      try {
        const next = await act(
          "save",
          JSON.stringify({
            ...current,
            title: documentFilename(current.title, server.title),
          }),
        );
        const document = (next.view.data as WorkbenchView).selected,
          latest = draftRef.current;
        if (document?.id === current.id && latest?.id === current.id)
          updateDraft(
            same(latest, current)
              ? asDraft(document)
              : { ...latest, version: document.version },
          );
        setNotice("");
        return true;
      } catch (error) {
        setNotice(
          error instanceof Error && /其他位置修改|CONFLICT/.test(error.message)
            ? "文档已在其他位置修改。请导出当前草稿，再重新打开文档。"
            : error instanceof Error && /同名/.test(error.message)
              ? "此目录已有同名文档，请修改名称后重试保存。"
              : "保存失败，草稿已保留。请检查连接后点击保存重试。",
        );
        return false;
      } finally {
        pendingSave.current = undefined;
        setSaving(false);
      }
    })();
    pendingSave.current = operation;
    return operation;
  };
  useEffect(() => {
    if (!dirty || pendingSave.current || notice || !editorReady || composing)
      return;
    const timer = setTimeout(() => {
      void save();
    }, 900);
    return () => clearTimeout(timer);
  }, [draft, selected?.version, dirty, saving, notice, editorReady, composing]);
  const run = async (
    action: () => Promise<unknown>,
    failure: string,
    flush = true,
  ) => {
    if (busy.current) return false;
    busy.current = true;
    setWorking(true);
    try {
      if (flush && !(await save())) return false;
      await action();
      setNotice("");
      return true;
    } catch (error) {
      setNotice(
        error instanceof Error &&
          /已有同名|目标文件夹不存在|自身或子目录|知识库不存在|名称无效|文件超过|图片需要/.test(
            error.message,
          )
          ? error.message
          : failure,
      );
      return false;
    } finally {
      busy.current = false;
      setWorking(false);
    }
  };
  const navigate = async (
    id: string,
    libraryId = data?.libraryId,
    blockId?: string,
  ) => {
    const ok = await run(async () => {
      if (
        libraryId &&
        libraryId !==
          (snapshotRef.current?.view.data as WorkbenchView)?.libraryId
      )
        await act("selectLibrary", libraryId);
      await act("select", id);
    }, "无法打开文档，请刷新目录后重试。");
    if (ok && blockId) setFocusBlock({ id: blockId, request: Date.now() });
    return ok;
  };
  const parser = async () => {
    const module = await import("./import-document.ts");
    module.setPdfWorkerReader(() => pal.readAsset("pdf.worker.js"));
    return module;
  };
  const importFiles = async (
    files: readonly File[],
    libraryId = data?.libraryId,
    folderId = data?.folderId ?? "",
  ) => {
    if (!files.length) return false;
    let warning = "";
    const ok = await run(async () => {
      if (!libraryId) throw new Error("请先新建知识库");
      if (
        libraryId !==
        (snapshotRef.current?.view.data as WorkbenchView)?.libraryId
      )
        await act("selectLibrary", libraryId);
      await act("openFolder", folderId);
      for (const file of files) {
        if (file.size > 40 * 1024 * 1024)
          throw new Error("文件超过 40 MiB，请拆分后导入。");
        const image = /\.(png|jpe?g|webp)$/i.test(file.name),
          ocr = ocrMode === "local" && (image || /\.pdf$/i.test(file.name));
        if (image && !ocr)
          throw new Error("图片需要文字识别，请在检索设置中启用本地 OCR。");
        setProgress({ name: file.name, phase: "正在读取" });
        if (/\.json$/i.test(file.name) && file.size < 1_200_000) {
          const value = JSON.parse(await file.text());
          if (
            value?.blockFormatVersion === BLOCK_FORMAT_VERSION &&
            typeof value.title === "string"
          ) {
            await act(
              "import",
              JSON.stringify({
                title: value.title,
                content: "",
                blocks: validateBlocks(value.blocks),
              }),
            );
            continue;
          }
        }
        let extracted = ocr
          ? undefined
          : await (await parser()).extractImportedText(file);
        warning = extracted?.warning ?? "";
        const start = await act(
          "originalBegin",
          JSON.stringify({
            name: file.name,
            mime: file.type || "application/octet-stream",
            size: file.size,
          }),
        );
        const token = (start.view.data as WorkbenchView).transfer?.token;
        if (!token) throw new Error("上传未开始");
        try {
          for (let offset = 0; offset < file.size; offset += 384 * 1024) {
            const bytes = new Uint8Array(
              await file.slice(offset, offset + 384 * 1024).arrayBuffer(),
            );
            let binary = "";
            for (let index = 0; index < bytes.length; index += 32768)
              binary += String.fromCharCode(
                ...bytes.subarray(index, index + 32768),
              );
            await act(
              "originalAppend",
              JSON.stringify({ token, offset, data: btoa(binary) }),
            );
            setProgress({
              name: file.name,
              phase: "正在上传",
              percent: Math.round(((offset + bytes.length) / file.size) * 100),
            });
          }
          if (ocr) {
            setProgress({ name: file.name, phase: "正在本地识别" });
            await act("ocrStart", token);
            const deadline = Date.now() + 930_000;
            while (Date.now() < deadline) {
              const status = ((await pal.snapshot()).view.data as WorkbenchView)
                .ocr;
              if (
                !status ||
                status.token !== token ||
                status.status === "failed"
              )
                throw new Error("OCR 失败");
              if (status.status === "ready") {
                extracted = status.result;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 750));
            }
          }
          if (!extracted) throw new Error("无法读取文件正文");
          setProgress({ name: file.name, phase: "正在整理" });
          await act(
            "originalFinish",
            JSON.stringify({
              token,
              title: file.name.slice(0, 160),
              content: extracted.content,
              sections: extracted.sections,
            }),
          );
        } catch (error) {
          await act("originalCancel", token).catch(() => {});
          throw error;
        }
      }
    }, "导入失败，请检查文件格式、大小和是否包含可提取的文字后重试。");
    setProgress(undefined);
    if (ok && warning) setNotice(warning);
    return ok;
  };
  const readOriginal = async (document: KnowledgeDocument) => {
    if (!document.original) throw new Error("原文件不可用");
    const chunks: ArrayBuffer[] = [];
    for (let offset = 0; offset < document.original.size; ) {
      const next = await act(
          "originalRead",
          JSON.stringify({ id: document.id, offset }),
        ),
        part = (next.view.data as WorkbenchView).transfer;
      if (!part?.data || part.id !== document.id || part.offset !== offset)
        throw new Error("原文件读取中断");
      const bytes = Uint8Array.from(atob(part.data), (char) =>
        char.charCodeAt(0),
      );
      chunks.push(bytes.buffer as ArrayBuffer);
      offset += bytes.length;
      if (part.done !== (offset === document.original.size))
        throw new Error("原文件读取不完整");
    }
    return new Blob(chunks, { type: document.original.mime });
  };
  const download = async (blob: Blob, name: string) =>
    pal.saveFile({ name, bytes: new Uint8Array(await blob.arrayBuffer()) });
  const assetTask = <T>(task: () => Promise<T>): Promise<T> => {
    const operation = assetQueue.current.then(task, task);
    assetQueue.current = operation.catch(() => {});
    return operation;
  };
  useEffect(
    () => () => {
      assetEpoch.current++;
      for (const url of assetUrls.current) URL.revokeObjectURL(url);
      assetUrls.current.clear();
      assetCache.current.clear();
    },
    [selected?.id],
  );
  const uploadAsset = (file: File): Promise<string> =>
    assetTask(async () => {
      const document = draftRef.current?.id;
      if (!document) throw new Error("请先打开文档");
      if (!file.type.startsWith("image/")) throw new Error("请选择图片文件");
      let id = "";
      const request = async (action: string, value: Record<string, unknown>) =>
        (
          (await pal.action(action, JSON.stringify({ document, ...value })))
            .view.data as WorkbenchView
        ).assetTransfer;
      const ok = await run(
        async () => {
          id = (await request("assetBegin", {
            name: file.name,
            mime: file.type,
            size: file.size,
          }))!.id;
          try {
            for (let offset = 0; offset < file.size; offset += 256 * 1024) {
              const bytes = new Uint8Array(
                await file.slice(offset, offset + 256 * 1024).arrayBuffer(),
              );
              let binary = "";
              for (let i = 0; i < bytes.length; i += 32768)
                binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
              await request("assetAppend", { id, offset, data: btoa(binary) });
              setProgress({
                name: file.name,
                phase: "正在上传图片",
                percent: Math.round(
                  ((offset + bytes.length) / file.size) * 100,
                ),
              });
            }
            await request("assetFinish", { id });
          } catch (error) {
            await request("assetCancel", { id }).catch(() => {});
            throw error;
          }
        },
        "图片上传失败，请检查文件大小后重试。",
        false,
      );
      setProgress(undefined);
      if (!ok) throw new Error("图片未上传，请重试");
      return "pal-asset:" + id;
    });
  const resolveAsset = (url: string): Promise<string> => {
    if (!url.startsWith("pal-asset:")) return Promise.resolve(url);
    const document = draftRef.current?.id;
    if (!document) return Promise.reject(new Error("文档已关闭"));
    const id = url.slice("pal-asset:".length),
      key = document + ":" + id;
    let existing = assetCache.current.get(key);
    if (existing) return existing;
    const epoch = assetEpoch.current;
    existing = assetTask(async () => {
      const parts: ArrayBuffer[] = [];
      let offset = 0,
        mime = "";
      for (;;) {
        const part = (
          (
            await pal.action(
              "assetRead",
              JSON.stringify({ document, id, offset }),
            )
          ).view.data as WorkbenchView
        ).assetTransfer;
        if (!part?.data || part.id !== id || part.offset !== offset)
          throw new Error("图片读取中断，请重新打开文档");
        const bytes = Uint8Array.from(atob(part.data), (char) =>
          char.charCodeAt(0),
        );
        parts.push(bytes.buffer);
        offset += bytes.length;
        mime = part.mime ?? "";
        if (part.done) break;
      }
      if (epoch !== assetEpoch.current) throw new Error("文档已切换");
      const value = URL.createObjectURL(new Blob(parts, { type: mime }));
      assetUrls.current.add(value);
      return value;
    }).catch((error) => {
      assetCache.current.delete(key);
      throw error;
    });
    assetCache.current.set(key, existing);
    return existing;
  };
  const exportDocument = (format: "md" | "json") =>
    run(async () => {
      const current = draftRef.current;
      if (!current) return;
      const name =
        current.title.replace(/[<>:"/\\|?*\x00-\x1f]/gu, "_") || "文档";
      let source =
        format === "json" ? JSON.stringify(current, null, 2) : current.content;
      const images = [
        ...new Set(source.match(/pal-asset:[a-zA-Z0-9-]+/g) ?? []),
      ];
      if (images.length) {
        const { zipSync, strToU8 } = await import("fflate");
        const files: Record<string, Uint8Array> = {};
        for (const image of images) {
          const blob = await (await fetch(await resolveAsset(image))).blob();
          const extension =
            (
              {
                "image/png": "png",
                "image/jpeg": "jpg",
                "image/webp": "webp",
                "image/gif": "gif",
                "image/svg+xml": "svg",
                "image/avif": "avif",
              } as Record<string, string>
            )[blob.type] ?? "img";
          const path =
            "assets/" + image.slice("pal-asset:".length) + "." + extension;
          files[path] = new Uint8Array(await blob.arrayBuffer());
          source = source.split(image).join(path);
        }
        files[name + "." + format] = strToU8(source);
        const bytes = zipSync(files);
        await download(
          new Blob([new Uint8Array(bytes).buffer], { type: "application/zip" }),
          name + ".zip",
        );
        return;
      }
      await download(
        new Blob([source], {
          type:
            format === "json"
              ? "application/json"
              : "text/markdown;charset=utf-8",
        }),
        name + "." + format,
      );
    }, "导出失败，请重新打开文档后重试。");
  const previewOriginal = (doc = selected) =>
    run(async () => {
      if (!doc?.original) return;
      const original = await readOriginal(doc);
      if (/\.pdf$/i.test(doc.original.filename))
        setPreview({
          kind: "pdf",
          bytes: new Uint8Array(await original.arrayBuffer()),
        });
      else if (/\.(png|jpe?g|webp)$/i.test(doc.original.filename)) {
        const url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () =>
            typeof reader.result === "string"
              ? resolve(reader.result)
              : reject(new Error("图片无法读取"));
          reader.onerror = reject;
          reader.readAsDataURL(original);
        });
        setPreview({ kind: "image", url });
      } else
        setPreview({
          kind: "text",
          text: (
            await (
              await parser()
            ).extractImportedText(
              new File([original], doc.original.filename, {
                type: doc.original.mime,
              }),
            )
          ).content,
        });
    }, "原件预览失败，请重新打开或重新导入文件。");
  const downloadOriginal = (doc = selected) =>
    run(async () => {
      if (doc?.original)
        await download(await readOriginal(doc), doc.original.filename);
    }, "原件下载失败，请重新打开后重试。");
  return {
    api: pal,
    parser,
    snapshot,
    data,
    draft,
    titleLimit:
      160 -
      ((selected?.title.length ?? 0) -
        (selected ? documentTitle(selected.title).length : 0)),
    dirty,
    revision,
    editorReady,
    setEditorReady,
    setComposing,
    working,
    saving,
    notice,
    setNotice,
    query,
    setQuery,
    focusBlock,
    preview,
    setPreview,
    progress,
    ocrMode,
    setOcrMode,
    updateDraft,
    act,
    run,
    save,
    navigate,
    importFiles,
    exportDocument,
    previewOriginal,
    downloadOriginal,
    uploadAsset,
    resolveAsset,
  };
}
export type KnowledgeController = ReturnType<typeof useKnowledge>;
