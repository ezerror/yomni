import { useEffect, useState } from "react";
import { Button } from "@anypal/ui/primitives";
import { Dialog, DialogNotice } from "@anypal/ui/dialog";

export function CloseApplicationDialog() {
  const [state, setState] = useState({ open: false, tray: false });
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void window.pal.desktopShell
        .closeState()
        .then((value) => {
          if (active) {
            setState(value);
            setRemember(false);
            setError("");
          }
        })
        .catch(console.warn);
    };
    const unsubscribe = window.pal.desktopShell.onCloseRequest(refresh);
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  const choose = async (choice: "cancel" | "tray" | "exit") => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await window.pal.desktopShell.closeChoice(choice, remember);
      setState((value) => ({ ...value, open: false }));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "无法关闭应用，请重试。",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={state.open}
      title="退出 PAL？"
      description="收进托盘后，运行中的任务会继续。退出应用会停止运行中的任务。"
      onOpenChange={(open) => {
        if (!open) void choose("cancel");
      }}
      footer={
        <>
          <Button
            variant="quiet"
            disabled={busy}
            onClick={() => void choose("cancel")}
          >
            取消
          </Button>
          {state.tray && (
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => void choose("tray")}
            >
              最小化到托盘
            </Button>
          )}
          <Button
            variant="primary"
            data-tone="danger"
            disabled={busy}
            onClick={() => void choose("exit")}
          >
            退出
          </Button>
        </>
      }
    >
      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          cursor: "pointer",
        }}
      >
        <input
          type="checkbox"
          checked={remember}
          disabled={busy}
          onChange={(event) => setRemember(event.target.checked)}
        />
        不再询问
      </label>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
    </Dialog>
  );
}
