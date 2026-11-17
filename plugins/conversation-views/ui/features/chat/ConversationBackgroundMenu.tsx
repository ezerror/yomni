import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { ImageIcon } from "@yomni/ui/icons";
import { Menu } from "@yomni/ui/menu";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  readThemePreferences,
  saveThemePreferences,
  THEME_CHANGE_EVENT,
  welcomeBackgrounds,
  type WelcomeBackgroundId,
} from "@yomni/ui-runtime/theme";

export function ConversationBackgroundMenu() {
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const label = zh ? "切换背景" : "Change background";
  const [preferences, setPreferences] = useState(readThemePreferences);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const refresh = () => setPreferences(readThemePreferences());
    window.addEventListener(THEME_CHANGE_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  const choose = (id: WelcomeBackgroundId) =>
    saveThemePreferences(
      { ...readThemePreferences(), welcomeBackgroundId: id },
      platform,
    );
  return (
    <div className="conversation-background-menu" data-open={open || undefined}>
      <Tooltip content={label} open={open ? false : undefined}>
        <span>
          <Menu
            label={label}
            size="compact"
            popupPlacement="above-start"
            popupAlign="start"
            triggerContent={<ImageIcon size={15} />}
            onOpenChange={setOpen}
            items={[
              {
                label: zh ? "无背景" : "None",
                icon: () => (
                  <span className="conversation-background-preview conversation-background-preview-none" />
                ),
                checked: (preferences.welcomeBackgroundId ?? "none") === "none",
                onSelect: () => choose("none"),
              },
              ...welcomeBackgrounds.map((background) => ({
                label: zh ? background.zh : background.name,
                icon: () => (
                  <img
                    src={background.image}
                    alt=""
                    width={64}
                    height={36}
                    className="conversation-background-preview"
                  />
                ),
                checked: preferences.welcomeBackgroundId === background.id,
                onSelect: () => choose(background.id),
              })),
            ]}
          />
        </span>
      </Tooltip>
    </div>
  );
}
