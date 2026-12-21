import { usePagePreparation } from "@yomni/ui-runtime";
import { Button, CapsuleGroup, CapsuleButton } from "@yomni/ui";
import { Virtualizer, useWorkerPool } from "@pierre/diffs/react";
import { reviewTranslator, reviewLocale } from "../src/i18n";
import { reviewError } from "../src/i18n/errors";
import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  createContext,
  useContext,
  type ButtonHTMLAttributes,
} from "react";
import { matchesReviewCheckpoint } from "./review-restore";
import { HighlightPool } from "./HighlightPool";
import { RetainedReview } from "./RetainedReview";
import { ReviewDiff, type AnnotationTarget } from "./diff/ReviewDiff";
import { Tooltip } from "@yomni/ui/tooltip";
import "@yomni/ui/tooltip.css";
import {
  ReviewScopeMenu,
  reviewTurnTime,
  type ReviewTurnItem,
  ReviewOptionsMenu,
  ReviewBranchMenu,
} from "./ReviewMenus";
import {
  FileDiff,
  ChevronLeft,
  ChevronRight,
  List as FileList,
  RefreshCw,
  Search,
  SquareArrowOutUpRight,
  ChevronDown,
  FileText,
  ImageIcon as Image,
  Columns2,
  Rows2 as Rows,
  ArrowLeftRight as AutoDiff,
} from "@yomni/ui/icons";
import {
  FileNavigationTree,
  PierreFileIcon as FileTypeIcon,
} from "@yomni/ui/files";
import type {
  PanelWorkspaceApi,
  PluginPanelResources,
  PluginFrontendApi,
  PluginSurfaceSnapshot,
} from "@yomni/contracts";
import type { RunChangedFile } from "@yomni/plugin-sdk/agent";
import type { ChangedFile as FileChange } from "../src/run-changes";
import { NavigationResize } from "./NavigationResize";
import { RenderedPreview, supportsPreview } from "./RenderedPreview";
import { ReviewNavigation } from "./ReviewNavigation";
import { filterReviewFiles } from "./review-file-filter";
import { useReviewNavigation } from "./use-review-controller";
import { useReviewAnnotations } from "./use-review-annotations";

