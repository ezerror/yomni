import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginManifest,
  type PluginConfigSnapshot,
  type PluginConfigValues,
} from "@modera/contracts";
import { SettingsSelect } from "../SettingsSelect";

export function PluginConfigForm({
  manifest,
  projectId,
}: {
  manifest: PluginManifest;
  projectId: string;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [selectedScope, setScope] = useState<string | null>(projectId);
  const scope = manifest.configScope === "global" ? null : selectedScope;
  return (
    <section className="plugin-config">
      <h2>{zh ? "配置" : "Configuration"}</h2>
      {manifest.configScope !== "global" && (
        <SettingsSelect
          ariaLabel={zh ? "配置作用域" : "Configuration scope"}
          value={scope ?? ""}
          width="medium"
          options={[
            { value: "", label: zh ? "全局" : "Global" },
            { value: projectId, label: zh ? "当前项目" : "Current project" },
          ]}
          onChange={(value) => setScope(value || null)}
        />
      )}
      <ConfigEditor
        key={`${manifest.id}:${scope}`}
        manifest={manifest}
        scope={scope}
        zh={zh}
        locale={i18n.language}
      />
    </section>
  );
}
function ConfigEditor({
  manifest,
  scope,
  zh,
  locale,
}: {
  manifest: PluginManifest;
  scope: string | null;
  zh: boolean;
  locale: string;
}) {
  const [snapshot, setSnapshot] = useState<PluginConfigSnapshot>();
  const [draft, setDraft] = useState<PluginConfigValues>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    window.modera.plugins
      .config(manifest.id, scope)
      .then((value) => {
        if (active) {
          setSnapshot(value);
          setDraft(value.overrides);
        }
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      });
    return () => {
      active = false;
    };
  }, [manifest.id, scope]);
  const dirty =
    !!snapshot &&
    JSON.stringify(Object.entries(draft).sort()) !==
      JSON.stringify(Object.entries(snapshot.overrides).sort());
  const refresh = async () => {
    const next = await window.modera.plugins.config(manifest.id, scope);
    setSnapshot(next);
    setDraft(next.overrides);
  };
  const persist = async (next: PluginConfigValues) => {
    if (!snapshot || busy) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await window.modera.plugins.saveConfig({
        id: manifest.id,
        projectId: scope,
        revision: snapshot.revision,
        overrides: next,
      });
      await refresh();
      setSaved(true);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!snapshot || busy) return;
        setBusy(true);
        setError("");
        setSaved(false);
        try {
          await window.modera.plugins.saveConfig({
            id: manifest.id,
            projectId: scope,
            revision: snapshot.revision,
            overrides: draft,
          });
          await refresh();
          setSaved(true);
        } catch (cause) {
          setError(String(cause));
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={busy || !snapshot}>
        {Object.entries(manifest.config ?? {}).map(([key, original]) => {
          const field = localizeMetadata(original, locale);
          const value = draft[key] ?? snapshot?.inherited[key] ?? field.default;
          const overridden = Object.hasOwn(draft, key);
          const change = (next: string | number | boolean) => {
            setDraft((old) => ({ ...old, [key]: next }));
            setSaved(false);
          };
          return (
            <div className="plugin-config-field" key={key}>
              <label htmlFor={`config-${key}`}>{field.title}</label>
              {field.description && <p>{field.description}</p>}
              {field.type === "boolean" ? (
                <input
                  id={`config-${key}`}
                  type="checkbox"
                  checked={Boolean(value)}
                  onChange={(e) => {
                    const next = { ...draft, [key]: e.target.checked };
                    setDraft(next);
                    void persist(next);
                  }}
                />
              ) : field.type === "enum" ? (
                <SettingsSelect
                  value={String(value)}
                  width="wide"
                  options={(field.options ?? []).map((option) => ({
                    value: option,
                    label: option,
                  }))}
                  onChange={(value) => {
                    const next = { ...draft, [key]: value };
                    setDraft(next);
                    void persist(next);
                  }}
                />
              ) : (
                <input
                  id={`config-${key}`}
                  type={field.type === "number" ? "number" : "text"}
                  value={String(value)}
                  required={field.required}
                  min={field.minimum}
                  max={field.maximum}
                  step="any"
                  maxLength={field.maxLength ?? 4000}
                  onChange={(e) =>
                    change(
                      field.type === "number"
                        ? e.target.value === ""
                          ? ""
                          : Number(e.target.value)
                        : e.target.value,
                    )
                  }
                  onBlur={() => {
                    if (dirty) void persist(draft);
                  }}
                />
              )}
              <small>
                {overridden
                  ? scope === null
                    ? zh
                      ? "全局覆盖"
                      : "Global override"
                    : zh
                      ? "项目覆盖"
                      : "Project override"
                  : zh
                    ? "继承"
                    : "Inherited"}
              </small>
              <button
                type="button"
                disabled={!overridden}
                onClick={() => {
                  const next = { ...draft };
                  delete next[key];
                  setDraft(next);
                  void persist(next);
                }}
              >
                {zh ? "恢复继承" : "Inherit"}
              </button>
            </div>
          );
        })}
        <div className="plugin-config-actions">
          <button
            type="button"
            onClick={() => {
              setError("");
              setSaved(false);
              void refresh().catch((cause) => setError(String(cause)));
            }}
          >
            {zh ? "重新加载" : "Reload"}
          </button>
          <button
            type="button"
            disabled={!Object.keys(draft).length}
            onClick={() => {
              setDraft({});
              void persist({});
            }}
          >
            {zh ? "清除全部覆盖" : "Clear overrides"}
          </button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{zh ? "已保存" : "Saved"}</p>}
    </form>
  );
}
