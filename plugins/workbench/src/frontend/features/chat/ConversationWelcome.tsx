import { workbenchServices } from "../../services";
import { domainProjectId } from "../../app/project-scope";
import { useEffect, useReducer, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ConversationWelcome as Welcome,
  InlineChoice,
} from "@anypal/ui/conversation-welcome";
import {
  Bot,
  Users,
  Code2,
  Compass,
  BookOpen,
  Sparkles,
} from "@anypal/ui/icons";
import {
  unwrapHostResult,
  type ConversationExecutorCatalog,
  type PluginUiDescriptor,
} from "@anypal/contracts";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { usePluginView } from "../plugin-ui/usePluginView";
import { PluginView } from "../plugin-ui/PluginView";
import { usePanels } from "../panels/PanelProvider";
import {
  composerDraftKey,
  readComposerDraft,
  subscribeComposerDraft,
  updateComposerDraft,
} from "../../app/composer-draft-store";

function WelcomeContribution({
  item,
  draftId,
  fallback,
}: {
  item: PluginUiDescriptor;
  draftId: string;
  fallback?: ReactNode;
}) {
  const { view, busy, act, error } = usePluginView(
    item.id,
    undefined,
    undefined,
    draftId,
    "",
    true,
  );
  if (error) return <p role="alert">扩展暂时无法加载，请检查插件状态后重试</p>;
  return !view?.hidden && view?.children.length ? (
    <div data-welcome-contribution={item.id}>
      <PluginView nodes={view.children} busy={busy} act={act} />
    </div>
  ) : (
    (fallback ?? null)
  );
}
export function ConversationWelcome({
  icon,
  title,
  projectSelector,
  projectId,
  sessionId,
  draftGeneration,
  disabled,
  className,
  executorEnabled = true,
  actions,
  contributionsEnabled = true,
}: {
  executorEnabled?: boolean;
  actions?: ReactNode;
  contributionsEnabled?: boolean;
  className?: string;
  icon: ReactNode;
  title: string;
  projectSelector?: ((variant: "inline" | "composer") => ReactNode) | undefined;
  projectId: string;
  sessionId?: string | undefined;
  draftGeneration: number;
  disabled?: boolean;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { descriptors, revisions } = usePluginUi();
  const panels = usePanels();
  const [catalog, setCatalog] = useState<ConversationExecutorCatalog>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, reload] = useReducer((value: number) => value + 1, 0);
  const [, redraw] = useReducer((value: number) => value + 1, 0);
  const key = composerDraftKey(projectId, sessionId);
  const selected = readComposerDraft(key).executor;
  const draftId = `${key}:${draftGeneration}`;
  useEffect(() => subscribeComposerDraft(key, redraw), [key]);
  useEffect(() => {
    if (!executorEnabled) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setError("");
    setCatalog(undefined);
    void workbenchServices()
      .executors.list(
        domainProjectId(projectId)
          ? { projectId: domainProjectId(projectId)! }
          : {},
      )
      .then((value) => {
        if (alive) setCatalog(value);
      })
      .catch(() => {
        if (alive)
          setError(
            zh ? "无法加载智能体，请重试" : "Could not load assistants. Retry.",
          );
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [projectId, revisions, retry, zh, executorEnabled]);
  const identity = (value: { source: string; id: string }) =>
    JSON.stringify([value.source, value.id]);
  const options = [...(catalog?.items ?? [])]
    .sort(
      (a, b) =>
        ({ default: 0, agent: 1, team: 2 })[a.kind] -
        { default: 0, agent: 1, team: 2 }[b.kind],
    )
    .map((item) => {
      const Icon = {
        bot: Bot,
        users: Users,
        code: Code2,
        compass: Compass,
        book: BookOpen,
        sparkles: Sparkles,
      }[item.icon ?? (item.kind === "team" ? "users" : "bot")];
      return {
        value: identity(item.reference),
        label: item.name,
        icon: <Icon size={15} />,
        group:
          item.kind === "default"
            ? undefined
            : item.kind === "team"
              ? zh
                ? "团队"
                : "Teams"
              : zh
                ? "智能体"
                : "Assistants",
      };
    });
  const value = selected
    ? identity(selected)
    : catalog?.items.find((item) => item.kind === "default") &&
      identity(
        catalog.items.find((item) => item.kind === "default")!.reference,
      );
  const slot = (name: "hero" | "context" | "body") =>
    descriptors
      .filter((item) => item.slot === `pal.conversation.welcome.${name}`)
      .filter(() => contributionsEnabled)
      .sort((a, b) => a.id.localeCompare(b.id));
  const render = (items: readonly PluginUiDescriptor[]) =>
    items.map((item) => (
      <WelcomeContribution
        key={`${draftId}:${item.id}`}
        item={item}
        draftId={draftId}
      />
    ));
  const heroes = slot("hero");
  return (
    <Welcome
      className={className ?? "empty-state"}
      icon={icon}
      title={title}
      hero={
        heroes.length ? (
          <WelcomeContribution
            key={`${draftId}:${heroes[0]!.id}`}
            item={heroes[0]!}
            draftId={draftId}
            fallback={<span className="mu-chat-empty-icon">{icon}</span>}
          />
        ) : undefined
      }
      context={
        <>
          {projectSelector && (
            <>
              {zh ? "在" : "In"}
              {projectSelector("inline")}
            </>
          )}
          {executorEnabled && (
            <>
              <span>{zh ? "用" : "with"}</span>
              <InlineChoice
                label={zh ? "选择智能体或团队" : "Choose an assistant or team"}
                value={value}
                options={options}
                loading={loading}
                disabled={!!disabled}
                placeholder={
                  selected ? (zh ? "重新选择" : "Choose again") : "PAL"
                }
                error={
                  error ||
                  (catalog?.unavailable.length
                    ? zh
                      ? "部分智能体未能加载，请检查插件后重试"
                      : "Some assistants could not load. Check their plugins and retry."
                    : "")
                }
                onChange={(next) => {
                  const item = catalog?.items.find(
                    (entry) => identity(entry.reference) === next,
                  );
                  if (item)
                    updateComposerDraft(key, {
                      executor:
                        item.kind === "default" ? undefined : item.reference,
                    });
                }}
                actions={[
                  ...(catalog?.managers ?? []).map((manager) => ({
                    label: zh
                      ? `管理${manager.title}`
                      : `Manage ${manager.title}`,
                    onSelect: () => {
                      if (manager.settingsId)
                        window.dispatchEvent(
                          new CustomEvent("pal.open-settings", {
                            detail: { pluginId: manager.settingsId },
                          }),
                        );
                      else if (manager.panelId)
                        panels.open(manager.panelId, manager.title);
                    },
                  })),
                  { label: zh ? "刷新列表" : "Refresh", onSelect: reload },
                ]}
              />
              <span>{zh ? "开始工作" : "start something"}</span>
            </>
          )}
          {render(slot("context"))}
        </>
      }
      body={
        <>
          {actions}
          {render(slot("body"))}
        </>
      }
    />
  );
}
