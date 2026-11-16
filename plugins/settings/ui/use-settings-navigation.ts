import { useEffect, useState } from "react";
import {
  parseSettingsNavigation,
  migrateSettingsNavigation,
  migrateRemoteConnectionsNavigation,
  resolveSettingsNavigation,
  type SettingsNavigationEntry,
  type SettingsNavigationLayout,
} from "./settings-navigation-layout";

const key = "yomni.settings.navigation.v4";
const legacyKeys = [
  "yomni.settings.navigation.v3",
  "yomni.settings.navigation.v2",
  "yomni.settings.navigation.v1",
];
const changed = "yomni.settings.navigation.changed";
const read = () =>
  parseSettingsNavigation(
    localStorage.getItem(key) ??
      legacyKeys
        .map((item) => localStorage.getItem(item))
        .find((item) => item !== null) ??
      null,
  );

/** A local profile preference, shared by settings windows and independent of projects. */
export function useSettingsNavigation(
  entries: readonly SettingsNavigationEntry[],
  ready = true,
) {
  const [saved, setSaved] = useState(read);
  useEffect(() => {
    if (localStorage.getItem(key) || !ready) return;
    const migrated = localStorage.getItem("yomni.settings.navigation.v3")
      ? migrateRemoteConnectionsNavigation(read(), entries)
      : migrateSettingsNavigation(read(), entries);
    if (migrated) {
      localStorage.setItem(key, JSON.stringify(migrated));
      setSaved(migrated);
    }
  }, [entries, ready]);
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
      for (const legacyKey of legacyKeys) localStorage.removeItem(legacyKey);
    }
    setSaved(layout);
    window.dispatchEvent(new Event(changed));
  };
  return { layout: resolveSettingsNavigation(saved, entries), save };
}
