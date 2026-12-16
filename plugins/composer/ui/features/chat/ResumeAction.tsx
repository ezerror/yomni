import { useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { createFrontendServiceHandle } from "@yomni/plugin-sdk/frontend-services";
import { yomni } from "@yomni/plugin-sdk";
import { Menu } from "@yomni/ui/menu";
import { Tooltip } from "@yomni/ui/tooltip";
import { domainProjectId } from "../../app/project-scope";

interface Offer {
  runId: string;
  state: "pending" | "refused" | "unconfirmed" | "busy" | "hidden";
  witness: string;
}

export function useResumeOffer(
  project: string, sessionId: string | undefined, runId: string | undefined, pending: boolean,
) {
  const { services } = useApplicationPlatform();
  const { t } = useTranslation("core");
  const target = useMemo(() => {
    if (!runId || !sessionId) return;
    const projectId = domainProjectId(project);
    const scope = { sessionId, ...(projectId ? { projectId } : {}) };
    const handle = createFrontendServiceHandle(services, "runContinuations");
    return { scope, runId, handle };
  }, [services, project, sessionId, runId]);
  const [observed, setObserved] = useState<{ target: typeof target; offer?: Offer }>();
  const [saving, setSaving] = useState<typeof target>();
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (!target || pending || saving === target) return;
    const controller = new AbortController();
    const { scope, runId, handle } = target;
    void handle.call("offer", { args: [{ ...scope, runId }] }, { ...scope, signal: controller.signal })
      .then(response => {
        const offer = response as Offer;
        if (!controller.signal.aborted)
          setObserved(offer?.runId === runId ? { target, offer } : { target });
      }, () => {
        // An older run provider can still continue a turn, without dismissal.
        if (!controller.signal.aborted) setObserved({ target });
      });
    return () => controller.abort();
  }, [target, pending, generation, saving]);
  const current = observed?.target === target;
  const offer = current ? observed?.offer : undefined;
  const busy = !!target && (saving === target || offer?.state === "busy");
  useEffect(() => {
    if (!target || pending || saving === target) return;
    // Another view may have settled or dismissed this specific interruption.
    const refresh = () => setGeneration(value => value + 1);
    const timer = offer?.state === "busy" ? window.setTimeout(refresh, 2000) : undefined;
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [target, pending, saving, offer]);
  const dismiss = target && offer?.witness ? async () => {
    if (busy) return;
    setSaving(target);
    try {
      const { scope, handle } = target;
      const result = await handle.call("dismiss", {
        args: [{ ...scope, runId: offer.runId, witness: offer.witness }],
      }, scope) as { dismissed: boolean; unconfirmed: boolean };
      if (!result.dismissed) throw new Error("The interrupted turn changed.");
      setObserved(previous => previous?.target === target
        ? { target, offer: { ...offer, state: "hidden" } } : previous);
      if (result.unconfirmed)
        void yomni.toast.show({ level: "warning", text: t("conversation.resumeDismissUnconfirmed") }).catch(() => {});
    } catch {
      setGeneration(value => value + 1);
      void yomni.toast.show({ level: "warning", text: t("conversation.resumeDismissFailed") }).catch(() => {});
    } finally {
      setSaving(current => current === target ? undefined : current);
    }
  } : undefined;
  return { visible: !target || (current && offer?.state !== "hidden"), busy, dismiss };
}

export function ResumeAction({ offer, enabled, label, children }: {
  offer: ReturnType<typeof useResumeOffer>; enabled: boolean; label: string; children: ReactElement;
}) {
  const { t } = useTranslation("core");
  const [open, setOpen] = useState(false);
  const available = enabled && !!offer.dismiss;
  useEffect(() => {
    if (!available) setOpen(false);
  }, [available]);
  // An open tooltip can take Escape before the context menu. Keep the same
  // trigger mounted but give the menu sole keyboard ownership until it closes.
  const trigger = <Tooltip content={label} disabled={available && open}>{children}</Tooltip>;
  if (!available) return trigger;
  return (
    <Menu contextOnly size="compact" className="composer-resume-menu" onOpenChange={setOpen}
      label={t("conversation.resume")}
      items={[{ label: t("conversation.dismissResume"), disabled: offer.busy,
        onSelect: () => void offer.dismiss?.() }]}>
      {trigger}
    </Menu>
  );
}
