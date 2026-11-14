import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Button } from "@yomni/ui/primitives";
import type { SshHostKeyChallenge } from "@yomni/contracts/ssh";
import {
  observePluginChanges,
  useApplicationServices,
} from "@yomni/plugin-sdk/application-clients";

import "./ssh-host-key.css";

/** Connection identity prompts belong to this application, including connects started outside settings. */
export function SshHostKeyRequests() {
  const services = useApplicationServices();
  const platform = useApplicationPlatform();

  const { t } = useTranslation("core");
  const [revision, setRevision] = useState(0);
  const [requests, setRequests] = useState<readonly SshHostKeyChallenge[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(
    () =>
      observePluginChanges(() => setRevision((value) => value + 1), platform),
    [platform],
  );
  useEffect(() => {
    const controller = new AbortController();
    const events = services.ssh.trustRequests(controller.signal);
    void (async () => {
      try {
        for await (const request of events) {
          if (controller.signal.aborted) break;
          setRequests((current) =>
            current.some((value) => value.id === request.id)
              ? current
              : [...current, request],
          );
        }
      } catch {
        /* An optional SSH owner can be disabled; catalog changes reconnect the subscription. */
      } finally {
        if (!controller.signal.aborted) setRequests([]);
      }
    })();
    return () => {
      controller.abort();
      void events.return?.().catch(() => {});
      setRequests([]);
    };
  }, [revision]);
  const request = requests[0];
  async function respond(accepted: boolean) {
    if (!request || busy) return;
    setBusy(true);
    try {
      await services.ssh.trust(request.id, accepted);
    } catch {
      setFailed(true);
    } finally {
      setRequests((current) =>
        current.filter((value) => value.id !== request.id),
      );
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={!!request}
      onOpenChange={(open) => {
        if (!open) void respond(false);
      }}
      size="compact"
      title={t(request?.previous ? "ssh.hostKeyChanged" : "ssh.hostKeyTitle")}
      description={t("ssh.hostKeyDescription")}
      className="ssh-host-key-dialog"
      footer={
        <>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void respond(false)}
          >
            {t("ssh.hostKeyCancel")}
          </Button>
          <Button disabled={busy} onClick={() => void respond(true)}>
            {t("ssh.hostKeyTrust")}
          </Button>
        </>
      }
    >
      {failed && (
        <DialogNotice tone="error">{t("ssh.hostKeyExpired")}</DialogNotice>
      )}
      {request && (
        <dl className="ssh-host-key-identity">
          <dt>{t("ssh.hostKeyHost")}</dt>
          <dd>{request.host}</dd>
          <dt>{t("ssh.hostKeyFingerprint")}</dt>
          <dd>
            <code>{request.fingerprint}</code>
          </dd>
          {request.previous && (
            <>
              <dt>{t("ssh.hostKeyPrevious")}</dt>
              <dd>
                <code>{request.previous}</code>
              </dd>
            </>
          )}
        </dl>
      )}
    </Dialog>
  );
}
