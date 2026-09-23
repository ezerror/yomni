import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  defaultThemePreferences,
  readThemePreferences,
  saveThemePreferences,
  type ThemePreferences,
} from "../../app/theme";
import { SettingsSelect } from "./SettingsSelect";

export function ThemeSettings(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const [preferences, setPreferences] = useState(readThemePreferences);

  const update = <K extends keyof ThemePreferences>(
    key: K,
    value: ThemePreferences[K],
  ) => {
    const next = { ...preferences, [key]: value };
    setPreferences(next);
    saveThemePreferences(next);
  };

  return (
    <div className="theme-settings">
      <div className="settings-heading">
        <div>
          <h1>{t("theme.title")}</h1>
          <p className="settings-description">{t("theme.description")}</p>
        </div>
        <button
          type="button"
          className="action-button"
          onClick={() => {
            setPreferences(defaultThemePreferences);
            saveThemePreferences(defaultThemePreferences);
          }}
        >
          {t("theme.reset")}
        </button>
      </div>

      <section className="settings-card theme-mode-card">
        <h2>{t("theme.mode")}</h2>
        <div className="theme-mode-options">
          {(["system", "light", "dark"] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              aria-pressed={preferences.mode === mode}
              onClick={() => update("mode", mode)}
            >
              <span className={`theme-swatch ${mode}`}>
                <i className="theme-preview-sidebar" />
                <i className="theme-preview-top" />
                <i className="theme-preview-card one" />
                <i className="theme-preview-card two" />
                <i className="theme-preview-line one" />
                <i className="theme-preview-line two" />
              </span>
              {t(`theme.mode.${mode}`)}
            </button>
          ))}
        </div>
      </section>

      <section className="settings-card theme-fields">
        <h2>{t("theme.typography")}</h2>
        <div className="theme-field-label">
          {i18n.language.startsWith("zh") ? "字体选择" : "Font families"}
        </div>
        <div className="theme-font-grid">
          <label className="preference-row">
            <span>{t("theme.uiFont")}</span>
            <SettingsSelect
              value={preferences.uiFont}
              width="medium"
              options={[
                { value: "system", label: t("theme.font.system") },
                { value: "noto", label: "Noto Sans SC" },
                { value: "yahei", label: "Microsoft YaHei UI" },
              ]}
              onChange={(value) =>
                update("uiFont", value as ThemePreferences["uiFont"])
              }
            />
          </label>
          <label className="preference-row">
            <span>{t("theme.contentFont")}</span>
            <SettingsSelect
              value={preferences.contentFont}
              width="medium"
              options={[
                { value: "ui", label: t("theme.font.sameAsUi") },
                { value: "noto", label: "Noto Sans SC" },
                { value: "yahei", label: "Microsoft YaHei" },
              ]}
              onChange={(value) =>
                update("contentFont", value as ThemePreferences["contentFont"])
              }
            />
          </label>
          <label className="preference-row">
            <span>{t("theme.codeFont")}</span>
            <SettingsSelect
              value={preferences.codeFont}
              width="medium"
              options={[
                { value: "system", label: t("theme.font.systemMono") },
                { value: "consolas", label: "Consolas" },
              ]}
              onChange={(value) =>
                update("codeFont", value as ThemePreferences["codeFont"])
              }
            />
          </label>
        </div>
        <div className="theme-field-label">
          {i18n.language.startsWith("zh") ? "字号与行高" : "Size and spacing"}
        </div>
        <div className="theme-density-grid">
          <NumberSetting
            label={t("theme.uiSize")}
            value={preferences.uiSize}
            min={12}
            max={18}
            unit="px"
            onChange={(value) => update("uiSize", value)}
          />
          <NumberSetting
            label={t("theme.contentSize")}
            value={preferences.contentSize}
            min={13}
            max={20}
            unit="px"
            onChange={(value) => update("contentSize", value)}
          />
          <NumberSetting
            label={t("theme.codeSize")}
            value={preferences.codeSize}
            min={10}
            max={18}
            unit="px"
            onChange={(value) => update("codeSize", value)}
          />
          <NumberSetting
            label={t("theme.lineHeight")}
            value={preferences.lineHeight}
            min={1.4}
            max={2}
            step={0.025}
            onChange={(value) => update("lineHeight", value)}
          />
        </div>
      </section>
    </div>
  );
}

function NumberSetting({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="preference-row theme-number-setting">
      <span>{label}</span>
      <span>
        <input
          type="number"
          value={value}
          min={min}
          max={max}
          step={step}
          className={step < 1 ? "decimal-input" : undefined}
          onChange={(event) => {
            const next = event.currentTarget.valueAsNumber;
            if (Number.isFinite(next)) onChange(next);
          }}
        />
        {unit && <small>{unit}</small>}
      </span>
    </label>
  );
}
