import {
  ArrowLeft,
  Check,
  FolderOpen,
  LoaderCircle,
  Pencil,
  Plus,
  ShieldAlert,
  Square,
  Trash2,
  Users,
} from "@yomni/ui/icons";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ModelSelection } from "@yomni/contracts";
import {
  AssistantAvatar,
  Button,
  Dialog,
  IconButton,
  Input,
  QuestionInteraction,
  Tooltip,
} from "@yomni/ui";
import { MarkdownView } from "@yomni/ui/markdown";
import {
  GROUP_MAX_MEMBERS,
  GROUP_MIN_MEMBERS,
  type GroupChat,
  type GroupConfigure,
  type GroupInteraction,
  type GroupInteractionInput,
  type GroupMember,
  type GroupMessage,
  type GroupSend,
  type GroupSummary,
} from "../shared/group-chat";
import { client } from "./client";
import { GroupChatComposer } from "./GroupChatComposer";
import "./group-chat-i18n";

function GroupIconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <IconButton
        aria-label={label}
        variant="quiet"
        size="small"
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </IconButton>
    </Tooltip>
  );
}

export function GroupChatSidebar({
  groups,
  activeId,
  onSelect,
  onCreate,
}: {
  groups: readonly GroupSummary[];
  activeId?: string | null;
  onSelect(id: string): void;
  onCreate(): void;
}) {
  const { t } = useTranslation("assistants");
  return (
    <section className="yomni-group-sidebar" aria-label={t("groupChats")}>
      <div className="yomni-group-sidebar-heading">
        <span>{t("groupChats")}</span>
        <GroupIconButton label={t("groupNew")} onClick={onCreate}>
          <Plus size={15} aria-hidden />
        </GroupIconButton>
      </div>
      {groups.map((group) => (
        <Button
          key={group.id}
          className="yomni-group-sidebar-item"
          variant="quiet"
          size="small"
          aria-current={group.id === activeId ? "page" : undefined}
          onClick={() => onSelect(group.id)}
        >
          <Users size={15} aria-hidden />
          <span>{group.name}</span>
        </Button>
      ))}
    </section>
  );
}

export interface GroupChatPanelProps {
  group: GroupChat | null;
  members: readonly GroupMember[];
  selection?: ModelSelection | undefined;
  onCreate(input: GroupConfigure): Promise<void>;
  onUpdate(input: GroupConfigure): Promise<void>;
  onDelete(): Promise<void>;
  onSend(input: Omit<GroupSend, "id" | "selection">): Promise<void>;
  onRespond(input: Omit<GroupInteractionInput, "id">): Promise<void>;
  onStop(): Promise<void>;
  onRetry(messageId: string): Promise<void>;
  onBack(): void;
  onOpenWorkspace?: (() => void) | undefined;
}

export function GroupChatPanel(props: GroupChatPanelProps) {
  return <GroupChatView key={props.group?.id ?? "new"} {...props} />;
}

const messageStatus = {
  failed: "groupFailed",
  interrupted: "groupInterrupted",
  cancelled: "groupCancelled",
} as const;

