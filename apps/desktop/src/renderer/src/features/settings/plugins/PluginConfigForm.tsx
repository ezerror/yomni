import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginManifest,
  type PluginConfigSnapshot,
  type PluginConfigValues,
} from "@anypal/contracts";
import { Button, Input, Select, Switch } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";
import { pluginApi } from "../../../app/plugin-api";

export function PluginConfigForm({
  manifest,
  projectId,
  sessionId,
  selectedScope,
}: {
  manifest: PluginManifest;
  projectId: string;
  sessionId?: string | undefined;
  selectedScope?: "global" | "project";
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [localScope, setScope] = useState<string | null>(
    projectId === "independent" && !sessionId ? null : projectId,
  );
  const scope =
    manifest.configScope === "global"
      ? null
      : selectedScope === undefined
        ? localScope
        : selectedScope === "global"
          ? null
          : projectId;
  return (
    <section className="plugin-config">
      <h2>{zh ? "配置" : "Configuration"}</h2>
      {manifest.configScope !== "global" && selectedScope === undefined && (
        <Select
          label={zh ? "配置作用域" : "Configuration scope"}
          value={scope ?? "global"}
          options={[
            { value: "global", label: zh ? "全局" : "Global" },
            ...(projectId === "independent" && !sessionId
              ? []
              : [
                  {
                    value: projectId,
                    label:
                      projectId === "independent"
                        ? zh
                          ? "当前会话"
                          : "Current conversation"
                        : zh
                          ? "当前项目"
                          : "Current project",
                  },
                ]),
          ]}
          onValueChange={(value) => setScope(value === "global" ? null : value)}
        />
      )}
      <ConfigEditor
        key={`${manifest.id}:${scope}:${sessionId ?? ""}`}
        manifest={manifest}
        scope={scope}
        sessionId={sessionId}
        zh={zh}
        locale={i18n.language}
      />
    </section>
  );
}
function ConfigEditor({
  manifest,
  scope,
  sessionId,
  zh,
  locale,
}: {
  manifest: PluginManifest;
  scope: string | null;
  sessionId?: string | undefined;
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
    pluginApi
      .config(manifest.id, scope, sessionId)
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
  }, [manifest.id, scope, sessionId]);
  const dirty =
    !!snapshot &&
    JSON.stringify(Object.entries(draft).sort()) !==
      JSON.stringify(Object.entries(snapshot.overrides).sort());
  const refresh = async () => {
    const next = await pluginApi.config(manifest.id, scope, sessionId);
    setSnapshot(next);
    setDraft(next.overrides);
  };
  const persist = async (next: PluginConfigValues) => {
    if (!snapshot || busy) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await pluginApi.saveConfig({
        id: manifest.id,
        projectId: scope,
        ...(sessionId ? { sessionId } : {}),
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
          await pluginApi.saveConfig({
            id: manifest.id,
            projectId: scope,
            ...(sessionId ? { sessionId } : {}),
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
      {snapshot?.scopeFile && (
        <p className="extension-scope-note">{snapshot.scopeFile}</p>
      )}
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
              <strong>{field.title}</strong>
              {field.description && <p>{field.description}</p>}
              {field.type === "boolean" ? (
                <Switch
                  label={field.title}
                  disabled={busy || !snapshot}
                  checked={Boolean(value)}
                  onCheckedChange={(checked) => {
                    const next = { ...draft, [key]: checked };
                    setDraft(next);
                    void persist(next);
                  }}
                />
              ) : field.type === "enum" ? (
                <Select
                  label={field.title}
                  disabled={busy || !snapshot}
                  value={String(value)}
                  options={(field.options ?? []).map((option) => ({
                    value: option,
                    label: option,
                  }))}
                  onValueChange={(value) => {
                    const next = { ...draft, [key]: value };
                    setDraft(next);
                    void persist(next);
                  }}
                />
              ) : (
                <Input
                  id={`config-${key}`}
                  label={field.title}
                  hideLabel
                  type={field.type === "number" ? "number" : "text"}
                  value={String(value)}
                  required={field.required}
                  min={field.minimum}
                  max={field.maximum}
                  step="any"
                  maxLength={field.maxLength ?? 4000}
                  onChange={(value) =>
                    change(
                      field.type === "number"
                        ? value === ""
                          ? ""
                          : Number(value)
                        : value,
                    )
                  }
                  onBlur={() => {
                    if (dirty) void persist(draft);
                  }}
                />
              )}
              <small data-config-source={snapshot?.sources[key]}>
                {overridden
                  ? scope === null
                    ? zh
                      ? "全局覆盖"
                      : "Global override"
                    : zh
                      ? scope === "independent"
                        ? "会话覆盖"
                        : "项目覆盖"
                      : scope === "independent"
                        ? "Conversation override"
                        : "Project override"
                  : zh
                    ? "继承"
                    : "Inherited"}
              </small>
              {snapshot?.sources[key] === "overlay" && (
                <small>
                  {zh ? "临时覆盖生效值" : "Effective temporary override"}:{" "}
                  {String(snapshot.values[key])}
                </small>
              )}
              <Button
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
              </Button>
            </div>
          );
        })}
        <div className="plugin-config-actions">
          <Button
            type="button"
            onClick={() => {
              setError("");
              setSaved(false);
              void refresh().catch((cause) => setError(String(cause)));
            }}
          >
            {zh ? "重新加载" : "Reload"}
          </Button>
          <Button
            type="button"
            disabled={!Object.keys(draft).length}
            onClick={() => {
              setDraft({});
              void persist({});
            }}
          >
            {zh ? "清除全部覆盖" : "Clear overrides"}
          </Button>
        </div>
      </fieldset>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      {saved && (
        <DialogNotice tone="success">{zh ? "已保存" : "Saved"}</DialogNotice>
      )}
    </form>
  );
}
