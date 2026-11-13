import { useEffect, useState } from "react";
import {
  parseSettingsNavigation,
  migrateSettingsNavigation,
  resolveSettingsNavigation,
  type SettingsNavigationEntry,
  type SettingsNavigationLayout,
} from "./settings-navigation-layout";

const key = "pal.settings.navigation.v2";
const legacyKey = "pal.settings.navigation.v1";
const changed = "pal.settings.navigation.changed";
const read = () => parseSettingsNavigation(localStorage.getItem(key));

/** A local profile preference, shared by settings windows and independent of projects. */
export function useSettingsNavigation(
  entries: readonly SettingsNavigationEntry[],
) {
  const [saved, setSaved] = useState(read);
  useEffect(() => {
    if (
      localStorage.getItem(key) ||
      !entries.some((entry) => entry.section === "network")
    )
      return;
    const migrated = migrateSettingsNavigation(
      parseSettingsNavigation(localStorage.getItem(legacyKey)),
      entries,
    );
    if (migrated) {
      localStorage.setItem(key, JSON.stringify(migrated));
      setSaved(migrated);
    }
  }, [entries]);
  useEffect(() => {
    const update = () => setSaved(read());
    const storage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) update();
    };
    window.addEventListener("storage", storage);
    window.addEventListener(changed, update);
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener(changed, update);
    };
  }, []);
  const save = (layout: SettingsNavigationLayout | null) => {
    if (layout) localStorage.setItem(key, JSON.stringify(layout));
    else {
      localStorage.removeItem(key);
      localStorage.removeItem(legacyKey);
    }
    setSaved(layout);
    window.dispatchEvent(new Event(changed));
  };
  return { layout: resolveSettingsNavigation(saved, entries), save };
}
