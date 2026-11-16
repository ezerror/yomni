import {
  useEffect,
  useState,
  type PropsWithChildren,
  type ButtonHTMLAttributes,
} from "react";
import { settingsStyle } from "./settings-style";
import { yomni } from "./frontend-yomni";
import { createRoot } from "react-dom/client";
import type { PluginSurfaceSnapshot } from "@yomni/contracts";

/** React is bundled with the plugin; the Yomni bridge stays internal. */
export function mountPlugin(
  component: React.ReactNode,
  element = document.getElementById("root"),
): void {
  if (!element) throw new Error("Plugin root element missing");
  const style = document.createElement("style");
  style.textContent = settingsStyle;
  document.head.append(style);
  createRoot(element).render(component);
}
export function usePluginSnapshot() {
  const [snapshot, setSnapshot] = useState<PluginSurfaceSnapshot>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true,
      running = false,
      pending = false;
    const refresh = async () => {
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        const next = await yomni.snapshot();
        if (alive) {
          setSnapshot(next);
          setError("");
        }
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        running = false;
        if (pending && alive) {
          pending = false;
          void refresh();
        }
      }
    };
    void refresh();
    const unsubscribe = yomni.onChanged(() => {
      void refresh();
    });
    const unsubscribeTheme = yomni.onThemeChanged((theme) => {
      if (alive)
        setSnapshot((current) => (current ? { ...current, theme } : current));
    });
    return () => {
      alive = false;
      unsubscribe();
      unsubscribeTheme();
    };
  }, []);
  return { snapshot, error };
}
export function SettingsPage({
  children,
  title,
}: PropsWithChildren<{ title: string }>) {
  useEffect(() => {
    void yomni.ready().catch(() => {});
  }, []);
  return (
    <main className="yomni-sdk-settings">
      <h2>{title}</h2>
      {children}
    </main>
  );
}
export function SettingsCard({
  children,
  title,
}: PropsWithChildren<{ title: string }>) {
  return (
    <section className="yomni-sdk-card">
      <h3 style={{ marginTop: 0 }}>{title}</h3>
      {children}
    </section>
  );
}
export function Field({
  children,
  label,
}: PropsWithChildren<{ label: string }>) {
  return (
    <label className="yomni-sdk-field">
      <span>{label}</span>
      {children}
    </label>
  );
}
export function Button(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={["yomni-sdk-button", props.className].filter(Boolean).join(" ")}
    />
  );
}

export { settingsTokens, hostSettingsStyle } from "./settings-design";
export { useSettings, settingsAction } from "./settings";

export { useSlots } from "./slot-react";
