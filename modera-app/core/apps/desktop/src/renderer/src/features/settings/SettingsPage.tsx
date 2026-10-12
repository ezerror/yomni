import { hostSettingsStyle } from "@modera/plugin-sdk/react";
import { useEffect, useState } from "react";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarGroup,
  AnimatedSidebarItem,
  SettingsWorkspace,
  UiProvider,
} from "@modera/ui";
import "@modera/ui/styles.css";

import { PluginFrontend } from "../plugin-ui/PluginFrontend";

import {
  localizeMetadata,
  type PluginSettingsDescriptor,
} from "@modera/contracts";

import {
  Palette,
  Plug,
  SlidersHorizontal,
  Compass,
  Brain,
  TerminalSquare,
  BarChart3,
  Globe2,
  Box,
  type AppIcon,
} from "@modera/ui/icons";

import { useTranslation } from "react-i18next";

import type { ModelProfile } from "@modera/contracts";

import { ModelSettingsPage } from "./models/ModelSettingsPage";

import { GeneralSettings } from "./GeneralSettings";
import { ThemeSettings } from "./ThemeSettings";
import { NotificationSettings } from "../notifications/NotificationSettings";
import { Bell } from "@modera/ui/icons";

import "./settings.css";

import { PluginSettingsPage } from "./plugins/PluginSettingsPage";

export type SettingsSection =
  | "general"
  | "theme"
  | "models"
  | "plugins"
  | "notifications"
  | `plugin:${string}`;

interface Props {
  readonly initialPage?: string;
  readonly projectId: string;
  readonly sessionId?: string | undefined;

  readonly section: SettingsSection;

  readonly onSectionChange: (section: SettingsSection) => void;

  readonly onBack: () => void;

  readonly profiles: readonly ModelProfile[];

  readonly onProfilesChanged: () => Promise<void>;
}

