import { type ReactNode, useId, useState } from "react";
import type {
  AgentLaunchApprovalMode,
  AgentLaunchCatalogItem,
  AgentLaunchOverride,
  AgentLaunchPreferences,
  AgentLaunchSurface,
} from "@yomni/contracts/model-cli";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { ArrowUpRight, Terminal } from "@yomni/ui/icons";
import { Button, Input, Select, Textarea } from "@yomni/ui/primitives";
import {
  Form,
  FormItem,
  requestSettingsNavigation,
  SettingsLeaveGuard,
} from "@yomni/ui/settings";
import type { AgentLaunchCopy } from "./agent-launch-copy";

const inherit = "inherit";

export function withAgentOverride(
  preferences: AgentLaunchPreferences,
  id: string,
  override: AgentLaunchOverride,
): AgentLaunchPreferences {
  const overrides = { ...preferences.overrides };
  if (Object.keys(override).length) overrides[id] = override;
  else delete overrides[id];
  return { ...preferences, overrides };
}

function InstallLink({ url, copy }: { url: string; copy: AgentLaunchCopy }) {
  return (
    <Button asChild variant="quiet" size="small">
      <a href={url} target="_blank" rel="noreferrer" data-open-external="true">
        {copy("install")} <ArrowUpRight size={13} />
      </a>
    </Button>
  );
}

