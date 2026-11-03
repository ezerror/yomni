import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Select } from "@anypal/ui/primitives";
import { Form, FormItem, SettingsPanel } from "@anypal/ui/settings";
import type { NetworkProxyMode, NetworkProxySettings } from "@anypal/contracts";

const DEFAULT_BYPASS = "localhost,127.0.0.1,::1,<local>";

/** Proxy policy belongs to its declared network provider. */
export function NetworkSettings(): React.JSX.Element {
  const services = useApplicationServices();
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const label = (cn: string, en: string) => (zh ? cn : en);

  const [mode, setMode] = useState<NetworkProxyMode>("system");
  const [url, setUrl] = useState("");
  const [bypass, setBypass] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<
    { ok: boolean; message: string } | undefined
  >(undefined);

  useEffect(() => {
    let alive = true;
    void services.network
      .snapshot()
      .then((snapshot) => {
        if (!alive) return;
        setMode(snapshot.settings.mode);
        setUrl(snapshot.settings.url ?? "");
        setBypass(snapshot.settings.bypass ?? "");
        setLoaded(true);
      })
      .catch(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const build = (): NetworkProxySettings => {
    if (mode === "custom") {
      const trimmed = url.trim();
      return {
        mode,
        ...(trimmed ? { url: trimmed } : {}),
        ...(bypass.trim() ? { bypass: bypass.trim() } : {}),
      };
    }
    return { mode };
  };

  const run = async (action: "save" | "test") => {
    setBusy(true);
    setStatus(undefined);
    try {
      if (action === "save") {
        const saved = await services.network.save(build());
        setMode(saved.mode);
        setUrl(saved.url ?? "");
        setBypass(saved.bypass ?? "");
        setStatus({
          ok: true,
          message: label("已保存并应用", "Saved and applied"),
        });
      } else {
        const result = await services.network.test(build());
        setStatus({
          ok: result.ok,
          message: result.ok
            ? label("代理连接正常", "Proxy connection works")
            : (result.error ??
              label("代理连接失败", "Proxy connection failed")),
        });
      }
    } catch (error) {
      setStatus({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPanel title={label("网络代理", "Network proxy")}>
      <Form>
        <FormItem
          variant="inline"
          label={label("代理模式", "Proxy mode")}
          description={label(
            "选择“使用系统代理”时，沿用操作系统的代理设置。",
            "Choose “System proxy” to reuse the operating system's proxy settings.",
          )}
        >
          <Select
            label={label("代理模式", "Proxy mode")}
            width="compact"
            disabled={!loaded || busy}
            value={mode}
            options={[
              { value: "system", label: label("使用系统代理", "System proxy") },
              {
                value: "direct",
                label: label("直连（不使用代理）", "Direct (no proxy)"),
              },
              { value: "custom", label: label("自定义代理", "Custom proxy") },
            ]}
            onValueChange={(value) => setMode(value as NetworkProxyMode)}
          />
        </FormItem>
        {mode === "custom" && (
          <>
            <FormItem
              variant="inline"
              label={label("代理地址", "Proxy URL")}
              description={label(
                "支持 http、https、socks5，可包含账号密码，例如 http://user:pass@host:7890。",
                "Supports http, https and socks5, with optional credentials, e.g. http://user:pass@host:7890.",
              )}
            >
              <Input
                label={label("代理地址", "Proxy URL")}
                value={url}
                placeholder="http://127.0.0.1:7890"
                disabled={!loaded || busy}
                onChange={setUrl}
              />
            </FormItem>
            <FormItem
              variant="inline"
              label={label("不使用代理的地址", "Bypass list")}
              description={label(
                "逗号分隔，留空则使用默认值。",
                "Comma-separated; leave empty for the default.",
              )}
            >
              <Input
                label={label("不使用代理的地址", "Bypass list")}
                value={bypass}
                placeholder={DEFAULT_BYPASS}
                disabled={!loaded || busy}
                onChange={setBypass}
              />
            </FormItem>
          </>
        )}
      </Form>
      <div className="settings-actions">
        <Button
          variant="outline"
          disabled={!loaded || busy}
          onClick={() => void run("test")}
        >
          {label("测试连接", "Test connection")}
        </Button>
        <Button disabled={!loaded || busy} onClick={() => void run("save")}>
          {label("保存", "Save")}
        </Button>
      </div>
      {status && (
        <p
          role={status.ok ? "status" : "alert"}
          className="settings-description"
        >
          {status.message}
        </p>
      )}
    </SettingsPanel>
  );
}
