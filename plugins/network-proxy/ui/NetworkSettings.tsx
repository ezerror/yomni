import { ConnectionPreview } from "@yomni/ui/settings";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Select } from "@yomni/ui/primitives";
import {
  Form,
  FormItem,
  SettingsPage,
  SettingsPanel,
  SettingsSurface,
  SettingsFormActions,
  SettingsLeaveGuard,
} from "@yomni/ui/settings";
import type { NetworkProxyMode, NetworkProxySettings } from "@yomni/contracts";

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
  const [savedSettings, setSavedSettings] = useState<NetworkProxySettings>({
    mode: "system",
  });
  const [testing, setTesting] = useState(false);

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
        setSavedSettings(snapshot.settings);
      })
      .catch(() => {
        if (alive)
          setStatus({
            ok: false,
            message: label(
              "无法加载网络设置，请重新打开设置后重试。",
              "Could not load network settings. Reopen settings and retry.",
            ),
          });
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
    setTesting(action === "test");
    try {
      if (action === "save") {
        const saved = await services.network.save(build());
        setMode(saved.mode);
        setUrl(saved.url ?? "");
        setBypass(saved.bypass ?? "");
        setSavedSettings(saved);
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
            : label(
                "连接失败，请检查代理地址和网络后重试。",
                "Connection failed. Check the proxy address and network, then retry.",
              ),
        });
      }
    } catch (error) {
      console.warn("Network settings action failed", error);
      setStatus({
        ok: false,
        message: label(
          "无法保存或测试网络设置，请检查代理地址后重试。",
          "Could not save or test network settings. Check the proxy address and retry.",
        ),
      });
    } finally {
      setTesting(false);
      setBusy(false);
    }
  };

  const dirty =
    loaded &&
    JSON.stringify(build()) !==
      JSON.stringify({
        mode: savedSettings.mode,
        ...(savedSettings.mode === "custom" && savedSettings.url
          ? { url: savedSettings.url }
          : {}),
        ...(savedSettings.mode === "custom" && savedSettings.bypass
          ? { bypass: savedSettings.bypass }
          : {}),
      });
  const discard = () => {
    setMode(savedSettings.mode);
    setUrl(savedSettings.url ?? "");
    setBypass(savedSettings.bypass ?? "");
    setStatus(undefined);
  };
  useEffect(() => {
    if (!status?.ok) return;
    const timer = window.setTimeout(() => setStatus(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [status]);

  return (
    <SettingsSurface locale={zh ? "zh-CN" : "en"}>
      <SettingsLeaveGuard dirty={dirty} busy={busy} onDiscard={discard} />
      <SettingsPage
        title={label("网络", "Network")}
        actions={
          <Button
            variant="outline"
            disabled={!loaded || busy}
            onClick={() => void run("test")}
          >
            {label("测试连接", "Test connection")}
          </Button>
        }
      >
        <ConnectionPreview
          state={
            testing
              ? "busy"
              : status?.ok
                ? "success"
                : status
                  ? "error"
                  : "idle"
          }
          via={
            mode === "direct"
              ? ""
              : mode === "system"
                ? label("系统代理", "System proxy")
                : label("自定义代理", "Custom proxy")
          }
          target={label("模型服务", "Model service")}
          status={
            testing
              ? label("正在连接…", "Connecting…")
              : (status?.message ?? label("待检测", "Not tested"))
          }
        />
        <SettingsPanel title={label("代理", "Proxy")}>
          <Form>
            <FormItem variant="inline" label={label("代理模式", "Proxy mode")}>
              <Select
                label={label("代理模式", "Proxy mode")}
                width="compact"
                disabled={!loaded || busy}
                value={mode}
                options={[
                  {
                    value: "system",
                    label: label("使用系统代理", "System proxy"),
                  },
                  {
                    value: "direct",
                    label: label("直连（不使用代理）", "Direct (no proxy)"),
                  },
                  {
                    value: "custom",
                    label: label("自定义代理", "Custom proxy"),
                  },
                ]}
                onValueChange={(value) => {
                  setStatus(undefined);
                  setMode(value as NetworkProxyMode);
                }}
              />
            </FormItem>
            {mode === "custom" && (
              <>
                <FormItem
                  variant="inline"
                  controlWidth="long"
                  label={label("代理地址", "Proxy URL")}
                >
                  <Input
                    label={label("代理地址", "Proxy URL")}
                    hideLabel
                    value={url}
                    placeholder="http://127.0.0.1:7890"
                    disabled={!loaded || busy}
                    onChange={(v) => {
                      setStatus(undefined);
                      setUrl(v);
                    }}
                  />
                </FormItem>
                <FormItem
                  variant="inline"
                  controlWidth="long"
                  label={label("不使用代理的地址", "Bypass list")}
                >
                  <Input
                    label={label("不使用代理的地址", "Bypass list")}
                    hideLabel
                    value={bypass}
                    placeholder={DEFAULT_BYPASS}
                    disabled={!loaded || busy}
                    onChange={(v) => {
                      setStatus(undefined);
                      setBypass(v);
                    }}
                  />
                </FormItem>
              </>
            )}
          </Form>
        </SettingsPanel>
        {dirty && (
          <SettingsFormActions>
            <Button variant="quiet" disabled={busy} onClick={discard}>
              {label("取消", "Cancel")}
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() => void run("save")}
            >
              {label("保存", "Save")}
            </Button>
          </SettingsFormActions>
        )}
      </SettingsPage>
    </SettingsSurface>
  );
}
