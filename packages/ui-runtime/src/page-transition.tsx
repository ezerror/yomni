import * as React from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { PagePreparation } from "./page-preparation";
import { PreparationContext } from "./preparation-context";

const VisibilityContext = React.createContext(true);

/** Async surface loaders report preparation without owning navigation. */
export function usePagePreparation(pending: boolean, error?: unknown): void {
  const preparation = React.useContext(PreparationContext);
  const token = React.useRef({});
  React.useLayoutEffect(() => {
    preparation?.update(token.current, pending, error);
    return () => preparation?.remove(token.current);
  }, [preparation, pending, error]);
}

/** Native overlays must wait for the prepared page to become visible. */
export function usePageVisibility(): boolean {
  return React.useContext(VisibilityContext);
}

function PendingPage() {
  usePagePreparation(true);
  return null;
}

/** Collect readiness from a surface and its nested plugin contributions. */
export function SurfacePreparation({
  onReady,
  onError,
  children,
  visible = true,
}: {
  onReady(readyToPresent: () => boolean): void;
  onError(error: unknown): void;
  children: React.ReactNode;
  visible?: boolean;
}) {
  const callbacks = React.useRef({ onReady, onError });
  callbacks.current = { onReady, onError };
  const [preparation] = React.useState(
    () => new PagePreparation(
      () => callbacks.current.onReady((): boolean => {
        const { pending, error } = preparation.status();
        if (error != null) callbacks.current.onError(error);
        return !pending && error == null;
      }),
      (error) => callbacks.current.onError(error),
    ),
  );
  React.useLayoutEffect(() => {
    preparation.commit();
    return () => preparation.detach();
  }, [preparation]);
  return (
    <PreparationContext.Provider value={preparation}>
      <VisibilityContext.Provider value={visible}>
        <PageErrorBoundary onError={(error) => preparation.update(preparation, false, error)}>
          <React.Suspense fallback={<PendingPage />}>{children}</React.Suspense>
        </PageErrorBoundary>
      </VisibilityContext.Provider>
    </PreparationContext.Provider>
  );
}

class PageErrorBoundary extends React.Component<
  { children: React.ReactNode; onError: (error: unknown) => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type Page = {
  identity: object;
  id: string;
  key: string;
  scope: string;
  content: React.ReactNode;
};

function PageFrame({
  page,
  visible,
  children,
  onReady,
  onError,
}: {
  page: Page;
  visible: boolean;
  children: React.ReactNode;
  onReady: (page: Page) => void;
  onError: (page: Page, error: unknown) => void;
}) {
  const preparation = React.useMemo(
    () =>
      new PagePreparation(
        () => onReady(page),
        (error) => onError(page, error),
      ),
    [page],
  );
  React.useLayoutEffect(() => {
    preparation.commit();
    return () => preparation.detach();
  }, [preparation]);
  React.useLayoutEffect(() => {
    page.content = children;
  });
  return (
    <div
      data-page-frame={page.key}
      aria-hidden={!visible}
      style={{
        height: "100%",
        minHeight: 0,
        ...(visible
          ? {}
          : {
              position: "absolute",
              inset: 0,
              visibility: "hidden",
              pointerEvents: "none",
            }),
      }}
    >
      <PreparationContext.Provider value={preparation}>
        <VisibilityContext.Provider value={visible}>
          <PageErrorBoundary
            onError={(error) => {
              preparation.update(preparation, false, error);
              onError(page, error);
            }}
          >
            <React.Suspense fallback={<PendingPage />}>
              {children}
            </React.Suspense>
          </PageErrorBoundary>
        </VisibilityContext.Provider>
      </PreparationContext.Provider>
    </div>
  );
}

/** Retains only the displayed page while its next replacement prepares. */
export function PageTransition({
  pageKey,
  scopeKey = "",
  children,
  onVisibleChange,
  className,
  style,
}: {
  pageKey: string;
  scopeKey?: string;
  children: React.ReactNode;
  onVisibleChange?: (key: string) => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  const { i18n } = useTranslation();
  const [current, setCurrent] = React.useState<Page>();
  const [retry, setRetry] = React.useState(0);
  const [failure, setFailure] = React.useState<object>();
  const target = React.useMemo<Page>(
    () => ({
      identity: {},
      id: JSON.stringify([scopeKey, pageKey, retry]),
      key: pageKey,
      scope: scopeKey,
      content: children,
    }),
    [pageKey, scopeKey, retry],
  );
  const requested = React.useRef(target);
  requested.current = target;
  const notify = React.useRef(onVisibleChange);
  notify.current = onVisibleChange;
  React.useLayoutEffect(() => {
    setCurrent((page) => (page?.scope === scopeKey ? page : undefined));
  }, [scopeKey]);
  const shown = current?.scope === scopeKey ? current : undefined;
  const matches = shown?.id === target.id;
  const ready = React.useCallback((page: Page) => {
    if (requested.current !== page) return;
    setCurrent(page);
    notify.current?.(page.key);
  }, []);
  const failed = React.useCallback((page: Page, error: unknown) => {
    if (requested.current.id !== page.id) return;
    console.warn("Page could not be prepared", error);
    setFailure(requested.current.identity);
  }, []);
  const candidate =
    !matches && failure !== target.identity ? target : undefined;
  const pages = [shown, candidate].filter((page): page is Page => !!page);
  const external = shown?.content == null;
  const zh = i18n.language.startsWith("zh");
  return (
    <div
      className={className}
      style={{
        position: external ? "absolute" : "relative",
        ...(external ? { inset: 0, pointerEvents: "none" } : {}),
        height: "100%",
        minHeight: 0,
        ...style,
      }}
    >
      {pages.map((page) => (
        <PageFrame
          key={page.id}
          page={page}
          visible={page === shown}
          onReady={ready}
          onError={failed}
        >
          {page === shown && !matches ? page.content : children}
        </PageFrame>
      ))}
      {failure === target.identity && (
        <div
          role="alert"
          style={{
            position: "absolute",
            inset: "auto 16px 16px",
            pointerEvents: "auto",
          }}
        >
          {zh ? "页面暂时无法打开。" : "This page could not be opened."}{" "}
          <Button
            variant="quiet"
            size="small"
            onClick={() => setRetry((value) => value + 1)}
          >
            {zh ? "重试" : "Retry"}
          </Button>
        </div>
      )}
    </div>
  );
}