function GroupChatView({
  group,
  members,
  selection,
  onCreate,
  onUpdate,
  onDelete,
  onSend,
  onRespond,
  onStop,
  onRetry,
  onBack,
  onOpenWorkspace,
}: GroupChatPanelProps) {
  const { t } = useTranslation("assistants");
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const liveStatus = useRef<HTMLDivElement>(null);
  const composerDock = useRef<HTMLElement>(null);
  const retryOrigin = useRef<HTMLButtonElement>(null);
  const retryStatusFocused = useRef(false);
  const [restoreRetry, setRestoreRetry] = useState<HTMLButtonElement | null>(
    null,
  );
  const stickToEnd = useRef(true);
  const active = group?.active;

  useLayoutEffect(() => {
    if (scroll.current && stickToEnd.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [
    group?.messages.length,
    active?.member.id,
    active?.content,
    active?.interactions.length,
  ]);

  useLayoutEffect(() => {
    if (active?.retrying && retryOrigin.current && liveStatus.current) {
      const focused = document.activeElement;
      const origin = retryOrigin.current;
      retryOrigin.current = null;
      if (focused === origin || focused === document.body)
        liveStatus.current.focus({ preventScroll: true });
    }
    if (
      !active &&
      !busy &&
      (retryStatusFocused.current ||
        (retryOrigin.current && !retryOrigin.current.isConnected))
    ) {
      retryStatusFocused.current = false;
      retryOrigin.current = null;
      if (document.activeElement === document.body)
        composerDock.current
          ?.querySelector("textarea")
          ?.focus({ preventScroll: true });
    }
    if (!busy && restoreRetry) {
      if (restoreRetry.isConnected && document.activeElement === document.body)
        restoreRetry.focus({ preventScroll: true });
      setRestoreRetry(null);
    }
  }, [
    active?.retrying,
    Boolean(active),
    busy,
    restoreRetry,
    group?.messages.length,
  ]);

  async function perform(action: () => Promise<void>, errorMessage: string) {
    if (operation.current) return false;
    operation.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      return true;
    } catch {
      setError(errorMessage);
      return false;
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  function send(input: Omit<GroupSend, "id" | "selection">) {
    return perform(async () => {
      stickToEnd.current = true;
      await onSend(input);
    }, t("groupSendFailed"));
  }

  async function retry(messageId: string, origin: HTMLButtonElement) {
    retryOrigin.current = origin;
    const started = await perform(async () => {
      stickToEnd.current = true;
      await onRetry(messageId);
    }, t("groupRetryFailed"));
    if (!started) {
      retryOrigin.current = null;
      setRestoreRetry(origin);
    }
  }

  const status = active?.unavailable
    ? t("groupConnectionLost")
    : active?.interactions.length
      ? t("groupWaiting")
      : t(active?.retrying ? "groupRetrying" : "groupWorking");

  return (
    <section
      className="yomni-group-panel"
      aria-label={group?.name ?? t("groupNew")}
    >
      <header className="yomni-group-header">
        <GroupIconButton label={t("groupBack")} onClick={onBack}>
          <ArrowLeft size={16} aria-hidden />
        </GroupIconButton>
        <h1>{group?.name ?? t("groupNew")}</h1>
        {group && (
          <div className="yomni-group-header-actions">
            {onOpenWorkspace && (
              <GroupIconButton
                label={t("groupWorkspace")}
                onClick={onOpenWorkspace}
              >
                <FolderOpen size={16} aria-hidden />
              </GroupIconButton>
            )}
            <GroupIconButton
              label={t("groupEdit")}
              disabled={busy || Boolean(active)}
              onClick={() => setEditing(true)}
            >
              <Pencil size={15} aria-hidden />
            </GroupIconButton>
            <GroupIconButton
              label={t("groupDelete")}
              disabled={busy || Boolean(active)}
              onClick={() => {
                setError("");
                setDeleting(true);
              }}
            >
              <Trash2 size={15} aria-hidden />
            </GroupIconButton>
          </div>
        )}
      </header>
      {!group ? (
        <div className="yomni-group-create">
          <GroupEditor
            members={members}
            saveLabel={t("groupCreate")}
            onCancel={onBack}
            onSave={onCreate}
          />
        </div>
      ) : (
        <>
          <ul className="yomni-group-roster" aria-label={t("groupMembers")}>
            {group.members.map((member) => (
              <li key={member.id}>
                <AssistantAvatar
                  identity={member.id}
                  avatar={member.avatar}
                  size={18}
                />
                <span>{member.name}</span>
              </li>
            ))}
          </ul>
          <div
            ref={scroll}
            className="yomni-group-scroll"
            onScroll={(event) => {
              const element = event.currentTarget;
              stickToEnd.current =
                element.scrollHeight -
                  element.scrollTop -
                  element.clientHeight <
                64;
            }}
          >
            <div className="yomni-group-history">
              {group.messages.map((message) => (
                <GroupMessageView
                  key={message.id}
                  message={message}
                  busy={busy || Boolean(active)}
                  onRetry={retry}
                />
              ))}
              {active && (
                <GroupEntry
                  member={active.member}
                  handoffFrom={active.handoffFrom}
                >
                  <div
                    ref={liveStatus}
                    role="status"
                    tabIndex={-1}
                    className="yomni-group-work-status"
                    onFocus={() => {
                      retryStatusFocused.current = Boolean(active.retrying);
                    }}
                    onBlur={(event) => {
                      if (event.relatedTarget)
                        retryStatusFocused.current = false;
                    }}
                  >
                    {!active.unavailable && !active.interactions.length && (
                      <LoaderCircle
                        size={14}
                        className="yomni-spin"
                        aria-hidden
                      />
                    )}
                    {status}
                  </div>
                  {active.content && (
                    <div className="markdown">
                      <MarkdownView>{active.content}</MarkdownView>
                    </div>
                  )}
                  {active.interactions.map((interaction) => (
                    <GroupRequest
                      key={interaction.id}
                      interaction={interaction}
                      busy={busy}
                      onRespond={(value) =>
                        perform(
                          () =>
                            onRespond({ interactionId: interaction.id, value }),
                          t("groupRespondFailed"),
                        )
                      }
                    />
                  ))}
                </GroupEntry>
              )}
            </div>
          </div>
          <footer className="yomni-group-footer" ref={composerDock}>
            {error && !deleting && (
              <p className="yomni-group-error" role="alert">
                {error}
              </p>
            )}
            {active ? (
              <div className="yomni-group-running">
                <span>
                  {active.pending.length > 0 &&
                    t("groupPending", {
                      names: active.pending
                        .map((member) => member.name)
                        .join(", "),
                    })}
                </span>
                <Button
                  variant="quiet"
                  size="small"
                  loading={busy}
                  onClick={() => void perform(onStop, t("groupStopFailed"))}
                >
                  <Square size={13} aria-hidden />
                  {t("groupStop")}
                </Button>
              </div>
            ) : !selection ? (
              <p className="yomni-group-work-status" role="status">
                {t("groupNoModel")}
              </p>
            ) : null}
            <GroupChatComposer
              members={group.members}
              disabled={busy || Boolean(active) || !selection}
              onSend={send}
            />
          </footer>
          {editing && (
            <Dialog
              open
              onOpenChange={setEditing}
              title={t("groupEdit")}
              size="form"
            >
              <GroupEditor
                group={group}
                members={members}
                saveLabel={t("save")}
                onCancel={() => setEditing(false)}
                onSave={async (value) => {
                  await onUpdate(value);
                  setEditing(false);
                }}
              />
            </Dialog>
          )}
          <Dialog
            open={deleting}
            onOpenChange={(open) => {
              if (!busy) setDeleting(open);
            }}
            title={t("groupDelete")}
            description={t("groupDeleteConfirm")}
            size="compact"
            footer={
              <>
                <Button
                  variant="quiet"
                  size="small"
                  disabled={busy}
                  onClick={() => setDeleting(false)}
                >
                  {t("cancel")}
                </Button>
                <Button
                  variant="secondary"
                  size="small"
                  loading={busy}
                  onClick={() =>
                    void perform(async () => {
                      await onDelete();
                      setDeleting(false);
                    }, t("groupDeleteFailed"))
                  }
                >
                  {t("groupDelete")}
                </Button>
              </>
            }
          >
            {error && (
              <p className="yomni-group-error" role="alert">
                {error}
              </p>
            )}
          </Dialog>
        </>
      )}
    </section>
  );
}

function GroupEditor({
  group,
  members,
  saveLabel,
  onCancel,
  onSave,
}: {
  group?: GroupSummary;
  members: readonly GroupMember[];
  saveLabel: string;
  onCancel(): void;
  onSave(input: GroupConfigure): Promise<void>;
}) {
  const { t } = useTranslation("assistants");
  const [name, setName] = useState(group?.name ?? "");
  const [selected, setSelected] = useState(
    group?.members.map((member) => member.id) ?? [],
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const memberIds = selected.filter((id) =>
    members.some((member) => member.id === id),
  );
  const canSave =
    name.trim() &&
    memberIds.length >= GROUP_MIN_MEMBERS &&
    memberIds.length <= GROUP_MAX_MEMBERS;

  async function submit() {
    if (lock.current || !canSave) return;
    lock.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await onSave({ name: name.trim(), memberIds });
    } catch {
      setFailed(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="yomni-group-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Input
        label={t("groupName")}
        value={name}
        onChange={setName}
        disabled={busy}
        required
        maxLength={100}
        autoFocus
      />
      <fieldset className="yomni-group-editor-roster">
        <legend>{t("groupMembers")}</legend>
        {members.map((member) => {
          const checked = memberIds.includes(member.id);
          return (
            <Button
              key={member.id}
              className="yomni-group-member-choice"
              variant="quiet"
              size="small"
              aria-pressed={checked}
              disabled={
                busy || (!checked && memberIds.length >= GROUP_MAX_MEMBERS)
              }
              onClick={() =>
                setSelected((current) =>
                  checked
                    ? current.filter((id) => id !== member.id)
                    : [...current, member.id],
                )
              }
            >
              <AssistantAvatar
                identity={member.id}
                avatar={member.avatar}
                size={20}
              />
              <span>{member.name}</span>
              {checked && <Check size={14} aria-hidden />}
            </Button>
          );
        })}
      </fieldset>
      {failed ? (
        <p className="yomni-group-error" role="alert">
          {t("groupSaveFailed")}
        </p>
      ) : (
        memberIds.length < GROUP_MIN_MEMBERS && (
          <p className="yomni-group-work-status">
            {t(
              members.length < GROUP_MIN_MEMBERS
                ? "groupNeedsCompanions"
                : "groupSelectMembers",
            )}
          </p>
        )
      )}
      <div className="yomni-group-editor-actions">
        <Button variant="quiet" size="small" disabled={busy} onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="small"
          disabled={!canSave}
          loading={busy}
        >
          {saveLabel}
        </Button>
      </div>
    </form>
  );
}

function GroupEntry({
  member,
  handoffFrom,
  recorded,
  children,
}: {
  member?: GroupMember | undefined;
  handoffFrom?: GroupMember | undefined;
  recorded?: boolean | undefined;
  children: ReactNode;
}) {
  const { t } = useTranslation("assistants");
  return (
    <article
      className="yomni-group-entry"
      data-author={member ? "companion" : "user"}
    >
      <header>
        <span className="yomni-group-entry-identity">
          {member && (
            <AssistantAvatar
              identity={member.id}
              avatar={member.avatar}
              size={22}
            />
          )}
          <strong>{member?.name ?? t("groupYou")}</strong>
        </span>
        {handoffFrom && (
          <span
            className="yomni-group-handoff"
            data-handoff={recorded ? "" : undefined}
          >
            {t("groupHandoffFrom", { name: handoffFrom.name })}
          </span>
        )}
      </header>
      <div className="yomni-group-entry-content">{children}</div>
    </article>
  );
}

function GroupMessageView({
  message,
  busy,
  onRetry,
}: {
  message: GroupMessage;
  busy: boolean;
  onRetry(messageId: string, origin: HTMLButtonElement): Promise<void>;
}) {
  const { t } = useTranslation("assistants");
  return (
    <GroupEntry
      member={message.member}
      handoffFrom={message.handoffFrom}
      recorded
    >
      {message.content &&
        (message.member ? (
          <div className="markdown">
            <MarkdownView>{message.content}</MarkdownView>
          </div>
        ) : (
          <p className="yomni-group-user-message">{message.content}</p>
        ))}
      {message.status && (
        <div className="yomni-group-failure">
          <p className="yomni-group-work-status" data-status={message.status}>
            {t(messageStatus[message.status])}
          </p>
          {message.retryable && message.member && (
            <Button
              variant="quiet"
              size="small"
              disabled={busy}
              aria-label={t("groupRetryMember", { name: message.member.name })}
              onClick={(event) => void onRetry(message.id, event.currentTarget)}
            >
              {t("retry")}
            </Button>
          )}
        </div>
      )}
    </GroupEntry>
  );
}

function GroupRequest({
  interaction,
  busy,
  onRespond,
}: {
  interaction: GroupInteraction;
  busy: boolean;
  onRespond(value: boolean | string | null): Promise<boolean>;
}) {
  const { t, i18n } = useTranslation("assistants");
  if (interaction.kind === "question" && interaction.questions?.length) {
    return (
      <QuestionInteraction
        questions={interaction.questions.map((question) => ({
          ...question,
          options: [...question.options],
        }))}
        status="waiting"
        locale={i18n.language.startsWith("zh") ? "zh" : "en"}
        busy={busy}
        draftAnswer={client.groups.questionDraft}
        pickAttachments={client.groups.pickQuestionFiles}
        onComplete={(answers) => onRespond(JSON.stringify({ answers }))}
      />
    );
  }
  if (interaction.kind !== "approval") return null;
  const { requestDetails } = interaction;
  const language = i18n.language.startsWith("zh") ? "zh" : "en";
  const title = requestDetails?.titles?.[language] ?? interaction.title;
  return (
    <section className="yomni-group-approval" aria-label={title}>
      <header>
        <ShieldAlert size={16} aria-hidden />
        <strong>{title}</strong>
      </header>
      {interaction.description &&
        interaction.description !== interaction.title &&
        interaction.description !== requestDetails?.toolName && (
          <p>{interaction.description}</p>
        )}
      {requestDetails?.input !== undefined && (
        <pre>{JSON.stringify(requestDetails.input, null, 2)}</pre>
      )}
      {!requestDetails && (
        <p className="yomni-group-work-status">
          {t("groupApprovalUnavailable")}
        </p>
      )}
      <div className="yomni-group-editor-actions">
        <Button
          variant="quiet"
          size="small"
          disabled={busy}
          onClick={() => void onRespond("reject")}
        >
          {t("groupReject")}
        </Button>
        <Button
          variant="primary"
          size="small"
          disabled={busy || !requestDetails}
          onClick={() => void onRespond("approve")}
        >
          {t("groupApprove")}
        </Button>
      </div>
    </section>
  );
}
