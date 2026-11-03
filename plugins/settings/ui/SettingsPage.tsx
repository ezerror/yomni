import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  scopedPlugins,
  observePluginChanges,
} from "@anypal/plugin-sdk/application-clients";
import { hostSettingsStyle } from "@anypal/plugin-sdk/react";
import {
  localizeMetadata,
  type PluginSlotItem,
  type PluginSettingsDescriptor,
} from "@anypal/contracts";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarItem,
} from "@anypal/ui/animated-sidebar";
import { SettingsWorkspace } from "@anypal/ui/settings-workspace";
import { UiProvider } from "@anypal/ui/provider";
import {
  Box,
  Bell,
  Palette,
  Plug,
  SlidersHorizontal,
  Users,
  Folder,
  Globe2,
  ShieldCheck,
} from "@anypal/ui/icons";
import {
  PluginFrontend,
  PluginSettingsItemSlot,
  useApplicationContributions,
} from "@anypal/ui-runtime";
import {
  readThemePreferences,
  themePluginIdFor,
  THEME_CHANGE_EVENT,
} from "@anypal/ui-runtime/theme";
import { readPluginCatalog } from "./catalog";
import { GeneralSettings } from "./GeneralSettings";
import { ThemeSettings } from "./ThemeSettings";
import "./settings.css";

export type SettingsSection = string;
export interface SettingsProps {
  locale?: string | undefined;
  projectId?: string | undefined;
  sessionId?: string | undefined;
  initialPage?: string | undefined;
  section?: string | undefined;
  onSectionChange?: ((section: string) => void) | undefined;
  onBack?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
}
const icons = {
  bell: Bell,
  palette: Palette,
  plug: Plug,
  settings: SlidersHorizontal,
  users: Users,
  folder: Folder,
  globe: Globe2,
  shield: ShieldCheck,
};
const sectionId = (item: PluginSlotItem) => {
  const props = item.content.props as Record<string, unknown> | undefined;
  return typeof props?.sectionId === "string" ? props.sectionId : item.id;
};

