import { useThemeSweep } from "@yomni/ui";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { scopedCommands } from "@yomni/plugin-sdk/application-clients";

import { scopedPlugins } from "@yomni/plugin-sdk/application-clients";
import {
  observePluginChanges,
  affectsPluginDeclarations,
} from "@yomni/plugin-sdk/application-clients";
import { observeAccountSession } from "@yomni/plugin-sdk/application-clients";
import { readPluginCatalog } from "./catalog";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createLatestRefresh } from "@yomni/ui-runtime/latest-refresh";
import { Menu, type MenuItem } from "@yomni/ui/menu";
import { PopoverMorph } from "@yomni/ui/popover-morph";
import { type Appearance } from "@yomni/ui/appearance";
import {
  Settings,
  Palette,
  LogOut,
  UserRound,
  PawPrint,
  Languages,
  Sun,
  TextCursorInput,
  Scaling,
  Maximize2,
  ArrowLeftRight,
} from "@yomni/ui/icons";
import {
  localizeMetadata,
  type UserAccount,
  type PluginCommandDescriptor,
} from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { UserAvatar } from "./UserAvatar";
import { accountError, useAccountText } from "./account-ui";
import { setSkipSignIn, useSkipSignIn } from "./local-workspace";
import {
  readThemePreferences,
  saveThemePreferences,
  themeAppearance,
  resolvedThemeMode,
  THEME_CHANGE_EVENT,
  isAvailableThemePlugin,
} from "@yomni/ui-runtime/theme";
import { codexThemePresets } from "@yomni/ui-runtime/theme";
import { preferenceKey } from "@yomni/ui-runtime/preference-storage";
type SettingsSection = string;
import "./accounts.css";

