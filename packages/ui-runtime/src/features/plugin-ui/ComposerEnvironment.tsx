import { domainUiRequest } from "../../scope";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { MenuSurface } from "@yomni/ui/menu";
import { PopoverMorph } from "@yomni/ui/popover-morph";
import { Tooltip } from "@yomni/ui/tooltip";
import { Settings } from "@yomni/ui/icons";
import { OverflowActionBar } from "@yomni/ui/chat";
import type { PluginUiDescriptor, PluginUiView } from "@yomni/contracts";
import { useActionBarLabels, useSlotOwnerNames } from "../../action-bar-labels";
import { usePluginUi, useMountedUiSlot } from "./PluginUiProvider";
import { ComposerContribution } from "./ComposerContribution";
import { ComposerWorkspaceLocation } from "./ComposerWorkspaceLocation";
import { PluginView } from "./PluginView";
import {
  environmentRefreshKey,
  loadEnvironmentViews,
} from "./composer-environment";

const environmentSlot = "yomni.app-conversations.composer-environment";

/** Trusted controls in the environment bar operate on the current conversation. */
export function ComposerSessionEnvironment({
  projectId,
  sessionId: conversationId,
  prepareSession,
  onAction,
}: {
  projectId: string;
  sessionId?: string | undefined;
  prepareSession?: (() => Promise<string | undefined>) | undefined;
  onAction?: ((action: Promise<boolean>) => void) | undefined;
}) {
  const { i18n } = useTranslation();
  const labels = useActionBarLabels("environment");
  const [draftSessionId, setDraftSessionId] = useState<string>();
  const sessionId = conversationId ?? draftSessionId ?? "";
  const items = useMountedUiSlot(environmentSlot, { projectId, sessionId }).filter(
    (item) => item.hostRenderer,
  );
  const shouldPrepare = !sessionId && !!prepareSession && items.length > 0;
  const prepare = useEffectEvent(() => prepareSession?.());
  useEffect(() => {
    if (!shouldPrepare) return;
    let active = true;
    void prepare()
      ?.then((id) => {
        if (active && id) setDraftSessionId(id);
      })
      .catch((cause) => console.warn("Could not prepare conversation environment", cause));
    return () => {
      active = false;
    };
  }, [projectId, shouldPrepare]);
  const names = useSlotOwnerNames(items, projectId, sessionId, "grouped");
  const errorMessage = i18n.language.startsWith("zh")
    ? "无法加载环境控件，请检查插件状态后重试"
    : "Could not load the environment control. Check the plugin and retry.";
  if (!sessionId) return null;
  return (
    <OverflowActionBar
      className="composer-environment-bar"
      placement="above-end"
      widthBudget={320}
      preferenceKey="yomni.slot-layout.composer-environment.v1"
      editorGroup={{ title: labels.edit, order: 5 }}
      labels={labels}
      items={items.map((item) => ({
        id: item.id,
        label: names.get(item.owner),
        children: (
          <ComposerContribution
            key={`${projectId}:${sessionId}:${item.id}`}
            item={item}
            className="composer-environment-control"
            sessionId={sessionId}
            errorMessage={errorMessage}
            onAction={onAction}
          />
        ),
      }))}
    />
  );
}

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
  const { revisions, resolveProjectId } = usePluginUi({ select: "updates" });
  const descriptors = useMountedUiSlot(environmentSlot, {
    projectId,
    sessionId,
    active: !sessionId,
  }).filter((item) => !item.hostRenderer);
  const [items, setItems] = useState<readonly PluginUiDescriptor[]>([]);
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<Record<string, PluginUiView>>({});
  const [loadedProject, setLoadedProject] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  const refreshKey = environmentRefreshKey(descriptors, revisions);
  const currentDescriptors = useRef(descriptors);
  currentDescriptors.current = descriptors;
  useEffect(() => {
    const version = ++generation.current;
    const contributions = sessionId ? [] : currentDescriptors.current;
    const load = async () => {
      const result = await loadEnvironmentViews(contributions, (item) =>
        platform.ui.uiRequest(
          domainUiRequest(
            {
              id: item.id,
              projectId,
              sessionId,
              locale: i18n.language,
            },
            resolveProjectId,
          ),
        ),
      );
      if (version === generation.current) {
        setLoadedProject(projectId);
        setItems(contributions);
        setViews(result.views);
        setError(
          result.failed
            ? i18n.language.startsWith("zh")
              ? "无法加载环境设置，请检查插件状态并重试"
              : "Could not load environment settings. Check the plugin and retry."
            : "",
        );
      }
    };
    void load();
    const configure = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!contributions.some((item) => item.id === id)) return;
      setOpen(true);
      void load();
    };
    window.addEventListener("yomni.composer-configure", configure);
    return () => {
      ++generation.current;
      window.removeEventListener("yomni.composer-configure", configure);
    };
  }, [
    projectId,
    sessionId,
    i18n.language,
    refreshKey,
    platform,
    resolveProjectId,
  ]);
  useEffect(() => {
    setOpen(false);
    setError("");
  }, [projectId]);
  const currentItems = loadedProject === projectId ? items : [];
  if (sessionId || (!currentItems.length && !projectId)) return null;
  const title = i18n.language.startsWith("zh")
    ? "执行环境"
    : "Execution environment";
  const choosing = currentItems.some((item) =>
    views[item.id]?.children.some((node) => node.type === "choice-list"),
  );
  return (
    <>
      <Tooltip content={title}>
        <Button
          size="icon"
          variant="quiet"
          className="composer-environment-trigger"
          ref={anchor}
          aria-label={title}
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
        className="composer-environment-popover yomni-menu-popover yomni-menu-dropdown"
      >
        <MenuSurface
          role="dialog"
          aria-label={title}
          className="composer-environment"
          style={{
            boxSizing: "border-box",
            width: "100%",
            maxHeight: "65vh",
            overflowY: "auto",
          }}
        >
          {!choosing && (
            <strong>
              {(currentItems.length === 1 &&
                views[currentItems[0]!.id]?.title) ||
                title}
            </strong>
          )}
          {open && !choosing && projectId && (
            <ComposerWorkspaceLocation key={projectId} projectId={projectId} />
          )}
          {loadedProject === projectId && error && <p role="alert">{error}</p>}
          {currentItems.map((item) => (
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
                    const version = generation.current;
                    setBusy(true);
                    setError("");
                    try {
                      const view = await platform.ui.uiRequest(
                        domainUiRequest(
                          {
                            id: item.id,
                            projectId,
                            sessionId,
                            locale: i18n.language,
                            action: {
                              id,
                              ...(value !== undefined ? { value } : {}),
                            },
                          },
                          resolveProjectId,
                        ),
                      );
                      if (version !== generation.current) return false;
                      setViews((current) => ({ ...current, [item.id]: view }));
                      window.dispatchEvent(new Event("yomni.composer-state"));
                      return true;
                    } catch {
                      if (version === generation.current)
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
