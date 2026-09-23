import { hostSettingsStyle } from "@modera/plugin-sdk/react";
import { useEffect, useState } from "react";

import { PluginFrontend } from "../plugin-ui/PluginFrontend";

import {
  localizeMetadata,
  type PluginSettingsDescriptor,
} from "@modera/contracts";

import {
  X,
  Palette,
  Plug,
  SlidersHorizontal,
  Compass,
  Brain,
  TerminalSquare,
  BarChart3,
  Globe2,
  Box,
  type LucideIcon,
} from "lucide-react";

import { useTranslation } from "react-i18next";

import type { ModelProfile } from "@modera/contracts";

import { ModelSettingsPage } from "./models/ModelSettingsPage";

import { GeneralSettings } from "./GeneralSettings";
import { ThemeSettings } from "./ThemeSettings";

import "./settings.css";

import { PluginSettingsPage } from "./plugins/PluginSettingsPage";

export type SettingsSection =
  "general" | "theme" | "models" | "plugins" | `plugin:${string}`;

interface Props {
  readonly initialPage?: string;
  readonly projectId: string;

  readonly section: SettingsSection;

  readonly onSectionChange: (section: SettingsSection) => void;

  readonly onBack: () => void;

  readonly profiles: readonly ModelProfile[];

  readonly onProfilesChanged: () => Promise<void>;
}

export function SettingsPage({
  initialPage,
  projectId,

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

  const target = projectId;

  const zh = i18n.language.startsWith("zh");

  useEffect(() => {
    let alive = true;

    const refresh = () =>
      window.modera.plugins
        .settings(target)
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
    const unsubscribe = window.modera.plugins.onUiChanged(
      () => void refresh(),
    );
    return () => {
      unsubscribe();
      alive = false;
    };
  }, [target]);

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
  const pluginIcon = (page: PluginSettingsDescriptor): LucideIcon =>
    ({
      compass: Compass,
      brain: Brain,
      terminal: TerminalSquare,
      "chart-no-axes-column-increasing": BarChart3,
      globe: Globe2,
    })[page.icon ?? ""] ?? Box;

  return (
    <section className="settings-workspace">
      <style>{hostSettingsStyle}</style>
      <header className="topbar">
        <span>{t("navigation.settings")}</span>

        <button
          type="button"

          className="settings-close back-button"

          aria-label={t("settings.back")}

          title={t("settings.back")}

          onClick={onBack}
        >
          <X size={16} />
        </button>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t("settings.sections")}>
          <button
            type="button"

            aria-current={section === "general" ? "page" : undefined}

            onClick={() => onSectionChange("general")}
          >
            <SlidersHorizontal size={16} />

            {t("settings.general")}
          </button>

          <button
            type="button"
            aria-current={section === "theme" ? "page" : undefined}
            onClick={() => onSectionChange("theme")}
          >
            <Palette size={16} />
            {t("theme.title")}
          </button>

          <button
            type="button"

            aria-current={section === "models" ? "page" : undefined}

            onClick={() => onSectionChange("models")}
          >
            <Plug size={16} />

            {t("settings.api")}
          </button>

          <button
            type="button"

            aria-current={section === "plugins" ? "page" : undefined}

            onClick={() => onSectionChange("plugins")}
          >
            <Plug size={16} />

            {t("plugins.title")}
          </button>

          {pages.map((page) => {
            const Icon = pluginIcon(page);
            return (
              <button
                key={page.id}
                type="button"
                aria-current={
                  section === `plugin:${page.id}` ? "page" : undefined
                }
                onClick={() => onSectionChange(`plugin:${page.id}`)}
              >
                <Icon size={16} />
                {localizeMetadata(page, i18n.language).title}
              </button>
            );
          })}
        </nav>

        <div
          className={
            section.startsWith("plugin:")
              ? "settings-content plugin-settings-content"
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
            <PluginSettingsPage key={projectId} projectId={projectId} />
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
      </div>
    </section>
  );
}
