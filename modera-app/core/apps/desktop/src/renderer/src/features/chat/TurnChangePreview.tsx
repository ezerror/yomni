import { PopoverMorph } from "@modera/ui";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";

const HostPanelRenderer = lazy(() =>
  import("../plugin-ui/HostPanelRenderer").then((module) => ({
    default: module.HostPanelRenderer,
  })),
);
/** Keep preview loading and permissions in the provider's existing panel lifecycle. */
export function TurnChangePreview({
  panelId,
  owner,
  resource,
  children,
}: {
  panelId: string;
  owner: string;
  resource?: string | undefined;
  children: ReactNode;
}) {
  const { projectId, sessionId } = usePluginUi();
  const { i18n } = useTranslation();
  const trigger = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const loading = (
    <p role="status">
      {i18n.language.startsWith("zh") ? "正在加载差异…" : "Loading diff…"}
    </p>
  );
  const clear = () => clearTimeout(timer.current);
  const close = () => {
    clear();
    timer.current = setTimeout(() => setOpen(false), 180);
  };
  const show = () => {
    clear();
    if (resource && projectId && sessionId)
      timer.current = setTimeout(() => setOpen(true), 350);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    clearTimeout(timer.current);
    setOpen(false);
  }, [resource, projectId, sessionId]);
  return (
    <div
      ref={trigger}
      className="turn-changes-preview-trigger"
      onMouseEnter={show}
      onMouseLeave={close}
      onFocus={show}
      onBlur={close}
      onClick={() => {
        clear();
        setOpen(false);
      }}
    >
      {children}
      {resource && (
        <PopoverMorph
          open={open}
          onOpenChange={(value) => {
            clear();
            setOpen(value);
          }}
          anchor={trigger.current?.firstElementChild as HTMLElement | null}
          align="start"
          placement="above-start"
          className="turn-changes-preview-popover"
        >
          <div
            className="turn-changes-preview-content"
            onMouseEnter={clear}
            onMouseLeave={close}
            onFocus={clear}
            onBlur={close}
            onClick={(event) => event.stopPropagation()}
            role="region"
            aria-label={
              i18n.language.startsWith("zh")
                ? "文件差异预览"
                : "File diff preview"
            }
            tabIndex={0}
          >
            <Suspense fallback={loading}>
              <HostPanelRenderer
                owner={owner}
                loadingFallback={loading}
                errorFallback={
                  i18n.language.startsWith("zh")
                    ? "暂时无法预览，请点击文件查看变更。"
                    : "Preview unavailable. Open the file to review changes."
                }
                request={{
                  id: panelId,
                  projectId,
                  sessionId,
                  locale: i18n.language,
                  resource,
                }}
              />
            </Suspense>
          </div>
        </PopoverMorph>
      )}
    </div>
  );
}