export function SettingsPage({
  initialPage,
  projectId,
  sessionId,

  section,

  onSectionChange,

  onBack,

  profiles,

  onProfilesChanged,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");

  const [pages, setPages] = useState<readonly PluginSettingsDescriptor[]>([]);

  const [error, setError] = useState("");
  const [warmedPlugins, setWarmedPlugins] = useState<readonly string[]>([]);
  const [uiTheme, setUiTheme] = useState<"light" | "dark">(
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setUiTheme(
        document.documentElement.dataset.theme === "dark" ? "dark" : "light",
      );
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  const target = projectId;

  const zh = i18n.language.startsWith("zh");

  useEffect(() => {
    let alive = true;

    const refresh = () =>
      window.modera.plugins
        .settings(target, sessionId)
        .then((items) => {
          if (alive) {
            setPages(items);
            setError("");
          }
        })
        .catch((e) => {
          if (alive) setError(String(e));
        });

    void refresh();
    const unsubscribe = window.modera.plugins.onUiChanged(() => void refresh());
    return () => {
      unsubscribe();
      alive = false;
    };
  }, [target, sessionId]);

  useEffect(() => {
    const timers = pages.map((page, index) =>
      setTimeout(
        () =>
          setWarmedPlugins((current) =>
            current.includes(page.id) ? current : [...current, page.id],
          ),
        350 + index * 240,
      ),
    );
    return () => timers.forEach(clearTimeout);
  }, [pages]);

  const selected = pages.find((page) => section === `plugin:${page.id}`);
  const mountedPages = pages.filter(
    (page) => warmedPlugins.includes(page.id) || page.id === selected?.id,
  );
  const pluginIcon = (page: PluginSettingsDescriptor): AppIcon =>
    ({
      compass: Compass,
      brain: Brain,
      terminal: TerminalSquare,
      "chart-no-axes-column-increasing": BarChart3,
      globe: Globe2,
    })[page.icon ?? ""] ?? Box;
  const pluginItem = (page: PluginSettingsDescriptor) => {
    const Icon = pluginIcon(page);
    return (
      <AnimatedSidebarItem
        key={page.id}
        icon={<Icon size={18} />}
        active={section === `plugin:${page.id}`}
        onClick={() => onSectionChange(`plugin:${page.id}`)}
      >
        {localizeMetadata(page, i18n.language).title}
      </AnimatedSidebarItem>
    );
  };
  const workspacePages = pages.filter(
    (page) => !page.group || page.group === "workspace",
  );
  const connectionPages = pages.filter((page) => page.group === "connections");
  const statisticsPages = pages.filter((page) => page.group === "statistics");

  const sidebar = (
    <AnimatedSidebar
      className="settings-nav"
      aria-label={t("settings.sections")}
    >
      <AnimatedSidebarContent>
        <AnimatedSidebarGroup label={zh ? "偏好" : "Preferences"}>
          <AnimatedSidebarItem
            icon={<Bell size={18} />}
            active={section === "notifications"}
            onClick={() => onSectionChange("notifications")}
          >
            {zh ? "消息与通知" : "Notifications"}
          </AnimatedSidebarItem>
          <AnimatedSidebarItem
            icon={<SlidersHorizontal size={18} />}
            active={section === "general"}
            onClick={() => onSectionChange("general")}
          >
            {t("settings.general")}
          </AnimatedSidebarItem>
          <AnimatedSidebarItem
            icon={<Palette size={18} />}
            active={section === "theme"}
            onClick={() => onSectionChange("theme")}
          >
            {t("theme.title")}
          </AnimatedSidebarItem>
        </AnimatedSidebarGroup>
        <AnimatedSidebarGroup label={zh ? "工作台" : "Workspace"}>
          <AnimatedSidebarItem
            icon={<Plug size={18} />}
            active={section === "models"}
            onClick={() => onSectionChange("models")}
          >
            {t("settings.api")}
          </AnimatedSidebarItem>
          <AnimatedSidebarItem
            icon={<Plug size={18} />}
            active={section === "plugins"}
            onClick={() => onSectionChange("plugins")}
          >
            {t("plugins.title")}
          </AnimatedSidebarItem>
          {workspacePages.map(pluginItem)}
        </AnimatedSidebarGroup>
        {connectionPages.length > 0 && (
          <AnimatedSidebarGroup label={zh ? "连接" : "Connections"}>
            {connectionPages.map(pluginItem)}
          </AnimatedSidebarGroup>
        )}
        {statisticsPages.length > 0 && (
          <AnimatedSidebarGroup label={zh ? "统计" : "Statistics"}>
            {statisticsPages.map(pluginItem)}
          </AnimatedSidebarGroup>
        )}
      </AnimatedSidebarContent>
    </AnimatedSidebar>
  );

  return (
    <UiProvider
      theme={uiTheme}
      locale={zh ? "zh-CN" : "en"}
      className="desktop-settings-ui"
    >
      <style>{hostSettingsStyle}</style>
      <SettingsWorkspace
        title={t("navigation.settings")}
        sidebar={sidebar}
        onClose={onBack}
        closeLabel={t("settings.back")}
      >
        <div
          className={
            section.startsWith("plugin:")
              ? `settings-content plugin-settings-content${selected?.width === "wide" ? " plugin-settings-wide" : ""}`
              : section === "plugins"
                ? "settings-content settings-content-ui plugin-manager-content"
                : section === "general" ||
                    section === "theme" ||
                    section === "models"
                  ? "settings-content settings-content-ui"
                  : "settings-content"
          }
        >
          {mountedPages.map((page) => (
            <div
              className={`plugin-settings-layer${page.id === selected?.id ? " active" : ""}`}
              key={`${page.id}:${initialPage ?? ""}`}
              aria-hidden={page.id === selected?.id ? undefined : true}
            >
              <PluginFrontend
                panel
                prewarm
                request={{
                  kind: "settings",
                  ...(page.id === selected?.id && initialPage
                    ? { page: initialPage }
                    : {}),
                  id: page.id,
                  projectId: target,
                  ...(sessionId ? { sessionId } : {}),
                  locale: i18n.language,
                }}
              />
            </div>
          ))}
          {section.startsWith("plugin:") ? (
            error ? (
              <p role="alert">{error}</p>
            ) : null
          ) : section === "plugins" ? (
            <PluginSettingsPage
              key={`${projectId}:${initialPage ?? ""}`}
              projectId={projectId}
              sessionId={sessionId}
              initialPluginId={
                initialPage?.startsWith("plugin-details:")
                  ? initialPage.slice("plugin-details:".length)
                  : undefined
              }
            />
          ) : section === "notifications" ? (
            <NotificationSettings />
          ) : section === "theme" ? (
            <ThemeSettings />
          ) : section === "models" ? (
            <ModelSettingsPage
              profiles={profiles}

              onChanged={onProfilesChanged}
            />
          ) : (
            <GeneralSettings />
          )}
        </div>
      </SettingsWorkspace>
    </UiProvider>
  );
}