export function AccountMenu({
  projectId = "",
  sessionId = "",
  onSettings,
  expanded = false,
  statusTrigger,
}: {
  projectId?: string;
  sessionId?: string;
  onSettings: (section: SettingsSection) => void;
  expanded?: boolean;
  statusTrigger?: RefObject<HTMLButtonElement | null>;
}) {
  const platform = useApplicationPlatform();
  const sweep = useThemeSweep();
  const services = useApplicationServices();
  const text = useAccountText();
  const skipSignIn = useSkipSignIn();
  const { i18n } = useTranslation("core");
  const label = (zh: string, en: string) =>
    i18n.language.startsWith("zh") ? zh : en;
  const [user, setUser] = useState<UserAccount | null>(null);
  const [commands, setCommands] = useState<readonly PluginCommandDescriptor[]>(
    [],
  );
  const [themes, setThemes] = useState<{ id: string; title: string }[]>([]);
  const [preferences, setPreferences] = useState(readThemePreferences);
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(() =>
    Number(localStorage.getItem("yomni.zoom") ?? "1"),
  );
  const [menuRevision, setMenuRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    const update = (
      state: import("@yomni/contracts/user-accounts").AccountSession,
    ) => alive && setUser(state.user);
    const unsubscribe = observeAccountSession(update, platform);
    void services.userAccounts
      .session()
      .then(update)
      .catch((error) => alive && setError(accountError(error, i18n.language)));
    const changed = () => setPreferences(readThemePreferences());
    window.addEventListener(THEME_CHANGE_EVENT, changed);
    const zoom = Number(localStorage.getItem("yomni.zoom") ?? "1");
    void platform.window
      .setZoom(Number.isFinite(zoom) ? Math.min(1.5, Math.max(0.8, zoom)) : 1)
      .catch(console.warn);
    return () => {
      alive = false;
      unsubscribe();
      window.removeEventListener(THEME_CHANGE_EVENT, changed);
    };
  }, []);
  useEffect(() => {
    let alive = true;
    let generation = 0;
    const refresh = createLatestRefresh(async (isCurrent) => {
      const version = ++generation;
      await Promise.all([
        scopedPlugins(projectId, undefined, platform)
          .commands()
          .then((items) => {
            if (alive && version === generation && isCurrent())
              setCommands(items.filter((item) => item.accountMenu));
          })
          .catch((error) => {
            if (alive && version === generation && isCurrent()) {
              setCommands([]);
              setError(accountError(error, i18n.language));
            }
          }),
        readPluginCatalog(platform, projectId)
          .then((snapshot) => {
            if (!alive || version !== generation || !isCurrent()) return;
            setThemes(
              snapshot.plugins.filter(isAvailableThemePlugin).map((item) => ({
                id: `plugin:${item.manifest.id}`,
                title: localizeMetadata(item.manifest, i18n.language).name,
              })),
            );
          })
          .catch((error) => {
            if (alive && version === generation && isCurrent())
              setError(accountError(error, i18n.language));
          }),
      ]);
    });
    void refresh.refresh();
    const unsubscribe = observePluginChanges((event) => {
      if (affectsPluginDeclarations(event)) void refresh.refresh();
    }, platform);
    return () => {
      alive = false;
      refresh.dispose();
      unsubscribe();
    };
  }, [projectId, i18n.language, menuRevision]);
  const patchAppearance = (patch: Partial<Appearance>) => {
    const current = readThemePreferences();
    saveThemePreferences(
      {
        ...current,
        ...(resolvedThemeMode(current.mode) === "dark"
          ? { darkAppearance: { ...themeAppearance(current), ...patch } }
          : { lightAppearance: { ...themeAppearance(current), ...patch } }),
      },
      platform,
    );
  };
  const mode = resolvedThemeMode(preferences.mode);
  const appearance = themeAppearance(preferences);
  const themeOptions = [
    { id: "yomni", title: "Yomni" },
    ...Object.entries(codexThemePresets)
      .filter(([, preset]) => preset[mode])
      .map(([id, preset]) => ({ id: `codex:${id}`, title: preset.label })),
    ...themes,
  ];
  const appearanceItems: MenuItem[] = [
    {
      label: label("语言", "Language"),
      icon: Languages,
      children: ["zh-CN", "en"].map((locale) => ({
        label: locale === "en" ? "English" : "简体中文",
        checked: i18n.language.startsWith(locale.slice(0, 2)),
        onSelect: () => {
          localStorage.setItem(preferenceKey("locale"), locale);
          void i18n.changeLanguage(locale);
        },
      })),
    },
    {
      label: label("明暗模式", "Color mode"),
      icon: Sun,
      children: (["system", "light", "dark"] as const).map((value, index) => ({
        label: [
          label("跟随系统", "System"),
          label("浅色", "Light"),
          label("深色", "Dark"),
        ][index]!,
        checked: preferences.mode === value,
        onSelect: () =>
          sweep(() => saveThemePreferences({ ...readThemePreferences(), mode: value }, platform)),
      })),
    },
    {
      label: label("主题", "Theme"),
      icon: Palette,
      children: themeOptions.map((theme) => ({
        label: theme.title,
        checked:
          (mode === "dark"
            ? preferences.darkThemeId
            : preferences.lightThemeId) === theme.id,
        onSelect: () => {
          const current = readThemePreferences();
          sweep(() => saveThemePreferences(
            {
              ...current,
              ...(mode === "dark"
                ? {
                    darkThemeId: theme.id,
                    darkAppearance: undefined,
                    darkAccent: undefined,
                  }
                : {
                    lightThemeId: theme.id,
                    lightAppearance: undefined,
                    lightAccent: undefined,
                  }),
            },
            platform,
          ));
        },
      })),
    },
    {
      label: label("字体风格", "Font"),
      icon: TextCursorInput,
      children: (["system", "noto", "yahei"] as const).map((font, index) => ({
        label: [
          label("系统字体", "System"),
          "Noto Sans",
          label("微软雅黑", "Microsoft YaHei"),
        ][index]!,
        checked: appearance.typography.uiFont === font,
        onSelect: () =>
          patchAppearance({
            typography: {
              ...appearance.typography,
              uiFont: font,
              contentFont: "ui",
            },
          }),
      })),
    },
    {
      label: label("文字大小", "Text size"),
      icon: Scaling,
      children: [12, 14, 16, 18, 20].map((size) => ({
        label: `${size} px`,
        checked: appearance.typography.uiSize === size,
        onSelect: () =>
          patchAppearance({
            typography: {
              ...appearance.typography,
              uiSize: size,
              contentSize: size,
            },
          }),
      })),
    },
    {
      label: label("界面缩放", "Zoom"),
      icon: Maximize2,
      children: [0.8, 0.9, 1, 1.1, 1.25, 1.5].map((factor) => ({
        label: `${Math.round(factor * 100)}%`,
        checked: zoom === factor,
        onSelect: () => {
          void platform.window
            .setZoom(factor)
            .then(() => {
              localStorage.setItem("yomni.zoom", String(factor));
              setZoom(factor);
            })
            .catch((error) => setError(accountError(error, i18n.language)));
        },
      })),
    },
    {
      label: label("内容宽度", "Content width"),
      icon: ArrowLeftRight,
      children: [
        {
          label: label("自动", "Automatic"),
          checked: appearance.conversationWidthMode === "auto",
          onSelect: () => patchAppearance({ conversationWidthMode: "auto" }),
        },
        ...[640, 800, 1000, 1200].map((width) => ({
          label: `${width} px`,
          checked:
            appearance.conversationWidthMode === "fixed" &&
            appearance.conversationWidth === width,
          onSelect: () =>
            patchAppearance({
              conversationWidth: width,
              conversationWidthMode: "fixed",
            }),
        })),
      ],
    },
  ];
  const items: MenuItem[] = [
    {
      label: label("设置", "Settings"),
      icon: Settings,
      shortcut: "Ctrl+,",
      onSelect: () => onSettings("general"),
    },
    ...commands.map((command) => ({
      label: localizeMetadata(command.accountMenu!, i18n.language).title,
      icon: PawPrint,
      onSelect: () => {
        void scopedCommands(projectId, sessionId, platform)
          .executeMenu({ id: command.id, locale: i18n.language })
          .then(() => setMenuRevision((current) => current + 1))
          .catch((error) => setError(accountError(error, i18n.language)));
      },
    })),
    {
      label: label("外观", "Appearance"),
      icon: Palette,
      children: appearanceItems,
    },
    {
      label: text(skipSignIn ? "signIn" : "signOut"),
      icon: skipSignIn ? UserRound : LogOut,
      separatorBefore: true,
      onSelect: () => {
        if (skipSignIn) return setSkipSignIn(false);
        void services.userAccounts
          .logout()
          .catch((error) => setError(accountError(error, i18n.language)));
      },
    },
  ];
  return (
    <div
      className={`account-menu-entry${statusTrigger ? " account-menu-status" : expanded ? " account-menu-expanded" : ""}`}
    >
      <Menu
        className="account-menu"
        onOpenChange={(open) => {
          if (open) setMenuRevision((current) => current + 1);
        }}
        label={label("账户菜单", "Account menu")}
        popupPlacement={statusTrigger || expanded ? "above-start" : "right-end"}
        size={statusTrigger ? "compact" : "default"}
        {...(statusTrigger ? { triggerRef: statusTrigger } : {})}
        triggerContent={
          <>
            <UserAvatar user={user} />
            {(statusTrigger || expanded) && user?.displayName && (
              <span className="account-menu-name">{user.displayName}</span>
            )}
          </>
        }
        items={items}
      />
      {statusTrigger ? (
        <PopoverMorph
          open={Boolean(error)}
          onOpenChange={(open) => {
            if (!open) setError("");
          }}
          anchor={statusTrigger.current}
          placement="above-start"
          className="account-menu-status-error"
        >
          <p role="alert">{error}</p>
        </PopoverMorph>
      ) : error ? (
        <p
          role="alert"
          className="account-menu-error"
          onClick={() => setError("")}
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function StatusBarAccountMenu({
  projectId = "",
  sessionId = "",
  onOpenSettings,
}: {
  projectId?: string;
  sessionId?: string;
  onOpenSettings: (section: SettingsSection) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <AccountMenu
      projectId={projectId}
      sessionId={sessionId}
      onSettings={onOpenSettings}
      statusTrigger={trigger}
    />
  );
}

export default AccountMenu;
