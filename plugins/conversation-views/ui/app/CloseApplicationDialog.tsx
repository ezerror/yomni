import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { Button } from "@anypal/ui/primitives";
import { Dialog, DialogNotice } from "@anypal/ui/dialog";
import { applicationPlatform } from "@anypal/plugin-sdk/application";
import {
  observeAccountSession,
  observePluginChanges,
  applicationServices,
} from "@anypal/plugin-sdk/application-clients";
import { runApi } from "./run-api";
import { closeBehavior, saveCloseBehavior } from "./window-preferences";
import {
  TRAY_CONVERSATION_PREFIX,
  WORKBENCH_OPEN_CONVERSATION,
  workbenchTrayMenu,
  workbenchJumpList,
} from "./workbench-tray";

export function CloseApplicationDialog() {
  const { t } = useTranslation("core");
  const [state, setState] = useState({ open: false, tray: false });
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let version = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const platform = applicationPlatform();
    const services = applicationServices();
    const show = async () => {
      await platform.window.restore();
      await platform.window.show();
    };
    const refresh = async () => {
      const current = ++version;
      const session = await services.userAccounts.session();
      const [conversations, behavior] = await Promise.all([
        session.user ? services.conversations.catalog().catch(() => []) : [],
        closeBehavior().catch(() => "ask" as const),
      ]);
      if (!active || current !== version) return;
      const tray = await platform.tray.set({
        tooltip: "PAL",
        menu: workbenchTrayMenu(conversations, behavior, !!session.user, t),
      });
      await platform.jumpList.set(
        workbenchJumpList(conversations, !!session.user, t),
      );
      if (active && current === version)
        setState((value) => ({ ...value, tray }));
      return tray;
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh().catch(console.warn), 150);
    };
    const unsubscribe = platform.window.onCloseRequested(() => {
      void (async () => {
        const session = await services.userAccounts.session();
        if (!active) return;
        if (!session.user) return platform.window.completeClose("close");
        const behavior = await closeBehavior().catch(() => "ask" as const);
        if (!active) return;
        if (behavior === "exit") return services.application.quit();
        if (behavior === "hide") {
          if (await refresh()) return platform.window.completeClose("hide");
        }
        setState((value) => ({ ...value, open: true }));
        setRemember(false);
        setError("");
      })().catch(() => {
        if (active) {
          setState((value) => ({ ...value, open: true }));
          setError(t("close.failed"));
        }
      });
    });
    const activate = platform.tray.onActivate(
      () => void show().catch(console.warn),
    );
    const action = platform.tray.onAction(({ id }) => {
      void (async () => {
        if (id === "quit") return services.application.quit();
        if (id.startsWith("close:")) {
          const behavior = id.slice(6);
          if (behavior === "ask" || behavior === "hide" || behavior === "exit")
            await saveCloseBehavior(behavior);
          return refresh();
        }
        await show();
        if (id === "new-conversation")
          window.dispatchEvent(new Event("pal.new-conversation"));
        else if (id.startsWith(TRAY_CONVERSATION_PREFIX))
          window.dispatchEvent(
            new CustomEvent(WORKBENCH_OPEN_CONVERSATION, {
              detail: { sessionId: id.slice(TRAY_CONVERSATION_PREFIX.length) },
            }),
          );
      })().catch(console.warn);
    });
    const accounts = observeAccountSession(schedule);
    const plugins = observePluginChanges(schedule);
    const conversations = services.conversations.onChanged(schedule);
    const runs = runApi.onEvent((event) => {
      if (
        [
          "run.started",
          "run.completed",
          "run.failed",
          "run.paused",
          "run.resumed",
        ].includes(event.type)
      )
        schedule();
    });
    void refresh().catch(console.warn);
    return () => {
      active = false;
      clearTimeout(timer);
      unsubscribe();
      activate();
      action();
      accounts();
      plugins();
      conversations();
      runs();
      void platform.jumpList.clear().catch(() => {});
    };
  }, [t]);
  const choose = async (choice: "cancel" | "tray" | "exit") => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (choice !== "cancel" && remember)
        await saveCloseBehavior(choice === "tray" ? "hide" : "exit");
      if (choice === "exit") await applicationServices().application.quit();
      else
        await applicationPlatform().window.completeClose(
          choice === "tray" ? "hide" : "cancel",
        );
      setState((value) => ({ ...value, open: false }));
    } catch {
      setError(t("close.failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={state.open}
      title={t("close.title")}
      description={t("close.description")}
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
            {t("close.cancel")}
          </Button>
          {state.tray && (
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => void choose("tray")}
            >
              {t("close.tray")}
            </Button>
          )}
          <Button
            variant="primary"
            data-tone="danger"
            disabled={busy}
            onClick={() => void choose("exit")}
          >
            {t("close.exit")}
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
        {t("close.remember")}
      </label>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
    </Dialog>
  );
}
