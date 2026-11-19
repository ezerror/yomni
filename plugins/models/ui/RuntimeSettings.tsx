import { useEffect, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginManifest,
  type PluginConfigSnapshot,
  type PluginConfigValues,
} from "@yomni/contracts";
import { AGENT_HARNESS_CONTRACT } from "@yomni/contracts";
import { Input, Select, Switch } from "@yomni/ui/primitives";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import { DialogNotice } from "@yomni/ui/dialog";
import { Cpu, ExternalLink } from "@yomni/ui/icons";

export function RuntimeSettings({
  provider,
  onNavigateSettings,
}: {
  provider?: string | undefined;
  onNavigateSettings?: ((section: string) => void) | undefined;
}) {
  const services = useApplicationServices();
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [rows, setRows] = useState<
    readonly { manifest: PluginManifest; enabled: boolean }[]
  >([]);
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let active = true;
    void services.plugins
      .list()
      .then((snapshot) => {
        if (active)
          setRows(
            snapshot.plugins.filter((item) =>
              Object.values(item.manifest.provides ?? {}).some(
                (offer) =>
                  offer.contract === AGENT_HARNESS_CONTRACT.contract &&
                  offer.apiVersion === 1,
              ),
            ),
          );
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);
  return (
    <div className="model-runtime-list">
      {error && (
        <DialogNotice tone="error">
          {zh
            ? "无法加载运行引擎，请重新打开页面重试。"
            : "Could not load runtimes. Reopen this page to retry."}
        </DialogNotice>
      )}
      {loaded && !error && !rows.length && (
        <p className="muted">
          {zh ? "尚未安装运行引擎" : "No runtimes installed"}
        </p>
      )}
      {rows
        .filter((item) => !provider || item.manifest.id === provider)
        .map((item) => {
          const manifest = localizeMetadata(item.manifest, i18n.language);
          return (
            <section className="model-runtime-panel" key={manifest.id}>
              <header>
                <Cpu size={18} />
                <strong>{manifest.name}</strong>
                <span className="muted">{manifest.version}</span>
                <span className="model-state">
                  {item.enabled
                    ? zh
                      ? "已启用"
                      : "Enabled"
                    : zh
                      ? "已停用"
                      : "Disabled"}
                </span>
                {onNavigateSettings && manifest.settings && (
                  <Button
                    variant="outline"
                    size="small"
                    onClick={() => onNavigateSettings(`plugin:${manifest.id}`)}
                  >
                    {zh ? "配置" : "Configure"}
                    <ExternalLink size={13} />
                  </Button>
                )}
              </header>
              {Object.keys(manifest.config ?? {}).length > 0 && (
                <RuntimeConfiguration manifest={manifest} />
              )}
            </section>
          );
        })}
    </div>
  );
}

function RuntimeConfiguration({ manifest }: { manifest: PluginManifest }) {
  const services = useApplicationServices();
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [snapshot, setSnapshot] = useState<PluginConfigSnapshot>();
  const [draft, setDraft] = useState<PluginConfigValues>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    void services.plugins
      .config({ id: manifest.id })
      .then((value) => {
        if (active) {
          setSnapshot(value);
          setDraft(value.overrides);
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [manifest.id]);
  const dirty =
    !!snapshot && JSON.stringify(draft) !== JSON.stringify(snapshot.overrides);
  async function save() {
    if (!snapshot || busy) return;
    setBusy(true);
    setError(false);
    setSaved(false);
    try {
      await services.plugins.saveConfig({
        id: manifest.id,
        revision: snapshot.revision,
        overrides: draft,
      });
      const next = await services.plugins.config({ id: manifest.id });
      setSnapshot(next);
      setDraft(next.overrides);
      setSaved(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="model-runtime-configuration"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={busy || !snapshot}>
        {Object.entries(manifest.config ?? {}).map(([key, field]) => {
          const value = draft[key] ?? snapshot?.inherited[key] ?? field.default;
          const change = (next: string | number | boolean) => {
            setDraft((old) => ({ ...old, [key]: next }));
            setSaved(false);
          };
          return (
            <div key={key} className="model-runtime-field">
              <label>{field.title}</label>
              {field.type === "boolean" ? (
                <Switch
                  label={field.title}
                  checked={Boolean(value)}
                  onCheckedChange={change}
                />
              ) : field.type === "enum" ? (
                <Select
                  label={field.title}
                  value={String(value)}
                  options={(field.options ?? []).map((option) => ({
                    value: option,
                    label: option,
                  }))}
                  onValueChange={change}
                />
              ) : (
                <Input
                  label={field.title}
                  hideLabel
                  value={String(value ?? "")}
                  type={field.type === "number" ? "number" : "text"}
                  min={field.minimum}
                  max={field.maximum}
                  maxLength={field.maxLength ?? 4000}
                  required={field.required}
                  onChange={(value) =>
                    change(
                      field.type === "number" && value !== ""
                        ? Number(value)
                        : value,
                    )
                  }
                />
              )}
              <Button
                variant="quiet"
                size="small"
                disabled={!Object.hasOwn(draft, key)}
                onClick={() => {
                  const next = { ...draft };
                  delete next[key];
                  setDraft(next);
                }}
              >
                {zh ? "恢复默认" : "Reset"}
              </Button>
            </div>
          );
        })}
      </fieldset>
      <Button
        type="submit"
        variant="primary"
        size="small"
        disabled={!dirty || busy}
      >
        {zh ? "保存配置" : "Save configuration"}
      </Button>
      {saved && <span role="status">{zh ? "已保存" : "Saved"}</span>}
      {error && (
        <DialogNotice tone="error">
          {zh
            ? "无法保存或读取配置，请检查权限并重新打开页面重试。"
            : "Could not read or save configuration. Check permissions and reopen this page to retry."}
        </DialogNotice>
      )}
    </form>
  );
}
