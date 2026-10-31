import { readPluginCatalog } from "../../app/plugin-catalog";
import { hostSettingsStyle } from "@anypal/plugin-sdk/react";
import { useEffect, useState } from "react";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarItem,
} from "@anypal/ui/animated-sidebar";
import { SettingsWorkspace } from "@anypal/ui/settings-workspace";
import { UiProvider } from "@anypal/ui/provider";
import { Button } from "@anypal/ui/primitives";
import "@anypal/ui/styles.css";

import { SettingsPage as SettingsContentPage } from "@anypal/ui/settings";
import {
  readThemePreferences,
  themePluginIdFor,
  THEME_CHANGE_EVENT,
} from "../../app/theme";

import { PluginFrontend } from "../plugin-ui/PluginFrontend";
import { PluginSettingsItemSlot } from "../plugin-ui/PluginUiPositionSlots";

import {
  localizeMetadata,
  type PluginSettingsDescriptor,
} from "@anypal/contracts";

import {
  Palette,
  Plug,
  SlidersHorizontal,
  Users,
  Compass,
  Brain,
  TerminalSquare,
  BarChart3,
  Globe2,
  Box,
  Folder,
  type AppIcon,
} from "@anypal/ui/icons";

import { useTranslation } from "react-i18next";

import type { ModelProfile } from "@anypal/contracts";

import { ModelSettingsPage } from "./models/ModelSettingsPage";

import { StorageSettings } from "./StorageSettings";
import { GeneralSettings } from "./GeneralSettings";
import { AccountSettings } from "../accounts/AccountSettings";
import { ThemeSettings } from "./ThemeSettings";
import { NotificationSettings } from "../notifications/NotificationSettings";
import { Bell } from "@anypal/ui/icons";

import "./settings.css";

export type SettingsSection =
  | "storage"
  | "general"
  | "theme"
  | "models"
  | "notifications"
  | "accounts"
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
  const [themePluginIds, setThemePluginIds] = useState<readonly string[]>([]);
  const [activeThemePlugin, setActiveThemePlugin] = useState(() =>
    themePluginIdFor(readThemePreferences()),
  );
  useEffect(() => {
    const refresh = () =>
      setActiveThemePlugin(themePluginIdFor(readThemePreferences()));
    window.addEventListener(THEME_CHANGE_EVENT, refresh);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, refresh);
  }, []);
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
      Promise.all([
        window.pal.plugins.settings(target, sessionId),
        readPluginCatalog(target),
      ])
        .then(([items, snapshot]) => {
          if (alive) {
            setPages(items);
            setThemePluginIds(
              snapshot.plugins
                .filter((item) => item.manifest.theme)
                .map((item) => item.manifest.id),
            );
            setError("");
          }
        })
        .catch((e) => {
          if (alive) setError(String(e));
        });

    void refresh();
    const unsubscribe = window.pal.plugins.onUiChanged(() => void refresh());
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
  const sidebar = (
    <AnimatedSidebar
      className="settings-nav"
      aria-label={t("settings.sections")}
    >
      <AnimatedSidebarContent>
        <div className="settings-nav-title">{t("navigation.settings")}</div>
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
        <AnimatedSidebarItem
          icon={<Plug size={18} />}
          active={section === "models"}
          onClick={() => onSectionChange("models")}
        >
          {t("settings.api")}
        </AnimatedSidebarItem>
        <AnimatedSidebarItem
          icon={<Folder size={18} />}
          active={section === "storage"}
          onClick={() => onSectionChange("storage")}
        >
          {zh ? "存储" : "Storage"}
        </AnimatedSidebarItem>
        {pages.map(pluginItem)}
        <AnimatedSidebarItem
          icon={<Users size={18} />}
          active={section === "accounts"}
          onClick={() => onSectionChange("accounts")}
        >
          {zh ? "用户账户" : "User accounts"}
        </AnimatedSidebarItem>
      </AnimatedSidebarContent>
    </AnimatedSidebar>
  );

  return (
    <UiProvider
      theme={uiTheme}
      locale={zh ? "zh-CN" : "en"}
      className="desktop-settings-ui mu-settings-codex"
    >
      <style>{hostSettingsStyle}</style>
      <SettingsWorkspace
        title={t("navigation.settings")}
        showHeader={false}
        sidebar={sidebar}
        onClose={onBack}
        closeLabel={t("settings.back")}
      >
        <div
          className={
            section.startsWith("plugin:")
              ? `settings-content plugin-settings-content${selected?.width === "wide" ? " plugin-settings-wide" : ""}`
              : section === "storage" ||
                  section === "general" ||
                  section === "theme" ||
                  section === "models" ||
                  section === "accounts"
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
              {page.renderMode === "host-injection" ? (
                themePluginIds.includes(page.id) &&
                activeThemePlugin !== page.id ? (
                  <SettingsContentPage
                    title={localizeMetadata(page, i18n.language).title}
                    description={
                      zh
                        ? "选择此插件主题后才能使用外观设置。"
                        : "Select this plugin's theme to use its appearance settings."
                    }
                  >
                    <Button
                      variant="outline"
                      onClick={() => onSectionChange("theme")}
                    >
                      {zh ? "选择主题" : "Choose theme"}
                    </Button>
                  </SettingsContentPage>
                ) : (
                  <div data-plugin-settings-host={page.id} />
                )
              ) : (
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
              )}
            </div>
          ))}
          {section.startsWith("plugin:") ? (
            error ? (
              <p role="alert">{error}</p>
            ) : null
          ) : section === "storage" ? (
            <StorageSettings />
          ) : section === "accounts" ? (
            <AccountSettings />
          ) : section === "notifications" ? (
            <NotificationSettings />
          ) : section === "theme" ? (
            <>
              <ThemeSettings />
              <PluginSettingsItemSlot section="theme" />
            </>
          ) : section === "models" ? (
            <ModelSettingsPage
              key={initialPage ?? ""}
              initialPage={initialPage}
              profiles={profiles}
              onChanged={onProfilesChanged}
            />
          ) : (
            <>
              <GeneralSettings />
              <PluginSettingsItemSlot section="general" />
            </>
          )}
        </div>
      </SettingsWorkspace>
    </UiProvider>
  );
}