/** Section registration and component loading use the same public slot lifetime. */
export function SettingsPage(props: SettingsProps) {
  const platform = useApplicationPlatform();
  const { t, i18n } = useTranslation("core");
  const { projectId = "", sessionId, initialPage } = props;
  const locale = props.locale ?? i18n.language;
  const [section, setSection] = useState(props.section ?? "general");
  useEffect(() => {
    if (props.section !== undefined) setSection(props.section);
  }, [props.section]);
  const choose = (next: string) => {
    setSection(next);
    props.onSectionChange?.(next);
  };
  const close = props.onClose ?? props.onBack;
  const [pages, setPages] = useState<readonly PluginSettingsDescriptor[]>([]);
  const [themeIds, setThemeIds] = useState<readonly string[]>([]);
  const [activeTheme, setActiveTheme] = useState(() =>
    themePluginIdFor(readThemePreferences()),
  );
  const [theme, setTheme] = useState<"light" | "dark">(
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  const [error, setError] = useState(false);
  const context = useMemo(
    () => ({ locale, projectId, sessionId: sessionId ?? "" }),
    [locale, projectId, sessionId],
  );
  const sections = useApplicationContributions({
    slot: "pal.settings.sections",
    context,
  });
  useEffect(() => {
    let active = true;
    const refresh = () =>
      Promise.all([
        scopedPlugins(projectId, sessionId, platform).settings(),
        readPluginCatalog(platform, projectId),
      ])
        .then(([found, catalog]) => {
          if (active) {
            setPages(found);
            setThemeIds(
              catalog.plugins
                .filter((item) => item.manifest.theme)
                .map((item) => item.manifest.id),
            );
            setError(false);
          }
        })
        .catch(() => {
          if (active) setError(true);
        });
    void refresh();
    const stop = observePluginChanges(() => void refresh(), platform);
    return () => {
      active = false;
      stop();
    };
  }, [projectId, sessionId]);
  useEffect(() => {
    const sync = () => setActiveTheme(themePluginIdFor(readThemePreferences()));
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    const observer = new MutationObserver(() =>
      setTheme(
        document.documentElement.dataset.theme === "dark" ? "dark" : "light",
      ),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, sync);
      observer.disconnect();
    };
  }, []);
  const items = [...sections.items].sort(
    (a, b) => Number(a.content.order ?? 0) - Number(b.content.order ?? 0),
  );
  const selected = items.find((item) => sectionId(item) === section);
  const pluginPage = pages.find((page) => section === `plugin:${page.id}`);
  const [visited, setVisited] = useState<readonly string[]>([]);
  useEffect(() => {
    if (pluginPage)
      setVisited((current) =>
        current.includes(pluginPage.id) ? current : [...current, pluginPage.id],
      );
  }, [pluginPage?.id]);
  const sidebar = (
    <AnimatedSidebar
      className="settings-nav"
      aria-label={t("settings.sections")}
    >
      <AnimatedSidebarContent>
        <div className="settings-nav-title">{t("navigation.settings")}</div>
        {[
          {
            id: "general",
            title: t("settings.general"),
            icon: SlidersHorizontal,
          },
          { id: "theme", title: t("theme.title"), icon: Palette },
        ].map((item) => (
          <AnimatedSidebarItem
            key={item.id}
            icon={<item.icon size={18} />}
            active={section === item.id}
            onClick={() => choose(item.id)}
          >
            {item.title}
          </AnimatedSidebarItem>
        ))}
        {items.map((item) => {
          const localized = localizeMetadata(
            item.content as {
              title: string;
              locales?: Readonly<Record<string, { title?: string }>>;
            },
            locale,
          );
          const Icon =
            icons[String(item.content.icon) as keyof typeof icons] ?? Box;
          return (
            <AnimatedSidebarItem
              key={item.id}
              icon={<Icon size={18} />}
              active={section === sectionId(item)}
              onClick={() => choose(sectionId(item))}
            >
              {localized.title}
            </AnimatedSidebarItem>
          );
        })}
        {pages.map((page) => (
          <AnimatedSidebarItem
            key={page.id}
            icon={<Box size={18} />}
            active={section === `plugin:${page.id}`}
            onClick={() => choose(`plugin:${page.id}`)}
          >
            {localizeMetadata(page, locale).title}
          </AnimatedSidebarItem>
        ))}
      </AnimatedSidebarContent>
    </AnimatedSidebar>
  );
  return (
    <UiProvider
      theme={theme}
      locale={locale.startsWith("zh") ? "zh-CN" : "en"}
      className="desktop-settings-ui mu-settings-codex"
    >
      <style>{hostSettingsStyle}</style>
      <SettingsWorkspace
        title={t("navigation.settings")}
        showHeader={false}
        sidebar={sidebar}
        {...(close ? { onClose: close } : {})}
        closeLabel={t("settings.back")}
      >
        <div
          className={`settings-content ${pluginPage ? `plugin-settings-content${pluginPage.width === "wide" ? " plugin-settings-wide" : ""}` : "settings-content-ui"}`}
        >
          {(error || sections.error) && (
            <p role="alert">
              {locale.startsWith("zh")
                ? "部分设置页不可用，请重新打开设置。"
                : "Some settings pages are unavailable. Reopen settings to try again."}
            </p>
          )}
          {section === "general" && (
            <>
              <GeneralSettings />
              <PluginSettingsItemSlot section="general" />
            </>
          )}
          {section === "theme" && (
            <>
              <ThemeSettings />
              <PluginSettingsItemSlot section="theme" />
            </>
          )}
          {selected &&
            sections.render([selected], {
              ...props,
              locale,
              projectId,
              sessionId,
              initialPage,
              onClose: close,
            })}
          {pages
            .filter(
              (page) => visited.includes(page.id) || pluginPage?.id === page.id,
            )
            .map((page) => (
              <div
                className={`plugin-settings-layer${pluginPage?.id === page.id ? " active" : ""}`}
                key={`${page.id}:${initialPage ?? ""}`}
                aria-hidden={pluginPage?.id === page.id ? undefined : true}
              >
                {page.renderMode === "host-injection" ? (
                  (!themeIds.includes(page.id) || activeTheme === page.id) && (
                    <div data-plugin-settings-host={page.id} />
                  )
                ) : (
                  <PluginFrontend
                    panel
                    prewarm
                    request={{
                      kind: "settings",
                      id: page.id,
                      projectId: projectId || null,
                      ...(sessionId ? { sessionId } : {}),
                      locale,
                      ...(initialPage ? { page: initialPage } : {}),
                    }}
                  />
                )}
              </div>
            ))}
        </div>
      </SettingsWorkspace>
    </UiProvider>
  );
}

export default SettingsPage;