export function AgentLaunchEditor({
  agent,
  preferences,
  busy,
  error,
  copy,
  onClose,
  modelAction,
  onSave,
}: {
  agent?: AgentLaunchCatalogItem | undefined;
  preferences: AgentLaunchPreferences;
  busy: boolean;
  error?: "unavailable" | "saveFailed" | undefined;
  copy: AgentLaunchCopy;
  onClose(): void;
  modelAction?: ReactNode;
  onSave(preferences: AgentLaunchPreferences, confirmFull: boolean): void;
}) {
  const formId = useId();
  const override = agent ? preferences.overrides[agent.id] : undefined;
  const custom =
    !agent || preferences.customAgents.some(({ id }) => id === agent.id);
  const hasTerminal = !agent || agent.surfaces.includes("terminal");
  const [name, setName] = useState(agent?.name ?? "");
  const [executable, setExecutable] = useState(agent?.executable ?? "");
  const initialArgs = agent?.args.join("\n") ?? "";
  const [args, setArgs] = useState(initialArgs);
  const [resetCommand, setResetCommand] = useState(false);
  const [surface, setSurface] = useState(override?.surface ?? inherit);
  const [approval, setApproval] = useState(override?.approvalMode ?? inherit);
  const [windowsSandbox, setWindowsSandbox] = useState(
    override?.windowsSandbox ?? inherit,
  );
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const dirty =
    name !== (agent?.name ?? "") ||
    executable !== (agent?.executable ?? "") ||
    args !== initialArgs ||
    resetCommand ||
    surface !== (override?.surface ?? inherit) ||
    approval !== (override?.approvalMode ?? inherit) ||
    windowsSandbox !== (override?.windowsSandbox ?? inherit);
  const close = () => requestSettingsNavigation(onClose);
  const title = agent?.name ?? copy("add");
  const preferredSurface =
    surface === inherit
      ? preferences.defaultSurface
      : (surface as AgentLaunchSurface);
  const approvalModes =
    (agent?.surfaces.includes(preferredSurface)
      ? agent.approvalModesBySurface[preferredSurface]
      : agent?.approvalModes) ?? [];
  const selectedApproval = approvalModes.includes(
    approval as AgentLaunchApprovalMode,
  )
    ? approval
    : inherit;
  const approvalToSave =
    selectedApproval === inherit && surface === (override?.surface ?? inherit)
      ? approval
      : selectedApproval;

  function save() {
    const command = executable.trim();
    const terminalArgs =
      args === initialArgs && agent
        ? agent.args
        : args.length
          ? args.split(/\r?\n/)
          : [];
    if (
      (hasTerminal &&
        !command &&
        !resetCommand &&
        (custom || executable !== agent?.executable)) ||
      (custom && !name.trim())
    ) {
      setInvalid(true);
      return;
    }
    const id = agent?.id ?? `custom:${crypto.randomUUID()}`;
    const nextOverride: AgentLaunchOverride = {
      ...(override?.enabled === undefined ? {} : { enabled: override.enabled }),
      ...(surface === inherit
        ? {}
        : { surface: surface as AgentLaunchSurface }),
      ...(approvalToSave === inherit
        ? {}
        : { approvalMode: approvalToSave as AgentLaunchApprovalMode }),
      ...(windowsSandbox === "unelevated" ? { windowsSandbox } : {}),
      ...(hasTerminal &&
      !custom &&
      !resetCommand &&
      command !== agent?.defaultExecutable
        ? { executable: command }
        : {}),
      ...(hasTerminal &&
      !custom &&
      !resetCommand &&
      (args !== initialArgs || override?.args !== undefined)
        ? { args: terminalArgs }
        : {}),
    };
    let next = withAgentOverride(preferences, id, nextOverride);
    if (custom) {
      const definition = {
        id,
        name: name.trim(),
        executable: command,
        args: terminalArgs,
      };
      next = {
        ...next,
        customAgents: agent
          ? next.customAgents.map((candidate) =>
              candidate.id === id ? definition : candidate,
            )
          : [...next.customAgents, definition],
      };
    }
    onSave(
      next,
      approvalToSave === "full" && override?.approvalMode !== "full",
    );
  }

  function remove() {
    if (!agent) return;
    const next = withAgentOverride(preferences, agent.id, {});
    onSave(
      {
        ...next,
        defaultAgentId:
          next.defaultAgentId === agent.id ? null : next.defaultAgentId,
        customAgents: next.customAgents.filter(({ id }) => id !== agent.id),
      },
      false,
    );
  }

  return (
    <Dialog
      open
      size="default"
      title={confirmRemoval ? copy("removeTitle", { name: title }) : title}
      icon={<Terminal size={18} />}
      onOpenChange={(open) => !open && !busy && close()}
      footer={
        confirmRemoval ? (
          <>
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => setConfirmRemoval(false)}
            >
              {copy("cancel")}
            </Button>
            <Button variant="primary" loading={busy} onClick={remove}>
              {copy("remove")}
            </Button>
          </>
        ) : (
          <>
            {agent && custom && (
              <Button
                variant="quiet"
                className="agent-launch-remove"
                disabled={busy}
                onClick={() => setConfirmRemoval(true)}
              >
                {copy("remove")}
              </Button>
            )}
            <Button variant="quiet" disabled={busy} onClick={close}>
              {copy("cancel")}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              loading={busy}
            >
              {copy("save")}
            </Button>
          </>
        )
      }
    >
      <SettingsLeaveGuard dirty={dirty} busy={busy} />
      {confirmRemoval ? (
        <p>{copy("removeDescription")}</p>
      ) : (
        <Form
          id={formId}
          className="agent-launch-editor"
          aria-label={copy("details")}
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) save();
          }}
        >
          {custom && (
            <Input
              name="name"
              label={copy("displayName")}
              value={name}
              onChange={setName}
              maxLength={100}
              disabled={busy}
              required
            />
          )}
          {hasTerminal && (
            <Input
              name="executable"
              label={copy("executable")}
              hint={copy("executableHint")}
              value={executable}
              autoComplete="off"
              spellCheck={false}
              maxLength={4096}
              onChange={(value) => {
                setExecutable(value);
                setResetCommand(false);
              }}
              disabled={busy}
              required
            />
          )}
          {hasTerminal && (
            <Textarea
              name="arguments"
              label={copy("arguments")}
              hint={copy("argumentsHint")}
              value={args}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setArgs(event.currentTarget.value);
                setResetCommand(false);
              }}
              disabled={busy}
              rows={3}
            />
          )}
          {hasTerminal &&
            !custom &&
            (override?.executable !== undefined ||
              override?.args !== undefined) && (
              <Button
                size="small"
                variant="quiet"
                className="agent-launch-editor-reset"
                disabled={busy || resetCommand}
                onClick={() => {
                  setExecutable(agent?.defaultExecutable ?? "");
                  setArgs("");
                  setResetCommand(true);
                }}
              >
                {copy("useInheritedCommand")}
              </Button>
            )}
          {agent && agent.surfaces.length > 1 && (
            <FormItem label={copy("openWith")} variant="inline">
              <Select
                label={copy("openWith")}
                value={surface}
                disabled={busy}
                options={[
                  { value: inherit, label: copy("inherit") },
                  ...agent.surfaces.map((value) => ({
                    value,
                    label: copy(value),
                    disabled:
                      value === "terminal" &&
                      agent.chatReady &&
                      !agent.terminalReady,
                  })),
                ]}
                onValueChange={setSurface}
              />
            </FormItem>
          )}
          {approvalModes.length > 1 && (
            <FormItem label={copy("approval")} variant="inline">
              <Select
                label={copy("approval")}
                value={selectedApproval}
                disabled={busy}
                options={[
                  { value: inherit, label: copy("inherit") },
                  ...approvalModes.map((value) => ({
                    value,
                    label: copy(value),
                  })),
                ]}
                onValueChange={setApproval}
              />
            </FormItem>
          )}
          {agent?.windowsSandboxConfigurable && (
            <FormItem
              label={copy("windowsSandbox")}
              {...(windowsSandbox === "unelevated"
                ? { description: copy("sandboxCompatibilityNote") }
                : {})}
              variant="inline"
            >
              <Select
                label={copy("windowsSandbox")}
                value={windowsSandbox}
                disabled={busy}
                options={[
                  { value: inherit, label: copy("sandboxDefault") },
                  { value: "unelevated", label: copy("sandboxCompatibility") },
                ]}
                onValueChange={(value) =>
                  setWindowsSandbox(value === "unelevated" ? value : inherit)
                }
              />
            </FormItem>
          )}
          {agent && hasTerminal && !agent.terminalReady && (
            <div className="agent-launch-editor-help">
              <p>
                {copy(
                  agent.installed || !agent.installUrl
                    ? "missingExecutable"
                    : "downloadAgent",
                )}
              </p>
              {!agent.installed && agent.installUrl && (
                <InstallLink url={agent.installUrl} copy={copy} />
              )}
            </div>
          )}
          {agent && modelAction && (
            <div className="agent-launch-editor-help">
              {!agent.chatReady && <p>{copy("cannotOpenChat")}</p>}
              {modelAction}
            </div>
          )}
          {invalid && (
            <DialogNotice tone="error">{copy("invalidInput")}</DialogNotice>
          )}
        </Form>
      )}
      {error && <DialogNotice tone="error">{copy(error)}</DialogNotice>}
    </Dialog>
  );
}
