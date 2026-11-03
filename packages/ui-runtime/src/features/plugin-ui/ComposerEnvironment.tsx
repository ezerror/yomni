import { domainUiRequest } from "../../scope";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@anypal/ui/primitives";
import { MenuSurface } from "@anypal/ui/menu";
import { PopoverMorph } from "@anypal/ui/popover-morph";
import { Tooltip } from "@anypal/ui/tooltip";
import { Settings } from "@anypal/ui/icons";
import type { PluginUiDescriptor, PluginUiView } from "@anypal/contracts";
import { usePluginUi, useUiPosition } from "./PluginUiProvider";
import { PluginView } from "./PluginView";

/** Generic project environment controls. Repository policy lives in plugins. */
export function ComposerEnvironment({
  projectId,
  sessionId = "",
  disabled,
}: {
  projectId: string;
  sessionId?: string;
  disabled: boolean;
}) {
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation();
  const { revisions } = usePluginUi();
  const descriptors = useUiPosition("pal.composer.environment", {
    projectId,
    sessionId,
    active: !sessionId,
  });
  const [items, setItems] = useState<readonly PluginUiDescriptor[]>([]);
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<Record<string, PluginUiView>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  useEffect(() => {
    const version = ++generation.current;
    const load = async () => {
      try {
        const contributions = sessionId ? [] : descriptors;
        const pairs = await Promise.all(
          contributions.map(
            async (item) =>
              [
                item.id,
                await platform.ui.uiRequest(
                  domainUiRequest({
                    id: item.id,
                    projectId,
                    sessionId,
                    locale: i18n.language,
                  }),
                ),
              ] as const,
          ),
        );
        if (version === generation.current) {
          setItems(contributions);
          setViews(Object.fromEntries(pairs));
          setError("");
        }
      } catch {
        if (version === generation.current)
          setError(
            i18n.language.startsWith("zh")
              ? "无法加载环境设置，请检查插件状态并重试"
              : "Could not load environment settings. Check the plugin and retry.",
          );
      }
    };
    void load();
    const configure = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (items.some((item) => item.id === id)) setOpen(true);
      void load();
    };
    window.addEventListener("pal.composer-configure", configure);
    return () => {
      ++generation.current;
      window.removeEventListener("pal.composer-configure", configure);
    };
  }, [
    projectId,
    sessionId,
    i18n.language,
    revisions,
    descriptors,
    items.map((item) => item.id).join(","),
  ]);
  useEffect(() => {
    setOpen(false);
    setError("");
  }, [projectId]);
  if (!items.length) return null;
  return (
    <>
      <Tooltip
        content={
          i18n.language.startsWith("zh")
            ? "配置本地环境"
            : "Configure local environment"
        }
      >
        <Button
          size="icon"
          variant="quiet"
          className="composer-environment-trigger"
          ref={anchor}
          aria-label={
            i18n.language.startsWith("zh")
              ? "配置本地环境"
              : "Configure local environment"
          }
          aria-expanded={open}
          aria-haspopup="dialog"
          disabled={disabled}
          onClick={() => setOpen((value) => !value)}
        >
          <Settings size={15} />
        </Button>
      </Tooltip>
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={anchor.current}
        placement="above-end"
        className="composer-environment-popover mu-menu-popover mu-menu-dropdown"
      >
        <MenuSurface
          role="dialog"
          aria-label={
            i18n.language.startsWith("zh")
              ? "配置本地环境"
              : "Configure local environment"
          }
          className="composer-environment"
          style={{
            boxSizing: "border-box",
            width: "100%",
            maxHeight: "65vh",
            overflowY: "auto",
          }}
        >
          {!items.some((item) =>
            views[item.id]?.children.some(
              (node) => node.type === "choice-list",
            ),
          ) && (
            <strong>
              {(items.length === 1 && views[items[0]!.id]?.title) ||
                (i18n.language.startsWith("zh")
                  ? "配置本地环境"
                  : "Configure local environment")}
            </strong>
          )}
          {error && <p role="alert">{error}</p>}
          {items.map((item) => (
            <section
              key={item.id}
              data-plugin-environment={item.id}
              aria-label={views[item.id]?.title}
            >
              {views[item.id] && (
                <PluginView
                  nodes={views[item.id]!.children}
                  busy={busy || disabled}
                  act={async (id, value) => {
                    if (busy || disabled) return false;
                    setBusy(true);
                    setError("");
                    try {
                      const view = await platform.ui.uiRequest(
                        domainUiRequest({
                          id: item.id,
                          projectId,
                          sessionId,
                          locale: i18n.language,
                          action: {
                            id,
                            ...(value !== undefined ? { value } : {}),
                          },
                        }),
                      );
                      setViews((current) => ({ ...current, [item.id]: view }));
                      window.dispatchEvent(new Event("pal.composer-state"));
                      return true;
                    } catch {
                      setError(
                        i18n.language.startsWith("zh")
                          ? "设置未保存，请重试"
                          : "Setting was not saved. Please retry.",
                      );
                      return false;
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              )}
            </section>
          ))}
        </MenuSurface>
      </PopoverMorph>
    </>
  );
}
