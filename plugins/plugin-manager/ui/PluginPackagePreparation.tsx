import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "@anypal/ui/icons";
import { Button } from "@anypal/ui/primitives";
import { Dialog } from "@anypal/ui/dialog";
import type {
  PluginInstallPlan,
  PluginPackagePreparation,
} from "@anypal/contracts";
import { usePluginActions } from "./plugin-api";

export function usePluginPackagePreparation() {
  const { pluginMarketApi } = usePluginActions();
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<PluginPackagePreparation | null>(
    null,
  );
  const cancelling = useRef(false);

  useEffect(() => {
    if (!pending) return;
    let active = true;
    const poll = () => {
      void pluginMarketApi
        .packagePreparation()
        .then((value) => {
          if (active && value && !cancelling.current) setProgress(value);
        })
        .catch(() => {});
    };
    poll();
    const timer = setInterval(poll, 300);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [pending]);

  const importPackage = async (): Promise<PluginInstallPlan | undefined> => {
    cancelling.current = false;
    setProgress({ phase: "checking" });
    setPending(true);
    try {
      const plan = await pluginMarketApi.importPackage();
      if (plan && cancelling.current) {
        await pluginMarketApi.discardInstallPlan(plan.token);
        return undefined;
      }
      return plan;
    } catch (cause) {
      if (cancelling.current) return undefined;
      throw cause;
    } finally {
      setPending(false);
      setProgress(null);
    }
  };
  const cancel = () => {
    cancelling.current = true;
    setProgress((current) => ({ ...current, phase: "cancelling" }));
    void pluginMarketApi.cancelPackagePreparation().catch(() => {});
  };
  return { pending, progress, importPackage, cancel };
}

export function PluginPackagePreparationDialog({
  progress,
  cancel,
  zh,
}: {
  progress: PluginPackagePreparation | null;
  cancel(): void;
  zh: boolean;
}) {
  const cancelling = progress?.phase === "cancelling";
  const preparing = progress?.phase === "preparing";
  return (
    <Dialog
      open
      size="compact"
      title={zh ? "正在检查插件包" : "Checking plugin package"}
      onOpenChange={(open) => {
        if (!open && !cancelling) cancel();
      }}
      footer={
        <Button variant="quiet" disabled={cancelling} onClick={cancel}>
          {cancelling
            ? zh
              ? "正在取消…"
              : "Cancelling…"
            : zh
              ? "取消"
              : "Cancel"}
        </Button>
      }
    >
      <div className="plugin-package-preparation" role="status">
        <LoaderCircle size={16} className="mu-spin" aria-hidden="true" />
        <span>
          {cancelling
            ? zh
              ? "正在停止安装准备…"
              : "Stopping preparation…"
            : preparing
              ? zh
                ? "正在准备插件与依赖…"
                : "Preparing the plugin and dependencies…"
              : zh
                ? "正在校验安装包…"
                : "Verifying the package…"}
          {progress?.packageName && <small>{progress.packageName}</small>}
        </span>
      </div>
    </Dialog>
  );
}
