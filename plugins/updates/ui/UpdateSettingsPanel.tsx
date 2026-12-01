import { localizeMetadata } from "@yomni/contracts";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { Button } from "@yomni/ui/primitives";
import { Form, FormItem, SettingsPanel } from "@yomni/ui/settings";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

const copy = {
  title: {
    title: "Application updates",
    locales: { zh: { title: "应用更新" } },
  },
  version: {
    title: "Installed version",
    locales: { zh: { title: "已安装版本" } },
  },
  check: { title: "Check for updates", locales: { zh: { title: "检查更新" } } },
  available: {
    title: "An update is available. Open it from the status bar.",
    locales: { zh: { title: "发现新版本，可从状态栏查看。" } },
  },
  current: {
    title: "You are up to date",
    locales: { zh: { title: "已是最新版本" } },
  },
  failed: {
    title: "Could not check for updates. Try again.",
    locales: { zh: { title: "无法检查更新，请重试。" } },
  },
};

export default function UpdateSettingsPanel() {
  const { updates } = useApplicationServices();
  const { i18n } = useTranslation("core");
  const text = (key: keyof typeof copy) =>
    localizeMetadata(copy[key], i18n.language).title;
  const [version, setVersion] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<"available" | "current" | "failed">();

  useEffect(() => {
    let active = true;
    void updates
      .snapshot()
      .then(({ currentVersion }) => {
        if (active) setVersion(currentVersion);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [updates]);

  async function check() {
    setResult(undefined);
    setChecking(true);
    try {
      const state = await updates.check();
      setVersion(state.currentVersion);
      setResult(
        state.phase === "error"
          ? "failed"
          : state.release
            ? "available"
            : "current",
      );
    } catch {
      setResult("failed");
    } finally {
      setChecking(false);
    }
  }

  return (
    <SettingsPanel title={text("title")}>
      <Form>
        <FormItem
          label={text("version")}
          {...(version ? { description: version } : {})}
          variant="inline"
        >
          <Button size="small" loading={checking} onClick={() => void check()}>
            {text("check")}
          </Button>
        </FormItem>
      </Form>
      {result && (
        <p
          className="settings-description"
          role={result === "failed" ? "alert" : "status"}
        >
          {text(result)}
        </p>
      )}
    </SettingsPanel>
  );
}
