import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ConversationWelcome as Welcome,
  ConversationWelcomeIdentity,
  InlineChoice,
} from "@yomni/ui/conversation-welcome";
import { ContributionDisclosure, OverflowActionBar } from "@yomni/ui/chat";
import type { PluginUiDescriptor } from "@yomni/contracts";
import { useActionBarLabels, useMountedUiSlot, useSlotOwnerNames } from "@yomni/ui-runtime";
import { usePluginView } from "@yomni/ui-runtime";
import { PluginView } from "@yomni/ui-runtime";
import { composerDraftKey } from "@yomni/plugin-sdk/composer-ui";
import { ConversationExecutorPicker } from "./ConversationExecutorPicker";

const heroPreference = "yomni.slot-layout.welcome-hero.v1";
const builtInHero = "yomni";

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
  const { i18n, t } = useTranslation();
  const contextLabels = useActionBarLabels("welcome");
  const zh = i18n.language.startsWith("zh");
  const heroes = useMountedUiSlot("yomni.app-conversations.welcome.hero");
  const heroNames = useSlotOwnerNames(heroes, projectId, sessionId);
  const contextItems = useMountedUiSlot("yomni.app-conversations.welcome.context");
  const bodyItems = useMountedUiSlot("yomni.app-conversations.welcome.body");
  const [heroChoice, setHeroChoice] = useState(() => localStorage.getItem(heroPreference));
  const draftId = `${composerDraftKey(projectId, sessionId)}:${draftGeneration}`;
  const slot = (name: "hero" | "context" | "body") =>
    (name === "hero" ? heroes : name === "context" ? contextItems : bodyItems)
      .filter(() => contributionsEnabled)
      .sort((a, b) => a.id.localeCompare(b.id));
  const render = (item: PluginUiDescriptor) => (
    <WelcomeContribution key={`${draftId}:${item.id}`} item={item} draftId={draftId} />
  );
  const heroItems = slot("hero");
  const contextContributions = slot("context");
  const bodyContributions = slot("body");
  const heroItem = heroChoice === builtInHero
    ? undefined
    : heroItems.find((item) => item.id === heroChoice) ?? heroItems[0];
  const identity = <ConversationWelcomeIdentity icon={icon} brand={brand} />;
  const chooseHero = (id: string) => {
    localStorage.setItem(heroPreference, id);
    setHeroChoice(id);
  };
  return (
    <Welcome
      className={className ?? "empty-state"}
      icon={icon}
      brand={brand}
      title={title}
      hero={
        heroItems.length > 0 && (
          <>
            {heroItem ? (
              <WelcomeContribution
                key={`${draftId}:${heroItem.id}`}
                item={heroItem}
                draftId={draftId}
                fallback={identity}
              />
            ) : identity}
            {(heroItems.length > 1 || heroChoice === builtInHero) && (
              <InlineChoice
                label={t("welcome.hero", "Welcome appearance")}
                value={heroItem?.id ?? builtInHero}
                options={[
                  { value: builtInHero, label: t("welcome.defaultHero", "Yomni") },
                  ...heroItems.map((item, index) => ({
                    value: item.id,
                    label: heroNames.get(item.owner) ||
                      `${contextLabels.unnamed} ${index + 1}`,
                  })),
                ]}
                onChange={chooseHero}
              />
            )}
          </>
        ) || undefined
      }
      context={
        projectSelector || executorEnabled || contextContributions.length ? (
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
            <OverflowActionBar
              labels={contextLabels}
              widthBudget={200}
              items={contextContributions.map((item) => ({
                id: item.id,
                children: render(item),
              }))}
            />
          </>
        ) : undefined
      }
      body={
        actions || bodyContributions.length ? (
          <>
            {actions}
            <ContributionDisclosure
              items={bodyContributions}
              visibleCount={2}
              render={render}
              moreLabel={(count) => t("welcome.showMore", { count, defaultValue: "Show {{count}} more" })}
              lessLabel={t("welcome.showLess", "Show fewer")}
            />
          </>
        ) : undefined
      }
    />
  );
}
