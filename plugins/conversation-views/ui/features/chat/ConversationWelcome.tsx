import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ConversationWelcome as Welcome,
  ConversationWelcomeIdentity,
} from "@yomni/ui/conversation-welcome";
import type { PluginUiDescriptor } from "@yomni/contracts";
import { useMountedUiSlot } from "@yomni/ui-runtime";
import { usePluginView } from "@yomni/ui-runtime";
import { PluginView } from "@yomni/ui-runtime";
import { composerDraftKey } from "@yomni/plugin-sdk/composer-ui";
import { ConversationExecutorPicker } from "./ConversationExecutorPicker";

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
  brand,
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
  brand?: ReactNode;
  title?: string | undefined;
  projectSelector?: ((variant: "inline" | "composer") => ReactNode) | undefined;
  projectId: string;
  sessionId?: string | undefined;
  draftGeneration: number;
  disabled?: boolean;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const heroes = useMountedUiSlot("yomni.app-conversations.welcome.hero");
  const contextItems = useMountedUiSlot("yomni.app-conversations.welcome.context");
  const bodyItems = useMountedUiSlot("yomni.app-conversations.welcome.body");
  const draftId = `${composerDraftKey(projectId, sessionId)}:${draftGeneration}`;
  const slot = (name: "hero" | "context" | "body") =>
    (name === "hero" ? heroes : name === "context" ? contextItems : bodyItems)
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
  const heroItems = slot("hero");
  return (
    <Welcome
      className={className ?? "empty-state"}
      icon={icon}
      brand={brand}
      title={title}
      hero={
        heroItems.length ? (
          <WelcomeContribution
            key={`${draftId}:${heroItems[0]!.id}`}
            item={heroItems[0]!}
            draftId={draftId}
            fallback={<ConversationWelcomeIdentity icon={icon} brand={brand} />}
          />
        ) : undefined
      }
      context={
        projectSelector || executorEnabled || slot("context").length ? (
          <>
            {projectSelector && (
              <>
                {zh ? "在" : "In"}
                {projectSelector("inline")}
              </>
            )}
            {executorEnabled && (
              <>
                {projectSelector && <span>{zh ? "用" : "with"}</span>}
                <ConversationExecutorPicker
                  variant="inline"
                  projectId={projectId}
                  sessionId={sessionId}
                  disabled={disabled}
                />
                {projectSelector && (
                  <span>{zh ? "开始工作" : "start something"}</span>
                )}
              </>
            )}
            {render(slot("context"))}
          </>
        ) : undefined
      }
      body={
        actions || slot("body").length ? (
          <>
            {actions}
            {render(slot("body"))}
          </>
        ) : undefined
      }
    />
  );
}
