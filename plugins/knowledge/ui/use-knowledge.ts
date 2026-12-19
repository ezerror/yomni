import { useEffect, useMemo, useRef, useState } from "react";
import type { WorkbenchApi } from "./host-api.ts";
import type { PluginSurfaceSnapshot } from "@yomni/contracts";
import type { WorkbenchView } from "../src/view.ts";
import type { KnowledgeDocument } from "../src/store.ts";
import { BLOCK_FORMAT_VERSION, validateBlocks } from "../src/blocks.ts";
import { knowledgeText } from "./i18n.ts";
import { extractImportedText, type ImportedText } from "./import-document.ts";
import { documentReaders } from "./document-readers.ts";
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

export function useKnowledge(yomni: WorkbenchApi, initial?: PluginSurfaceSnapshot) {
  // The port already read the library. Paint it during preparation and
  // subscribe to any changes buffered during module loading.
  const [snapshot, setSnapshot] = useState(initial);
  const snapshotRef = useRef(initial);
  const initialData = initial?.view.data as WorkbenchView | undefined;
  const generation = useRef(0);
  const [draft, setDraft] = useState<Draft | undefined>(() =>
    initialData?.selected ? asDraft(initialData.selected) : undefined,
  );
  const draftRef = useRef(draft),
    base = useRef(draft);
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
  const [query, setQuery] = useState(initialData?.query ?? "");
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
      return localStorage.getItem("yomni.knowledge.ocr") === "local"
        ? "local"
        : "off";
    } catch {
      return "off";
    }
  });
  const t = (message: string) =>
    knowledgeText(snapshotRef.current?.locale ?? "en", message);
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
          const next = await yomni.snapshot();
          if (alive && epoch === generation.current) accept(next);
        } while (alive && again);
      } catch {
        if (alive)
          setNotice(
            t("Cannot load knowledge. Reopen this page and try again."),
          );
      } finally {
        running = false;
      }
    };
    const changed = yomni.onChanged(() => {
      void refresh();
    });
    const theme = yomni.onThemeChanged((value) => {
      if (snapshotRef.current) accept({ ...snapshotRef.current, theme: value });
    });
    void yomni
      .ready()
      .then(() => {
        if (alive && !snapshotRef.current?.view.data) void refresh();
      })
      .catch(() =>
        setNotice(
          t("Cannot connect to knowledge. Reopen this page and try again."),
        ),
      );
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
    if (current && current === base.current && selected === initialData?.selected) return;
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
      const next = await yomni.action(id, value);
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
            title: documentFilename(
              current.title,
              server.title,
              t("Untitled document"),
            ),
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
            ? t(
                "This document changed elsewhere. Export your draft, then reopen the document.",
              )
            : error instanceof Error && /同名/.test(error.message)
              ? t(
                  "A document with this name already exists. Rename it and save again.",
                )
              : t(
                  "Save failed. Your draft is retained. Check the connection and save again.",
                ),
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
          ? t(
              /同名/.test(error.message)
                ? "A file with this name already exists. Choose another name."
                : /自身或子目录/.test(error.message)
                  ? "A folder cannot move into itself or its subfolders."
                  : "The destination no longer exists. Refresh and try again.",
            )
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
    }, t("Cannot open this document. Refresh the folder and try again."));
    if (ok && blockId) setFocusBlock({ id: blockId, request: Date.now() });
    return ok;
  };
  const readers = useMemo(() => documentReaders(yomni), [yomni]);
  const importFiles = async (
    files: readonly File[],
    libraryId = data?.libraryId,
    folderId = data?.folderId ?? "",
  ) => {
    if (!files.length) return false;
    let warning = "";
    const ok = await run(async () => {
      if (!libraryId) throw new Error(t("Create a library first"));
      if (
        libraryId !==
        (snapshotRef.current?.view.data as WorkbenchView)?.libraryId
      )
        await act("selectLibrary", libraryId);
      await act("openFolder", folderId);
      // Directory uploads retain their root and nested paths; existing folders merge.
      const directories = new Map<string, string>([["", folderId]]);
      const destination = async (file: File) => {
        const path = file.webkitRelativePath?.split("/").slice(0, -1) ?? [];
        let key = "",
          parent = folderId;
        for (const name of path) {
          if (
            !name ||
            name === "." ||
            name === ".." ||
            /[\\\x00-\x1f]/u.test(name)
          )
            throw new Error(t("Invalid folder path"));
          key += "/" + name;
          let id = directories.get(key);
          if (!id) {
            let state = snapshotRef.current?.view.data as WorkbenchView;
            id = state.folders.find(
              (item) =>
                item.parentId === parent &&
                item.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
            )?.id;
            if (!id) {
              state = (
                await act(
                  "createFolder",
                  JSON.stringify({ name, parentId: parent }),
                )
              ).view.data as WorkbenchView;
              id = state.folders.find(
                (item) => item.parentId === parent && item.name === name,
              )?.id;
            }
            if (!id) throw new Error(t("Cannot create the destination folder"));
            directories.set(key, id);
          }
          parent = id;
        }
        return parent;
      };
      for (const file of files) {
        await act("openFolder", await destination(file));
        if (file.size > 40 * 1024 * 1024)
          throw new Error(
            t("This file exceeds 40 MiB. Split it before uploading."),
          );
        const image =
            file.type.startsWith("image/") ||
            /\.(png|jpe?g|webp|gif|bmp|avif|svg|ico|tiff?)$/i.test(file.name),
          ocr =
            ocrMode === "local" && /\.(pdf|png|jpe?g|webp)$/i.test(file.name);
        setProgress({ name: file.name, phase: t("Reading") });
        if (/\.json$/i.test(file.name) && file.size < 1_200_000) {
          const value = await file.text().then((text) => {
            try {
              return JSON.parse(text);
            } catch {
              return undefined;
            }
          });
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
        let extracted: ImportedText = { content: "", sections: [] };
        if (!image) {
          try {
            extracted = await extractImportedText(
              readers,
              file,
              snapshotRef.current?.locale ?? "en",
            );
          } catch {
            /* Keep the original even when its contents cannot be indexed. */
          }
        }
        if (extracted.warning) warning = extracted.warning;
        const start = await act(
          "originalBegin",
          JSON.stringify({
            name: file.name,
            mime: file.type || "application/octet-stream",
            size: file.size,
          }),
        );
        const token = (start.view.data as WorkbenchView).transfer?.token;
        if (!token) throw new Error(t("Upload did not start"));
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
              phase: t("Uploading"),
              percent: Math.round(((offset + bytes.length) / file.size) * 100),
            });
          }
          if (ocr) {
            setProgress({
              name: file.name,
              phase: t("Recognizing text locally"),
            });
            await act("ocrStart", token);
            const deadline = Date.now() + 930_000;
            while (Date.now() < deadline) {
              const status = ((await yomni.snapshot()).view.data as WorkbenchView)
                .ocr;
              if (
                !status ||
                status.token !== token ||
                status.status === "failed"
              )
                break;
              if (status.status === "ready") {
                extracted = status.result ?? extracted;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 750));
            }
          }
          if (!extracted.content.trim())
            warning = t(
              "Originals were saved. Files without extractable text are not indexed.",
            );
          setProgress({ name: file.name, phase: t("Processing") });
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
      await act("openFolder", folderId);
    }, t("Upload failed. Check the file size and destination, then try again."));
    setProgress(undefined);
    if (ok && warning) setNotice(warning);
    return ok;
  };
  const readOriginal = async (document: KnowledgeDocument) => {
    if (!document.original) throw new Error(t("Original file unavailable"));
    const chunks: ArrayBuffer[] = [];
    for (let offset = 0; offset < document.original.size; ) {
      const next = await act(
          "originalRead",
          JSON.stringify({ id: document.id, offset }),
        ),
        part = (next.view.data as WorkbenchView).transfer;
      if (!part?.data || part.id !== document.id || part.offset !== offset)
        throw new Error(t("Original file read interrupted"));
      const bytes = Uint8Array.from(atob(part.data), (char) =>
        char.charCodeAt(0),
      );
      chunks.push(bytes.buffer as ArrayBuffer);
      offset += bytes.length;
      if (part.done !== (offset === document.original.size))
        throw new Error(t("Original file read incomplete"));
    }
    return new Blob(chunks, { type: document.original.mime });
  };
  const download = async (blob: Blob, name: string) =>
    yomni.saveFile({ name, bytes: new Uint8Array(await blob.arrayBuffer()) });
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
      if (!document) throw new Error(t("Open a document first"));
      if (!file.type.startsWith("image/"))
        throw new Error(t("Choose an image file"));
      let id = "";
      const request = async (action: string, value: Record<string, unknown>) =>
        (
          (await yomni.action(action, JSON.stringify({ document, ...value })))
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
                phase: t("Uploading image"),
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
        t("Image upload failed. Check the file size and try again."),
        false,
      );
      setProgress(undefined);
      if (!ok) throw new Error(t("Image was not uploaded. Try again."));
      return "yomni-asset:" + id;
    });
  const resolveAsset = (url: string): Promise<string> => {
    if (!url.startsWith("yomni-asset:")) return Promise.resolve(url);
    const document = draftRef.current?.id;
    if (!document) return Promise.reject(new Error(t("Document closed")));
    const id = url.slice("yomni-asset:".length),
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
            await yomni.action(
              "assetRead",
              JSON.stringify({ document, id, offset }),
            )
          ).view.data as WorkbenchView
        ).assetTransfer;
        if (!part?.data || part.id !== id || part.offset !== offset)
          throw new Error(t("Image read interrupted. Reopen the document."));
        const bytes = Uint8Array.from(atob(part.data), (char) =>
          char.charCodeAt(0),
        );
        parts.push(bytes.buffer);
        offset += bytes.length;
        mime = part.mime ?? "";
        if (part.done) break;
      }
      if (epoch !== assetEpoch.current) throw new Error(t("Document changed"));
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
        current.title.replace(/[<>:"/\\|?*\x00-\x1f]/gu, "_") || t("Document");
      let source =
        format === "json" ? JSON.stringify(current, null, 2) : current.content;
      const images = [
        ...new Set(source.match(/yomni-asset:[a-zA-Z0-9-]+/g) ?? []),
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
            "assets/" + image.slice("yomni-asset:".length) + "." + extension;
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
    }, t("Export failed. Reopen the document and try again."));
  const previewOriginal = (doc = selected) =>
    run(async () => {
      if (!doc?.original) return;
      const original = await readOriginal(doc);
      if (/\.pdf$/i.test(doc.original.filename))
        setPreview({
          kind: "pdf",
          bytes: new Uint8Array(await original.arrayBuffer()),
        });
      else if (
        /\.(png|jpe?g|webp|gif|bmp|avif|svg|ico)$/i.test(
          doc.original.filename,
        ) ||
        (doc.original.mime.startsWith("image/") &&
          !/tiff/i.test(doc.original.mime))
      ) {
        const url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () =>
            typeof reader.result === "string"
              ? resolve(reader.result)
              : reject(new Error(t("Cannot read the image")));
          reader.onerror = reject;
          reader.readAsDataURL(original);
        });
        setPreview({ kind: "image", url });
      } else
        setPreview({
          kind: "text",
          text: (
            await extractImportedText(
              readers,
              new File([original], doc.original.filename, {
                type: doc.original.mime,
              }),
              snapshotRef.current?.locale ?? "en",
            )
          ).content,
        });
    }, t("Preview failed. Download the original or upload the file again."));
  const downloadOriginal = (doc = selected) =>
    run(async () => {
      if (doc?.original)
        await download(await readOriginal(doc), doc.original.filename);
    }, t("Download failed. Reopen the document and try again."));
  return {
    api: yomni,
    t,
    locale: snapshot?.locale?.startsWith("zh")
      ? ("zh-CN" as const)
      : ("en" as const),
    readers,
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
