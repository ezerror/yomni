import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SshProfile } from "@yomni/contracts/ssh";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { Button, PopoverMorph, StatusBarButton } from "@yomni/ui";
import { ChevronRight, Server } from "@yomni/ui/icons";
import { useRemoteText } from "./text";
import "./status-bar.css";

function hasConnection(status: SshProfile["status"]) {
  return (
    status === "connected" ||
    status === "connecting" ||
    status === "reconnecting"
  );
}

export function SshStatusItem({
  onOpenSettings,
}: {
  onOpenSettings: (section: string) => void;
}) {
  const { ssh } = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const text = useRemoteText();
  const zh = i18n.language.startsWith("zh");
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [profiles, setProfiles] = useState<readonly SshProfile[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [operationFailed, setOperationFailed] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const changes = ssh.changes(controller.signal);
    const fail = () => {
      if (!controller.signal.aborted) setLoadFailed(true);
    };
    const refresh = async () => {
      try {
        const next = await ssh.list();
        if (!controller.signal.aborted) {
          setProfiles(next);
          setLoadFailed(false);
        }
      } catch {
        fail();
      }
    };
    void (async () => {
      try {
        await refresh();
        for await (const _ of changes) await refresh();
      } finally {
        await changes.return?.();
      }
    })().catch(fail);
    return () => controller.abort();
  }, [ssh, refreshKey]);

  const attachPanel = useCallback((element: HTMLElement | null) => {
    panel.current = element;
    if (!element) return;
    const frame = requestAnimationFrame(() =>
      element.focus({ preventScroll: true }),
    );
    return () => {
      cancelAnimationFrame(frame);
      panel.current = null;
    };
  }, []);

  function changeOpen(next: boolean) {
    if (
      !next &&
      (panel.current?.contains(document.activeElement) ||
        document.activeElement === document.body)
    ) {
      anchor?.focus({ preventScroll: true });
    }
    if (next && loadFailed) setRefreshKey((key) => key + 1);
    setOpen(next);
  }

  async function toggleConnection(profile: SshProfile) {
    if (pending.has(profile.id)) return;
    setPending((current) => new Set(current).add(profile.id));
    setOperationFailed(false);
    try {
      if (hasConnection(profile.status)) await ssh.disconnect(profile.id);
      else await ssh.connect(profile.id);
    } catch {
      setOperationFailed(true);
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(profile.id);
        return next;
      });
    }
  }

  const connected = profiles?.filter(
    (profile) => profile.status === "connected",
  );
  const count = connected?.length;
  const hosts =
    connected && profiles
      ? [
          ...connected,
          ...profiles.filter((profile) => profile.status !== "connected"),
        ]
      : [];
  const caption =
    count === undefined
      ? "SSH"
      : zh
        ? `${count} 个主机`
        : `${count} ${count === 1 ? "host" : "hosts"}`;
  return (
    <>
      <StatusBarButton
        ref={setAnchor}
        label={`${text("title")} · ${caption}`}
        data-status-active={!!count}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        onClick={() => changeOpen(!open)}
      >
        <Server size={13} aria-hidden />
        {caption}
      </StatusBarButton>
      <PopoverMorph
        open={open}
        onOpenChange={changeOpen}
        anchor={anchor}
        placement="above-end"
        className="ssh-hosts-popover"
      >
        <section
          className="yomni-status-bar-compact-card ssh-hosts-card"
          id={id}
          role="dialog"
          aria-labelledby={`${id}-heading`}
          tabIndex={-1}
          ref={attachPanel}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            changeOpen(false);
          }}
        >
          <header className="yomni-status-bar-card-header">
            <strong id={`${id}-heading`}>{text("hosts")}</strong>
          </header>
          <div className="ssh-hosts-body">
            {loadFailed && (
              <div className="ssh-hosts-notice">
                <span role="status">{text("loadFailed")}</span>
                <Button
                  variant="ghost"
                  size="small"
                  onClick={() => setRefreshKey((key) => key + 1)}
                >
                  {text("retry")}
                </Button>
              </div>
            )}
            {operationFailed && (
              <p className="ssh-hosts-message" role="alert">
                {text("failed")}
              </p>
            )}
            {!hosts.length && !loadFailed && (
              <p className="ssh-hosts-message" role="status">
                {text(profiles ? "empty" : "loading")}
              </p>
            )}
            {!!hosts.length && (
              <ul className="ssh-hosts-list">
                {hosts.map((profile) => {
                  const action = t(
                    hasConnection(profile.status)
                      ? "ssh.disconnect"
                      : "ssh.connect",
                  );
                  return (
                    <li key={profile.id} className="ssh-hosts-row">
                      <span
                        className="ssh-host-dot"
                        data-status={profile.status}
                        aria-hidden
                      />
                      <div className="ssh-host-info">
                        <strong>{profile.name}</strong>
                        <span>{t(`ssh.${profile.status}`)}</span>
                      </div>
                      <Button
                        variant="ghost"
                        size="small"
                        disabled={pending.has(profile.id)}
                        aria-label={`${action} · ${profile.name}`}
                        onClick={() => void toggleConnection(profile)}
                      >
                        {action}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <footer className="ssh-hosts-footer">
            <Button
              variant="ghost"
              size="small"
              onClick={() => {
                setOpen(false);
                onOpenSettings("remote");
              }}
            >
              {text("manageHosts")}
              <ChevronRight size={14} aria-hidden />
            </Button>
          </footer>
        </section>
      </PopoverMorph>
    </>
  );
}
