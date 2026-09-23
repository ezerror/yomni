"use client";
import { useId, type ReactNode } from "react";
import { Check, LoaderCircle, CircleAlert } from "lucide-react";
import { useLabel } from "./provider.js";
export function SettingsGroup({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="mu-settings-group" aria-labelledby={id}>
      <header>
        <h2 id={id}>{title}</h2>
        {description && <p className="mu-hint">{description}</p>}
      </header>
      <div className="mu-settings-surface">{children}</div>
    </section>
  );
}
/** Pass htmlFor for one control; use a named group for multiple controls. */
export function SettingRow({
  label,
  description,
  htmlFor,
  children,
  detail,
}: {
  label: string;
  description?: string;
  htmlFor?: string;
  children: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <div className="mu-setting">
      <div className="mu-setting-row">
        <div className="mu-setting-copy">
          {htmlFor ? (
            <label htmlFor={htmlFor} className="mu-setting-label">
              {label}
            </label>
          ) : (
            <div className="mu-setting-label">{label}</div>
          )}
          {description && <p className="mu-hint">{description}</p>}
        </div>
        <div className="mu-setting-control">{children}</div>
      </div>
      {detail && <div className="mu-setting-detail">{detail}</div>}
    </div>
  );
}
export type SaveState = "idle" | "saving" | "saved" | "error";
export function SaveStatus({
  state,
  error,
}: {
  state: SaveState;
  error?: string;
}) {
  const t = useLabel();
  const labels = {
    idle: t("更改自动保存", "Changes save automatically"),
    saving: t("正在保存…", "Saving…"),
    saved: t("已保存", "Saved"),
    error: error || t("保存失败，请重试", "Could not save. Try again"),
  };
  return (
    <span
      className={`mu-save-status ${state === "error" ? "mu-error" : ""}`}
      role={state === "error" ? "alert" : "status"}
    >
      {state === "saving" ? (
        <LoaderCircle size={13} className="mu-spin" />
      ) : state === "error" ? (
        <CircleAlert size={13} />
      ) : (
        <Check size={13} />
      )}
      <span>{labels[state]}</span>
    </span>
  );
}
