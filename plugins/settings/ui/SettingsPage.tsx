import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  scopedPlugins,
  observePluginChanges,
  affectsPluginDeclarations,
} from "@yomni/plugin-sdk/application-clients";
import { hostSettingsStyle } from "@yomni/plugin-sdk/react";
import {
  localizeMetadata,
  type PluginSlotItem,
  type PluginSettingsDescriptor,
} from "@yomni/contracts";
import { SettingsWorkspace } from "@yomni/ui/settings-workspace";
import { UiProvider } from "@yomni/ui/provider";
import { Select } from "@yomni/ui/primitives";
import { requestSettingsNavigation } from "@yomni/ui/settings";
import { Palette, SlidersHorizontal, resolveAppIcon } from "@yomni/ui/icons";
import {
  PluginFrontend,
  PluginSettingsItemSlot,
  useApplicationContributions,
} from "@yomni/ui-runtime";
import {
  readThemePreferences,
  themePluginIdFor,
  THEME_CHANGE_EVENT,
} from "@yomni/ui-runtime/theme";
import { createLatestRefresh } from "@yomni/ui-runtime/latest-refresh";
import { readPluginCatalog } from "./catalog";
import { GeneralSettings } from "./GeneralSettings";
import { ThemeSettings } from "./ThemeSettings";
import {
  SettingsNavigation,
  type SettingsNavigationItem,
} from "./SettingsNavigation";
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
  const [{ section: requestedSection, sectionPage }, setRoute] = useState({
    section: props.section ?? "general",
    sectionPage: undefined as string | undefined,
  });
  useEffect(() => {
    const next = props.section;
    if (next === undefined) return;
    // The parent echoes section changes. Retain the destination supplied by the slot.
    setRoute((current) =>
      current.section === next
        ? current
        : { section: next, sectionPage: undefined },
    );
  }, [props.section]);
  const choose = (next: string, page?: string) => {
    if (next === section) return;
    requestSettingsNavigation(() => {
      setRoute({ section: next, sectionPage: page });
      props.onSectionChange?.(next);
    });
  };
  const close = props.onClose ?? props.onBack;
  const [pages, setPages] = useState<readonly PluginSettingsDescriptor[]>([]);
  const [pagesReady, setPagesReady] = useState(false);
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
    slot: "yomni.settings.sections",
    context,
  });
  const generalPanels = useApplicationContributions({
    slot: "yomni.settings.general.panels",
    context,
    active:
      requestedSection === "general" ||
      (sections.ready &&
        requestedSection !== "theme" &&
        !requestedSection.startsWith("plugin:") &&
        !sections.items.some((item) => sectionId(item) === requestedSection)),
  });
  // A section moved into General keeps its original deep link.
  const section = generalPanels.items.some(
    (item) => sectionId(item) === requestedSection,
  )
    ? "general"
    : requestedSection;
  const panels = [...generalPanels.items].sort(
    (a, b) => Number(a.content.order ?? 0) - Number(b.content.order ?? 0),
  );
  const renderPanels = (top: boolean) => {
    const group = panels.filter(
      (item) => (item.content.placement === "top") === top,
    );
    return group.length
      ? generalPanels.render(group, { locale, projectId, sessionId })
      : null;
  };
  useEffect(() => {
    const refresh = createLatestRefresh(async (isCurrent) => {
      try {
        const [found, catalog] = await Promise.all([
          scopedPlugins(projectId, sessionId, platform).settings(),
          readPluginCatalog(platform, projectId),
        ]);
        if (!isCurrent()) return;
        setPages(found);
        setPagesReady(true);
        setThemeIds(
          catalog.plugins
            .filter((item) => item.manifest.theme)
            .map((item) => item.manifest.id),
        );
        setError(false);
      } catch {
        if (isCurrent()) setError(true);
      }
    });
    void refresh.refresh();
    const stop = observePluginChanges((event) => {
      if (affectsPluginDeclarations(event)) void refresh.refresh();
    }, platform);
    return () => {
      refresh.dispose();
      stop();
    };
  }, [platform, projectId, sessionId]);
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
  const navigationEntries: SettingsNavigationItem[] = [
    {
      id: "builtin:general",
      section: "general",
      label: t("settings.general"),
      icon: <SlidersHorizontal size={16} />,
    },
    {
      id: "builtin:theme",
      section: "theme",
      label: t("theme.title"),
      icon: <Palette size={16} />,
    },
    ...items.map((item) => {
      const localized = localizeMetadata(
        item.content as {
          title: string;
          locales?: Readonly<Record<string, { title?: string }>>;
        },
        locale,
      );
      const Icon = resolveAppIcon(String(item.content.icon ?? "box"));
      return {
        id: `slot:${item.id}`,
        section: sectionId(item),
        label: localized.title,
        icon: <Icon size={16} />,
      };
    }),
    ...pages.map((page) => {
      const Icon = resolveAppIcon(page.icon);
      return {
        id: `page:${page.id}`,
        section: `plugin:${page.id}`,
        label: localizeMetadata(page, locale).title,
        icon: <Icon size={16} />,
      };
    }),
  ];
  const sidebar = (
    <SettingsNavigation
      entries={navigationEntries}
      section={section}
      locale={locale}
      onSelect={choose}
      ready={pagesReady && sections.ready}
    />
  );
  return (
    <UiProvider
      theme={theme}
      locale={locale.startsWith("zh") ? "zh-CN" : "en"}
      className="desktop-settings-ui yomni-settings-codex"
    >
      <style>{hostSettingsStyle}</style>
      <SettingsWorkspace
        title={t("navigation.settings")}
        showHeader={false}
        sidebar={sidebar}
        compactNavigation={
          <Select
            label={t("navigation.settings")}
            value={section}
            width="full"
            options={navigationEntries.map((entry) => ({
              value: entry.section,
              label: entry.label,
            }))}
            onValueChange={choose}
          />
        }
        {...(close ? { onClose: close } : {})}
        closeLabel={t("settings.back")}
      >
        <div
          className={`settings-content ${pluginPage ? `plugin-settings-content${pluginPage.width === "wide" ? " plugin-settings-wide" : ""}` : "settings-content-ui"}`}
        >
          {(error ||
            sections.error ||
            (section === "general" && generalPanels.error)) && (
            <p role="alert">
              {locale.startsWith("zh")
                ? "部分设置页不可用，请重新打开设置。"
                : "Some settings pages are unavailable. Reopen settings to try again."}
            </p>
          )}
          {section === "general" && (
            <>
              <GeneralSettings top={renderPanels(true)}>
                {renderPanels(false)}
              </GeneralSettings>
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
              initialPage: sectionPage ?? initialPage,
              onClose: close,
              onNavigateSettings: choose,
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