const ReviewTheme = createContext<"light" | "dark">("light");
function ReviewButton({
  capsule = false,
  title,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { capsule?: boolean }) {
  const theme = useContext(ReviewTheme);
  const Component = capsule ? CapsuleButton : "button";
  const button = (
    <Component {...props} aria-label={props["aria-label"] ?? title} />
  );
  return title ? (
    <Tooltip content={title} theme={theme}>
      {button}
    </Tooltip>
  ) : (
    button
  );
}
type Data = {
  fileBase?: string;
  repositoryId?: string;
  reviewScope: string;
  gitError?: boolean;
  navigation?: { path: string; view?: "preview" };
  annotation?: AnnotationTarget;
  runId?: string;
  recordedAt?: number;
  turns?: ReviewTurnItem[];
  scope?: { kind: string; ref?: string };
  git?: {
    commits: { ref: string; label: string; date?: string }[];
    branches: { ref: string; label: string }[];
    currentBranch: string;
  };
  overview?: FileChange[];
  patch?: string;
  mode: "turn" | "workspace";
  files: RunChangedFile[];
  selected?: FileChange;
  added: number;
  removed: number;
  incomplete?: boolean;
  error?: string;
};
const scopeKey = (scope: Data["scope"], runId?: string) =>
  JSON.stringify([
    scope?.kind ?? "turn",
    scope?.ref ?? "",
    scope?.kind === "turn" ? (runId ?? "") : "",
  ]);
// A dock usually shows only 30-45 lines; keep extra rows for a wheel tick
// and start observing nearby files before they reach this window.
const reviewWindow = { overscrollSize: 320, intersectionObserverMargin: 400 };

/** Only the initial visible diff belongs to the handoff. The virtualizer
 * schedules overscan and offscreen files independently. */
function ReviewPreparation({ root, parked }: {
  root: React.RefObject<HTMLDivElement | null>;
  parked: React.RefObject<boolean>;
}) {
  const pool = useWorkerPool();
  const [ready, setReady] = useState(false);
  usePagePreparation(!ready);
  // A foreground restore consumes the just-read snapshot in this commit.
  // Once an inactive panel has spent even one frame waiting, refresh it
  // when selected. Never transfer a worktree snapshot to another panel.
  useLayoutEffect(() => {
    if (!ready || document.hidden) return;
    parked.current = false;
    const frame = requestAnimationFrame(() => { parked.current = true; });
    return () => cancelAnimationFrame(frame);
  }, [ready, parked]);
  useLayoutEffect(() => {
    if (ready) return;
    let frame: number;
    // The diff renderer writes the code columns in stages. Wait for its
    // post-render signal before reading layout again. Keep one frame poll
    // for unhighlighted files and workers that fail without a final render.
    let waiting: Element | undefined;
    const changes = new MutationObserver(() => {
      if (waiting?.hasAttribute("data-review-tokenizing") && pool?.isWorkingPool()) return;
      cancelAnimationFrame(frame);
      check();
    });
    const check = () => {
      if (waiting?.isConnected && waiting.hasAttribute("data-review-tokenizing") &&
          pool?.isWorkingPool()) {
        const stats = pool.getStats();
        if (stats.queuedTasks || stats.activeTasks || stats.managerState === "initializing") {
          frame = requestAnimationFrame(check);
          return;
        }
      }
      changes.disconnect();
      waiting = undefined;
      const main = root.current?.querySelector(".review-retained:not([inert]) .review-main");
      const bounds = main?.getBoundingClientRect();
      if (bounds?.height) {
        let pending = false;
        for (const diff of main!.querySelectorAll(".review-diff")) {
          const rect = diff.getBoundingClientRect();
          if (rect.top >= bounds.bottom) break;
          if (rect.bottom <= bounds.top) continue;
          const container = diff.querySelector("diffs-container");
          const code = container?.shadowRoot;
          if (code?.querySelector("[data-line] span") &&
              !container?.hasAttribute("data-review-tokenizing")) continue;
          // Plain text, blank changes and unsupported grammars may have no tokens.
          const stats = pool?.getStats();
          pending = !code?.querySelector("[data-line]") ||
            !!(container?.hasAttribute("data-review-tokenizing") && pool?.isWorkingPool()) ||
            !!(stats && (stats.queuedTasks || stats.activeTasks || stats.managerState === "initializing"));
          if (pending) {
            if (container?.hasAttribute("data-review-tokenizing")) {
              waiting = container;
              changes.observe(container, { attributeFilter: ["data-review-tokenizing"] });
            } else if (code) {
              changes.observe(code, { childList: true, subtree: true });
            }
            break;
          }
        }
        if (!pending) {
          setReady(true);
          return;
        }
      }
      frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
    const timer = setTimeout(() => {
      cancelAnimationFrame(frame);
      setReady(true);
    }, 1000);
    return () => {
      changes.disconnect();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [root, pool, ready]);
  return null;
}
const testFilesPreference = "yomni.git.hide-test-files";
export default function App({
  snapshot,
  api: yomni,
  active: panelActive = true,
  presentationState,
  projectResources,
}: {
  projectResources?: PluginPanelResources;
  presentationState?: Map<string, unknown>;
  snapshot: PluginSurfaceSnapshot;
  api: PluginFrontendApi & { workspace?: PanelWorkspaceApi };
  active?: boolean;
}) {
  const shared = useReviewNavigation((snapshot.view.data as Data).reviewScope, presentationState);
  const panelRegistration = useRef<
    ReturnType<typeof shared.controller.mount> | undefined
  >(undefined);
  useEffect(() => {
    const registration = shared.controller.mount(panelActive);
    panelRegistration.current = registration;
    return () => {
      registration.dispose();
      panelRegistration.current = undefined;
    };
  }, [shared.controller]);
  useEffect(() => {
    panelRegistration.current?.setActive(panelActive);
  }, [panelActive]);
  const restored = useRef(
    yomni.workspace?.restored?.version === 1
      ? (yomni.workspace.restored.data as {
          scope?: Data["scope"];
          runId?: string;
          path?: string;
          mode?: "split" | "unified";
          tree?: boolean;
          navigationWidth?: number;
          words?: boolean;
          full?: boolean;
          whitespace?: boolean;
          revealedPath?: string;
          preview?: boolean | "file";
          closed?: Record<string, boolean>;
          scroll?: number;
        })
      : undefined,
  );
  // Explicit navigation from a message wins over a saved scope/path/scroll.
  // Display preferences (tree, diff mode, etc.) may still be restored.
  const navigation = (snapshot.view.data as Data | undefined)?.navigation;
  const [fileNavigation, setFileNavigation] = useState<
    { path: string; scope: string; reveal?: boolean } | undefined
  >(() => {
    const initial = snapshot.view.data as Data;
    if (navigation)
      return {
        path: navigation.path,
        scope: scopeKey(initial.scope, initial.runId),
        reveal: true,
      };
    const saved = restored.current;
    return saved?.revealedPath
      ? {
          path: saved.revealedPath,
          scope: scopeKey(saved.scope, saved.runId),
          reveal: true,
        }
      : undefined;
  });
  const restoreReady = useRef(
    !restored.current || !!navigation || !!shared.navigation,
  );
  const scrollPosition = useRef(
    navigation ? 0 : (restored.current?.scroll ?? 0),
  );
  const [local, setLocal] = useState<Data>();
  const data = local ?? (snapshot.view.data as Data | undefined);
  const draftAnnotations = useReviewAnnotations((snapshot.view.data as Data | undefined)?.reviewScope);
  const reviewRunId =
    data?.runId || (snapshot.view.data as Data | undefined)?.runId;
  const [canOpenFile, setCanOpenFile] = useState(() =>
    snapshot.preparedCommands?.includes("yomni.files.open") ?? false,
  );
  const [canAnnotate, setCanAnnotate] = useState(false);
  useLayoutEffect(() => {
    let alive = true;
    let sequence = 0;
    if (!panelActive) return;
    const refresh = async () => {
      const current = ++sequence;
      // Child effects run before the host's resume effect. Defer IPC until that
      // effect has queued resume; inactive panels must not query capabilities.
      await Promise.resolve();
      if (!alive || current !== sequence) return;
      // Neither capability depends on the other. A slow annotation
      // provider must not postpone the open-file control.
      void yomni.command.isAvailable("yomni.files.open").catch(() => false).then(file => {
        if (alive && current === sequence) setCanOpenFile(file);
      });
      const annotation = await yomni.services?.call<boolean>(
        "reviewAnnotations", "available", {},
      ).catch(() => false);
      if (alive && current === sequence) setCanAnnotate(annotation === true);
    };
    void refresh();
    const stop = yomni.command.onChanged(() => void refresh());
    return () => {
      alive = false;
      stop();
    };
  }, [yomni, panelActive]);
  const snapshots = useRef(new Map<string, Data>());
  const loadedFiles = useRef(new Map<string, FileChange>());
  const pending = useRef(new Map<string, Promise<Data>>());
  const epoch = useRef(0);
  const [cacheGeneration, setCacheGeneration] = useState(0);
  const remember = (value: Data) => {
    const key = scopeKey(value.scope, value.runId);
    snapshots.current.delete(key);
    snapshots.current.set(key, value);
    for (const file of [
      ...(value.overview ?? []),
      ...(value.selected ? [value.selected] : []),
    ]) {
      const fileKey = `${key}:${file.path}`;
      loadedFiles.current.delete(fileKey);
      loadedFiles.current.set(fileKey, file);
    }
    while (loadedFiles.current.size > 16)
      loadedFiles.current.delete(loadedFiles.current.keys().next().value!);
    while (snapshots.current.size > 6)
      snapshots.current.delete(snapshots.current.keys().next().value!);
  };
  const invalidate = () => {
    ++epoch.current;
    setCacheGeneration(epoch.current);
    ++sequence.current;
    snapshots.current.clear();
    loadedFiles.current.clear();
    pending.current.clear();
  };
  const active = useRef(true);
  const sequence = useRef(0);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      sequence.current++;
    };
  }, []);
  useEffect(() => {
    active.current = panelActive;
    if (!panelActive) {
      ++sequence.current;
      setBusy(false);
      return;
    }
    let alive = true;
    let check = 0;
    const refresh = async () => {
      const request = ++check;
      await Promise.resolve();
      if (!alive || request !== check) return;
      await yomni.command
        .isAvailable("yomni.git.review.load")
        .then((available) => {
          if (alive && request === check && !available) {
            invalidate();
            setLocal(undefined);
          }
        })
        .catch(() => {
          if (alive && request === check) invalidate();
        });
    };
    void refresh();
    const stop = yomni.command.onChanged(() => void refresh());
    return () => {
      alive = false;
      stop();
    };
  }, [panelActive, yomni]);
  const locale = reviewLocale(snapshot?.locale);
  const t = reviewTranslator(locale);
  const [error, setError] = useState<{
    cause: unknown;
    key: Parameters<typeof t>[0];
  }>();
  const reportError = (cause: unknown, key: Parameters<typeof t>[0]) => {
    if (!active.current) return;
    const error = reviewError(cause, key, t);
    setError({ cause, key });
    notify(error.message, "error");
  };
  const [busy, setBusy] = useState(false),
    [query, setQuery] = useState("");
  const [panelWidth, setPanelWidth] = useState(0),
    [tree, setTree] = useState<boolean | undefined>(restored.current?.tree),
    [mode, setMode] = useState<"split" | "unified" | undefined>(
      restored.current?.mode,
    );
  const root = useRef<HTMLDivElement>(null);
  const [navigationWidth, setNavigationWidth] = useState(
    Math.max(160, Math.min(600, restored.current?.navigationWidth ?? 240)),
  );
  const [words, setWords] = useState(restored.current?.words ?? true),
    [full, setFull] = useState(restored.current?.full ?? false),
    [whitespace, setWhitespace] = useState(
      restored.current?.whitespace ?? false,
    ),
    [hideTestFiles, setHideTestFiles] = useState(() => {
      try {
        return localStorage.getItem(testFilesPreference) === "true";
      } catch {
        return false;
      }
    }),
    [preview, setPreview] = useState<boolean | "file">(
      navigation?.view === "preview"
        ? "file"
        : navigation
          ? false
          : (restored.current?.preview ?? false),
    );
  const changeTestFilesPreference = (hide: boolean) => {
    setHideTestFiles(hide);
    try {
      localStorage.setItem(testFilesPreference, String(hide));
    } catch {
      // A review can still filter files if its view has no storage access.
    }
  };
  const [closed, setClosed] = useState<Record<string, boolean>>(
    restored.current?.closed ?? {},
  );
  useEffect(() => {
    invalidate();
    setLocal(undefined);
    const initial = snapshot.view.data as Data | undefined;
    if (initial) remember(initial);
  }, [snapshot?.view]);
  useLayoutEffect(() => {
    if (!root.current) return;
    // Only mount the automatic navigation tree once we know it fits.
    // Measure on initial attachment, never on every retained tab switch.
    setPanelWidth(root.current.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setPanelWidth(entry.contentRect.width);
    });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  const notify = (text: string, level: "success" | "error") => {
    if (!active.current) return;
    void yomni.toast.show({ text, level }).catch((cause) => {
      console.warn("Review toast unavailable", cause);
    });
  };
  const act = async (id: string, value?: string, navigate = true) => {
    if (!active.current) return;
    setError(undefined);
    if (id === "file") ++sequence.current;
    if (id === "file" && value && navigate) {
      setFileNavigation({
        path: value,
        scope: scopeKey(data?.scope, reviewRunId),
      });
      setClosed((previous) =>
        previous[value] ? { ...previous, [value]: false } : previous,
      );
    }
    if (id === "file" && data?.selected?.path === value) return;
    if (id === "file" && data) {
      const selected =
        data.overview?.find((file) => file.path === value) ??
        loadedFiles.current.get(
          `${scopeKey(data.scope, reviewRunId)}:${value}`,
        );
      if (selected) {
        // Local navigation through an already authorized snapshot. A scope change
        // or refresh still goes through the command and its lifecycle checks.
        setLocal({ ...data, selected });
        return;
      }
    }
    const scope = id === "scope" ? JSON.parse(value!) : data?.scope;
    const key = scopeKey(scope, reviewRunId);
    const revalidate = id === "revalidate";
    const cached = id === "scope" || revalidate ? snapshots.current.get(key) : undefined;
    if (id === "refresh") invalidate();
    if (cached && !revalidate) setLocal(cached);
    else if (id === "scope" && data)
      setLocal({
        ...data,
        scope,
        files: [],
        overview: undefined,
        selected: undefined,
        added: 0,
        removed: 0,
      });
    if (!revalidate) setBusy(!cached);
    const request = ++sequence.current;
    const generation = epoch.current;
    const requestKey = `${key}:${id === "file" ? value : ""}`;
    try {
      let loading = pending.current.get(requestKey);
      if (!loading) {
        loading = yomni.command.execute("yomni.git.review.load", {
          ...(revalidate ? { revalidate: true } : {}),
          ...(scope ? { scope } : {}),
          ...(reviewRunId ? { runId: reviewRunId } : {}),
          ...(id === "file"
            ? { path: value }
            : cached?.selected
              ? { path: cached.selected.path }
              : {}),
        }) as Promise<Data>;
        pending.current.set(requestKey, loading);
      }
      const result = await loading;
      if (!active.current || generation !== epoch.current) return;
      // Keep parsed/highlight caches when background revalidation finds no edits.
      const previous = snapshots.current.get(key);
      const stable =
        previous && JSON.stringify(previous) === JSON.stringify(result)
          ? previous
          : result;
      if (previous && stable !== previous) {
        for (const entry of loadedFiles.current.keys())
          if (entry.startsWith(key + ":")) loadedFiles.current.delete(entry);
      }
      remember(stable);
      if (request === sequence.current && (!revalidate || stable !== previous)) setLocal(stable);
    } catch (cause) {
      if (
        active.current &&
        generation === epoch.current &&
        request === sequence.current
      ) {
        snapshots.current.delete(key);
        setLocal(undefined);
        reportError(cause, "review.error.load");
      }
    } finally {
      if (generation === epoch.current) pending.current.delete(requestKey);
      if (active.current && request === sequence.current) setBusy(false);
    }
  };
  // The checkout may have changed since idle preparation. Revalidate once
  // on promotion, retaining parsed rows if unchanged. A different saved
  // selection has its own live request in the restore effect below.
  // If the read completed after promotion, this is already a live mount.
  const parked = useRef(true);
  const checkPrepared = useRef(!panelActive && snapshot.preparedCommands !== undefined);
  useEffect(() => {
    if (!panelActive || !checkPrepared.current) return;
    let alive = true;
    void Promise.resolve().then(() => {
      if (!alive) return;
      checkPrepared.current = false;
      if (parked.current && !shared.navigation && data && (!restored.current || matchesReviewCheckpoint(data, restored.current)))
        void act("revalidate");
    });
    return () => { alive = false; };
  }, [panelActive]);
  const files = data?.files ?? [];
  const file = data?.selected;
  const scopedNavigation =
    fileNavigation?.scope === scopeKey(data?.scope, reviewRunId)
      ? fileNavigation
      : undefined;
  const revealedPath = scopedNavigation?.reveal
    ? scopedNavigation.path
    : undefined;
  const { visibleFiles, hasTestFiles } = React.useMemo(
    () => filterReviewFiles(files, hideTestFiles, revealedPath),
    [files, hideTestFiles, revealedPath],
  );
  const visiblePaths = React.useMemo(
    () => new Set(visibleFiles.map(({ path }) => path)),
    [visibleFiles],
  );
  const index = visibleFiles.findIndex((item) => item.path === file?.path);
  const filteredFiles = React.useMemo(
    () =>
      query
        ? visibleFiles.filter((item) =>
            item.path.toLowerCase().includes(query.toLowerCase()),
          )
        : visibleFiles,
    [visibleFiles, query],
  );
  const narrow = panelWidth < 720;
  const effectiveNavigationWidth = Math.min(
    navigationWidth,
    Math.max(160, panelWidth * 0.5),
  );
  const showTree = visibleFiles.length > 0 && (tree ?? !narrow);
  const fileSplit = (item: FileChange) =>
    mode === "split" ||
    (mode === undefined && item.added > 0 && item.removed > 0);
  // Selection can originate in the conversation summary or in this panel.
  const lastNavigation = useRef<
    { scope: string; snapshot: PluginSurfaceSnapshot["view"] } | undefined
  >(undefined);
  useLayoutEffect(() => {
    const previous = lastNavigation.current;
    const current = {
      scope: scopeKey(data?.scope, reviewRunId),
      snapshot: snapshot.view,
    };
    lastNavigation.current = current;
    if (previous && previous.snapshot !== current.snapshot) {
      const incoming = snapshot.view.data as Data;
      const path =
        incoming.navigation?.path ??
        (incoming.overview ? incoming.selected?.path : undefined);
      setFileNavigation(
        path
          ? {
              path,
              scope: scopeKey(incoming.scope, incoming.runId),
              reveal: incoming.navigation?.path === path,
            }
          : undefined,
      );
      if (incoming.navigation) setQuery("");
    }
    // A retained scope already owns its scroll position. Measuring its restored
    // DOM here forces a synchronous layout before the scope button can respond.
    if (
      previous &&
      previous.scope !== current.scope &&
      previous.snapshot === current.snapshot
    )
      return;
    const path = data?.selected?.path;
    if (!path || !data?.overview) return;
    setClosed((previous) =>
      previous[path] ? { ...previous, [path]: false } : previous,
    );
  }, [data?.selected?.path, data?.overview, snapshot.view, cacheGeneration]);
  const scopeLabel = (
    {
      turn:
        data?.recordedAt === undefined
          ? t("review.scope.lastTurn")
          : t("review.scope.recordedTurn").replace(
              "$",
              reviewTurnTime(data.recordedAt, locale),
            ),
      uncommitted: t("review.scope.uncommitted"),
      unstaged: t("review.scope.unstaged"),
      staged: t("review.scope.staged"),
      commit: t("review.scope.commit"),
      branch: t("review.scope.branch"),
    } as Record<string, string>
  )[data?.scope?.kind ?? "turn"];
  const tabTitle =
    preview === "file" && file && supportsPreview(file.path)
      ? t("review.tab.preview").replace(
          "$",
          file.path.split("/").at(-1) ?? file.path,
        )
      : data?.fileBase ? (data.fileBase.split(/[\\/]/).filter(Boolean).at(-1) + " · " + scopeLabel) : scopeLabel;
  useEffect(() => {
    const saved = restored.current;
    if (!panelActive || !saved || restoreReady.current) return;
    let alive = true;
    const restoreScroll = () => {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!alive) return;
          const main = root.current?.querySelector<HTMLElement>(
            ".review-retained:not([inert]) .review-main",
          );
          if (main) main.scrollTop = scrollPosition.current;
        }),
      );
    };
    // The host already read the live review for this opening. Only a
    // different saved selection needs a second command.
    const initial = snapshot.view.data as Data | undefined;
    if (initial && matchesReviewCheckpoint(initial, saved)) {
      restoreReady.current = true;
      restoreScroll();
      return () => { alive = false; };
    }
    const request = ++sequence.current;
    setBusy(true);
    void Promise.resolve()
      .then(() => {
        if (!alive || request !== sequence.current) return;
        return yomni.command.execute<Data>("yomni.git.review.load", {
          ...(saved.scope ? { scope: saved.scope } : {}),
          ...(saved.runId ? { runId: saved.runId } : {}),
          ...(saved.path ? { path: saved.path } : {}),
        });
      })
      .then((value) => {
        if (!value || !alive || request !== sequence.current) return;
        restoreReady.current = true;
        remember(value);
        setLocal(value);
        restoreScroll();
      })
      .catch((cause) => {
        if (!alive || request !== sequence.current) return;
        restoreReady.current = true;
        reportError(cause, "review.error.load");
      })
      .finally(() => {
        if (alive && request === sequence.current) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [yomni, panelActive, snapshot.view]);
  useEffect(() => {
    const target = shared.navigation;
    if (!target || !panelActive) return;
    restoreReady.current = true;
    let alive = true;
    invalidate();
    const request = ++sequence.current;
    setBusy(true);
    setError(undefined);
    setPreview(target.view === "preview" ? "file" : false);
    setQuery("");
    void Promise.resolve()
      .then(() => {
        if (!alive || request !== sequence.current) return;
        return yomni.command.execute<Data>("yomni.git.review.load", {
          scope: { kind: "turn" },
          runId: target.runId,
          ...(target.path ? { path: target.path } : {}),
        });
      })
      .then((value) => {
        if (!value || !alive || request !== sequence.current) return;
        const path = value.selected?.path;
        if (path) {
          setClosed((previous) => ({ ...previous, [path]: false }));
          setFileNavigation({
            path,
            scope: scopeKey(value.scope, value.runId),
            reveal: target.path === path,
          });
        }
        remember(value);
        setLocal(value);
      })
      .catch((cause) => {
        if (alive && request === sequence.current)
          reportError(cause, "review.error.load");
      })
      .finally(() => {
        if (alive && request === sequence.current) {
          setBusy(false);
          shared.controller.consume(target.sequence);
        }
      });
    return () => {
      alive = false;
    };
  }, [shared.controller, shared.navigation, panelActive, yomni]);
  useEffect(() => {
    if (
      !panelActive ||
      !restoreReady.current ||
      busy ||
      error ||
      !hideTestFiles
    )
      return;
    const first = visibleFiles[0];
    if (first && file && !visiblePaths.has(file.path))
      void act("file", first.path, false);
  }, [
    act,
    busy,
    error,
    file,
    hideTestFiles,
    panelActive,
    visibleFiles,
    visiblePaths,
  ]);
  useEffect(() => {
    yomni.workspace?.updateMetadata({ title: tabTitle });
    if (!restoreReady.current || !data) return;
    yomni.workspace?.saveState({
      version: 1,
      data: {
        scope: data.scope,
        runId: data.runId,
        path: data.selected?.path,
        mode,
        tree,
        navigationWidth,
        words,
        full,
        whitespace,
        revealedPath,
        preview,
        closed,
        scroll: scrollPosition.current,
      },
    });
  }, [
    yomni,
    data,
    tabTitle,
    mode,
    tree,
    navigationWidth,
    words,
    full,
    whitespace,
    revealedPath,
    preview,
    closed,
  ]);
  const saveReview = useRef<() => void>(() => {});
  saveReview.current = () => {
    if (restoreReady.current && data)
      yomni.workspace?.saveState({
        version: 1,
        data: {
          scope: data.scope,
          runId: data.runId,
          path: data.selected?.path,
          mode,
          tree,
          navigationWidth,
          words,
          full,
          whitespace,
          revealedPath,
          preview,
          closed,
          scroll: scrollPosition.current,
        },
      });
  };
  // Moving the host between dock targets can reset a scroller without
  // firing a scroll event. Keep each retained viewport's own last position,
  // never a path or offset from a different scope or replaced diff.
  const positions = useRef(new WeakMap<HTMLElement, number>());
  const presented = useRef(panelActive);
  useLayoutEffect(() => {
    presented.current = panelActive;
    let current = true;
    // The parent moves the portal in its layout effect. Restore on both
    // edges so the parked virtualizer keeps the same visible file and rows.
    queueMicrotask(() => {
      if (!current) return;
      const main = root.current?.querySelector<HTMLElement>(
        ".review-retained:not([inert]) .review-main",
      );
      if (!main) return;
      const top = positions.current.get(main);
      if (top) main.scrollTop = top;
    });
    return () => { current = false; };
  }, [panelActive]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scroll = (event: Event) => {
      const target = event.target as HTMLElement;
      if (!presented.current || !target.matches?.(".review-main") || target.closest("[inert]"))
        return;
      scrollPosition.current = target.scrollTop;
      positions.current.set(target, scrollPosition.current);
      clearTimeout(timer);
      timer = setTimeout(() => saveReview.current(), 150);
    };
    element.addEventListener("scroll", scroll, true);
    return () => {
      clearTimeout(timer);
      element.removeEventListener("scroll", scroll, true);
      saveReview.current();
    };
  }, []);
  const branchTarget = React.useRef<string | undefined>(undefined);
  const scope = (kind: string, ref?: string) => {
    if (kind === "branch") {
      ref = ref ?? branchTarget.current;
      if (ref && !data?.git?.branches.some((item) => item.ref === ref))
        ref = undefined;
      branchTarget.current = ref;
    }
    setClosed({});
    setPreview(false);
    void act("scope", JSON.stringify({ kind, ref }));
  };
  const displayCandidates =
    (preview !== "file" ? data?.overview : undefined) ?? (file ? [file] : []);
  const displayed = hideTestFiles
    ? displayCandidates.filter(({ path }) => visiblePaths.has(path))
    : displayCandidates;
  const copyPatch = async () => {
    setError(undefined);
    try {
      const result = (await yomni.command.execute("yomni.git.review.patch", {
        scope: data?.scope,
        path: file?.path,
        ...(reviewRunId ? { runId: reviewRunId } : {}),
      })) as { patch: string };
      if (!active.current) return;
      const patch = result.patch;
      if (!patch) throw Error("No patch available");
      let marker = "YOMNI_PATCH";
      while (patch.includes(marker)) marker += "_";
      await yomni.command.execute("yomni.clipboard.write", {
        text: `git apply <<'${marker}'\n${patch}\n${marker}`,
      });
      notify(t("review.copy.success"), "success");
    } catch (cause) {
      reportError(cause, "review.error.copy");
    }
  };
  const unavailable = (reason: string) =>
    ({
      binary: t("review.unavailable.binary"),
      large: t("review.unavailable.large"),
      symlink: t("review.unavailable.symlink"),
      encoding: t("review.unavailable.encoding"),
      budget: t("review.unavailable.budget"),
      complex: t("review.unavailable.complex"),
    })[reason] ?? t("review.unavailable.text");
  return (
    <ReviewTheme.Provider value={snapshot?.theme?.mode ?? "light"}>
      <div
        ref={root}
        className={`yomni-scope review-app${showTree ? " with-tree" : ""}${data?.overview ? " review-overview" : " review-single"}`}
        data-theme={snapshot?.theme?.mode ?? "light"}
        style={
          {
            "--review-navigation-width": `${effectiveNavigationWidth}px`,
          } as React.CSSProperties
        }
      >
        <header className="review-toolbar">
          <div className="review-heading">
            <ReviewScopeMenu
              git={data?.git}
              scope={data?.scope}
              label={scopeLabel}
              onSelect={scope}
              turns={data?.turns ?? []}
              runId={data?.runId}
              onSelectTurn={(runId) => {
                void shared.controller.navigate({ runId }, () =>
                  yomni.command.execute("yomni.git.review.open", { runId }),
                ).catch((cause) => reportError(cause, "review.error.load"));
              }}
              t={t}
              locale={locale}
            />
            <span className="review-total">
              <span className="added">+{data?.added ?? 0}</span>
              <span className="removed">−{data?.removed ?? 0}</span>
            </span>
          </div>
          <CapsuleGroup
            className="review-tools"
            role="group"
            aria-label={t("review.toolbar.label")}
          >
            <ReviewOptionsMenu
              words={words}
              whitespace={whitespace}
              hideTestFiles={hideTestFiles}
              toggleWords={() => setWords(!words)}
              toggleWhitespace={() => setWhitespace(!whitespace)}
              toggleTestFiles={
                hasTestFiles || hideTestFiles
                  ? () => changeTestFilesPreference(!hideTestFiles)
                  : undefined
              }
              copy={() => void copyPatch()}
              showCopy={!!data?.git}
              canCopy={!!file && !file.unavailable && !busy}
              allCollapsed={displayed.every((item) => closed[item.path])}
              collapse={
                data?.overview && displayed.length > 0
                  ? () => {
                      const collapse = !displayed.every(
                        (item) => closed[item.path],
                      );
                      setClosed((previous) => ({
                        ...previous,
                        ...Object.fromEntries(
                          displayed.map((item) => [item.path, collapse]),
                        ),
                      }));
                    }
                  : undefined
              }
              t={t}
            />
            {visibleFiles.length > 0 && (
              <ReviewButton
                capsule
                title={t("review.toolbar.find")}
                onClick={() => {
                  setTree(true);
                  requestAnimationFrame(() =>
                    root.current
                      ?.querySelector<HTMLInputElement>(".review-files input")
                      ?.focus(),
                  );
                }}
              >
                <Search />
              </ReviewButton>
            )}
            <ReviewButton
              capsule
              title={t("review.toolbar.full")}
              aria-pressed={full}
              onClick={() => setFull(!full)}
            >
              <FileText />
            </ReviewButton>
            <span className="review-tool-divider" aria-hidden="true" />
            <ReviewButton
              capsule
              className="review-mode-button"
              aria-label={t("review.mode.label")}
              data-mode={mode ?? "auto"}
              title={`${t("review.mode.label")}: ${mode === undefined ? t("review.mode.auto") : mode === "split" ? t("review.mode.split") : t("review.mode.unified")}`}
              onClick={() =>
                setMode(
                  mode === undefined
                    ? "unified"
                    : mode === "unified"
                      ? "split"
                      : undefined,
                )
              }
            >
              {mode === undefined ? (
                <AutoDiff />
              ) : mode === "split" ? (
                <Columns2 />
              ) : (
                <Rows />
              )}
            </ReviewButton>
            <ReviewButton
              capsule
              title={t("review.toolbar.preview")}
              disabled={
                !displayed.some(
                  (item) =>
                    supportsPreview(item.path) &&
                    (!item.unavailable || item.unavailable === "complex"),
                )
              }
              aria-pressed={!!preview}
              onClick={() => setPreview(!preview)}
            >
              <Image />
            </ReviewButton>
            {visibleFiles.length > 0 && (
              <ReviewButton
                capsule
                title={t("review.toolbar.files")}
                aria-pressed={showTree}
                onClick={() => setTree(!showTree)}
              >
                <FileList />
              </ReviewButton>
            )}
            {data?.mode === "workspace" && (
              <ReviewButton
                capsule
                disabled={busy}
                title={t("review.toolbar.refresh")}
                onClick={() => void act("refresh")}
              >
                <RefreshCw className={busy ? "spin" : ""} />
              </ReviewButton>
            )}
          </CapsuleGroup>
        </header>
        {data?.git && data.scope?.kind === "branch" && (
          <div className="review-branch-row">
            <span>{data.git.currentBranch}</span>
            <span>→</span>
            <ReviewBranchMenu
              git={data.git}
              scope={data.scope}
              onSelect={scope}
              t={t}
              locale={locale}
            />
          </div>
        )}
        {!!visibleFiles.length && !data?.overview && (
          <p className="review-notice">{t("review.notice.large")}</p>
        )}
        {(error || data?.error) &&
          (() => {
            const current = error
              ? reviewError(error.cause, error.key, t)
              : reviewError(data!.error, "review.error.load", t);
            return (
              <div className="review-notice">
                <p role="alert">{current.message}</p>
                <details>
                  <summary>{t("review.error.details")}</summary>
                  <pre
                    style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                  >
                    {current.details}
                  </pre>
                </details>
              </div>
            );
          })()}
        {data?.incomplete && (
          <p className="review-notice">{t("review.notice.incomplete")}</p>
        )}
        {data?.gitError && (
          <p className="review-notice" role="status">
            {t("review.error.gitDiscovery")}
          </p>
        )}
        <HighlightPool resources={projectResources} words={words}>
          {!panelActive && checkPrepared.current && <ReviewPreparation root={root} parked={parked} />}
          <RetainedReview
            id={`${scopeKey(data?.scope, reviewRunId)}:${data?.overview ? "overview" : (data?.selected?.path ?? "")}`}
            generation={cacheGeneration}
          >
            <div className={`review-layout${showTree ? " with-tree" : ""}`}>
              <Virtualizer
                config={reviewWindow}
                className="review-main"
                contentClassName="review-main-content"
              >
                <ReviewNavigation
                  target={
                    data?.overview &&
                    scopedNavigation && visiblePaths.has(scopedNavigation.path)
                      ? scopedNavigation
                      : undefined
                  }
                />
                {!snapshot || (busy && !files.length) ? (
                  <p className="review-empty">{t("review.state.loading")}</p>
                ) : !files.length ? (
                  <div className="review-empty">
                    <FileDiff />
                    <p>
                      {data?.scope?.kind === "branch" && !data.scope.ref
                        ? t("review.branch.prompt")
                        : t("review.state.empty")}
                    </p>
                  </div>
                ) : !visibleFiles.length ? (
                  <div className="review-empty">
                    <Button
                      variant="quiet"
                      size="sm"
                      onClick={() => changeTestFilesPreference(false)}
                    >
                      {t("review.state.showTestFiles")}
                    </Button>
                  </div>
                ) : busy && !displayed.length ? (
                  <p className="review-empty">{t("review.state.loading")}</p>
                ) : (
                  displayed.map((file, position) => (
                    <section
                      key={file.path}
                      className="review-section"
                      data-file={file.path}
                    >
                      <header
                        className={`review-file-heading${data?.overview ? " collapsible" : ""}`}
                        onClick={(event) => {
                          if (
                            !data?.overview ||
                            (event.target as Element).closest("button")
                          )
                            return;
                          setClosed((previous) => ({
                            ...previous,
                            [file.path]: !previous[file.path],
                          }));
                        }}
                      >
                        <FileTypeIcon path={file.path} />
                        <span>
                          <span className="review-path-directory">
                            {file.path.includes("/")
                              ? file.path.slice(0, file.path.lastIndexOf("/") + 1)
                              : ""}
                          </span>
                          {file.path.split("/").at(-1)}
                          {file.oldPath && (
                            <span className="review-path-directory" data-path-change={file.pathChange}>
                              {" · "}
                              {t(file.pathChange === "copied" ? "review.file.copiedFrom" : "review.file.renamedFrom")}
                              {" "}
                              <bdi>{file.oldPath}</bdi>
                            </span>
                          )}
                        </span>
                        {data?.overview && (
                          <ReviewButton
                            className="review-file-collapse"
                            title={t(
                              closed[file.path]
                                ? "review.file.expand"
                                : "review.file.collapse",
                            )}
                            aria-expanded={!closed[file.path]}
                            onClick={() =>
                              setClosed((previous) => ({
                                ...previous,
                                [file.path]: !previous[file.path],
                              }))
                            }
                          >
                            <ChevronDown
                              style={{
                                transform: closed[file.path]
                                  ? "rotate(-90deg)"
                                  : undefined,
                              }}
                            />
                          </ReviewButton>
                        )}
                        <span className="review-total">
                          <span className="added">+{file.added}</span>
                          <span className="removed">−{file.removed}</span>
                        </span>
                        {file.status !== "deleted" && canOpenFile && (
                          <ReviewButton
                            title={t("review.file.open")}
                            onClick={() => {
                              void yomni.command
                                .execute("yomni.files.open", { path: data?.fileBase ? data.fileBase.replace(/[\\/]$/, "") + "/" + file.path : file.path })
                                .catch((cause) =>
                                  reportError(cause, "review.error.open"),
                                );
                            }}
                          >
                            <SquareArrowOutUpRight />
                          </ReviewButton>
                        )}
                      </header>
                      {!closed[file.path] && (
                        <>
                          {file.beforeImage || file.afterImage ? (
                            <div
                              className={`review-image-preview${fileSplit(file) ? " split" : ""}`}
                            >
                              {(fileSplit(file) || file.status === "deleted") && (
                                <div>
                                  {file.beforeImage ? (
                                    <img
                                      src={file.beforeImage}
                                      alt={t("review.file.before")}
                                    />
                                  ) : (
                                    <span>{t("review.file.noImage")}</span>
                                  )}
                                </div>
                              )}
                              {(fileSplit(file) || file.status !== "deleted") && (
                                <div>
                                  {file.afterImage ? (
                                    <img
                                      src={file.afterImage}
                                      alt={t("review.file.after")}
                                    />
                                  ) : (
                                    <span>{t("review.file.noImage")}</span>
                                  )}
                                </div>
                              )}
                            </div>
                          ) : file.unavailable &&
                            file.unavailable !== "complex" ? (
                            <p className="review-empty">
                              {unavailable(file.unavailable)}
                            </p>
                          ) : preview && supportsPreview(file.path) ? (
                            <RenderedPreview
                              file={file}
                              split={preview !== "file" && fileSplit(file)}
                              t={t}
                              copyCode={(source) =>
                                yomni.command
                                  .execute("yomni.clipboard.write", {
                                    text: source,
                                  })
                                  .then(() => {})
                              }
                            />
                          ) : (
                            <ReviewDiff
                              first={position === 0}
                              label={t("review.file.diff")}
                              file={file}
                              split={fileSplit(file)}
                              dark={snapshot.theme?.mode === "dark"}
                              words={words}
                              full={full || (!!data?.annotation && data.navigation?.path === file.path)}
                              whitespace={whitespace}
                              review={data?.scope?.kind === "turn" && data.runId ? {
                                enabled: panelActive && draftAnnotations.ready && canAnnotate,
                                files: draftAnnotations.files.filter(({ codeReviewAnnotation }) =>
                                  codeReviewAnnotation && codeReviewAnnotation.runId === data.runId && codeReviewAnnotation.path === file.path),
                                target: data.navigation?.path === file.path ? data.annotation : undefined,
                                t,
                                save: (input) => yomni.services.call("reviewAnnotations", "save", { ...input, runId: data.runId, path: file.path }),
                                remove: (id) => yomni.services.call("reviewAnnotations", "remove", { id }),
                              } : undefined}
                            />
                          )}
                        </>
                      )}
                    </section>
                  ))
                )}
                {visibleFiles.length > 1 && index >= 0 && !data?.overview && (
                  <footer className="review-pagination">
                    <button
                      disabled={busy || index <= 0}
                      onClick={() => void act("file", visibleFiles[index - 1]!.path)}
                    >
                      <ChevronLeft />
                      {t("review.file.previous")}
                    </button>
                    <span>
                      {index + 1} / {visibleFiles.length}
                    </span>
                    <button
                      disabled={busy || index >= visibleFiles.length - 1}
                      onClick={() => void act("file", visibleFiles[index + 1]!.path)}
                    >
                      {t("review.file.next")}
                      <ChevronRight />
                    </button>
                  </footer>
                )}
              </Virtualizer>
              {showTree && (
                <aside className="review-files">
                  <NavigationResize
                    width={effectiveNavigationWidth}
                    maxWidth={() => (root.current?.clientWidth ?? 800) * 0.5}
                    onResize={setNavigationWidth}
                    label={t("review.files.resize")}
                  />
                  <label className="review-search">
                    <Search />
                    <input
                      aria-label={t("review.files.filterLabel")}
                      placeholder={t("review.files.filter")}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </label>
                  <FileNavigationTree
                    theme={snapshot.theme?.mode}
                    items={filteredFiles}
                    selected={file?.path}
                    label={t("review.files.label")}
                    onSelect={(path) => {
                      if (!busy) void act("file", path);
                    }}
                  />
                </aside>
              )}
            </div>
          </RetainedReview>
        </HighlightPool>
      </div>
    </ReviewTheme.Provider>
  );
}
