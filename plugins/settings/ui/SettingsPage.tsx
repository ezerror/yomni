import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useMemo, useRef, useState } from "react";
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
import {
  saveSettingsPresentation,
  useSettingsPresentation,
} from "./settings-presentation";
import { SettingsWorkspace } from "@yomni/ui/settings-workspace";
import { useThemeSweep } from "@yomni/ui";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  PanelLeft,
  Maximize2,
  Minimize2,
  ChevronRight,
  X,
  Sun,
  Moon,
  Palette,
  SlidersHorizontal,
  resolveAppIcon,
} from "@yomni/ui/icons";
import { UiProvider } from "@yomni/ui/provider";
import { Select } from "@yomni/ui/primitives";
import { requestSettingsNavigation } from "@yomni/ui/settings";
import {
  PluginFrontend,
  PluginSettingsItemSlot,
  useApplicationContributions,
} from "@yomni/ui-runtime";
import {
  readThemePreferences,
  saveThemePreferences,
  selectedThemeId,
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
  projectActions?: import("react").ReactNode;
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
  const drawerButton = useRef<HTMLButtonElement>(null);
  const [navigationTip, setNavigationTip] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const choose = (next: string, page?: string) => {
    setDrawer(false);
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
  const [preferences, setPreferences] = useState(readThemePreferences);
  const sweep = useThemeSweep();
  const toggleTheme = () =>
    sweep(() =>
      saveThemePreferences(
        {
          ...readThemePreferences(),
          mode: theme === "dark" ? "light" : "dark",
        },
        platform,
      ),
    );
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
    const sync = () => {
      const value = readThemePreferences();
      setPreferences(value);
      setActiveTheme(themePluginIdFor(value));
    };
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
  const zh = locale.startsWith("zh");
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
      label: zh ? "外观与动效" : "Appearance & motion",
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
  const heading = navigationEntries.find(
    (entry) => entry.section === section,
  )?.label;
  const closeLabel = zh ? "关闭设置" : "Close settings";
  const themeLabel =
    theme === "dark"
      ? zh
        ? "切换到浅色"
        : "Switch to light"
      : zh
        ? "切换到深色"
        : "Switch to dark";
  const overrides =
    theme === "dark" ? preferences.darkAppearance : preferences.lightAppearance;
  const standard =
    selectedThemeId(preferences, theme) === "yomni" &&
    !Object.keys(overrides?.colors ?? {}).length;
  const customAccent =
    theme === "dark" ? preferences.darkAccent : preferences.lightAccent;
  const [organize, showOrganize] = useState(0);
  const modal = useSettingsPresentation() === "modal";
  const modeLabel = modal
    ? zh
      ? "展开为页面"
      : "Expand to page"
    : zh
      ? "切换为弹窗"
      : "Show as dialog";
  const sidebar = (
    <SettingsNavigation
      drawer={drawer}
      setDrawer={setDrawer}
      organize={organize}
      projectActions={props.projectActions}
      onBack={close}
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
      className={[
        "desktop-settings-ui",
        "yomni-settings-codex",
        standard && "studio-default",
        standard && !customAccent && "studio-palette",
      ]
        .filter(Boolean)
        .join(" ")}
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
        <header className="studio-crumb">
          <Tooltip
            content={zh ? "设置导航" : "Settings navigation"}
            side="right"
            open={navigationTip && !drawer}
            onOpenChange={(open) => {
              if (
                !open ||
                drawerButton.current?.matches(":hover, :focus-visible")
              )
                setNavigationTip(open);
            }}
          >
            <button
              type="button"
              ref={drawerButton}
              className="studio-tool atlas-nav-trigger"
              aria-label={zh ? "设置导航" : "Settings navigation"}
              aria-expanded={drawer}
              onClick={() => setDrawer(true)}
            >
              <PanelLeft size={16} />
            </button>
          </Tooltip>
          <span>{t("navigation.settings")}</span>
          <ChevronRight size={13} />
          {heading}
          <div />
          <Tooltip content={themeLabel}>
            <button
              type="button"
              className="studio-tool compact-theme"
              aria-label={themeLabel}
              onClick={toggleTheme}
            >
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </Tooltip>
          <Tooltip content={zh ? "整理侧栏" : "Organize sidebar"}>
            <button
              type="button"
              className="studio-tool"
              aria-label={zh ? "整理侧栏" : "Organize sidebar"}
              onClick={() => showOrganize((n) => n + 1)}
            >
              <SlidersHorizontal size={16} />
            </button>
          </Tooltip>
          <Tooltip content={modeLabel}>
            <button
              type="button"
              className="studio-tool"
              aria-label={modeLabel}
              onClick={() =>
                requestSettingsNavigation(() =>
                  saveSettingsPresentation(modal ? "page" : "modal"),
                )
              }
            >
              {modal ? <Maximize2 size={16} /> : <Minimize2 size={16} />}
            </button>
          </Tooltip>
          {close && (
            <Tooltip content={closeLabel}>
              <button
                type="button"
                className="studio-tool studio-close"
                aria-label={closeLabel}
                onClick={close}
              >
                <X size={16} />
              </button>
            </Tooltip>
          )}
        </header>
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
