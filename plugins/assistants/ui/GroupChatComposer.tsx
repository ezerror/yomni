import { AtSign, ArrowUp } from "@yomni/ui/icons";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  AssistantAvatar,
  Button,
  IconButton,
  Textarea,
  Tooltip,
} from "@yomni/ui";
import type { GroupMember, GroupSend } from "../shared/group-chat";
import {
  GroupMentionError,
  groupMentionRecipients,
  type PickedGroupMention,
} from "../shared/group-mentions";

type MentionQuery = { start: number; end: number; value: string };
type MentionOption = { name: string; member?: GroupMember };

/** Shift the saved references with edits; typing inside a mention invalidates its ID. */
function updatePickedMentions(
  previous: string,
  next: string,
  mentions: readonly PickedGroupMention[],
): PickedGroupMention[] {
  let prefix = 0;
  while (prefix < previous.length && previous[prefix] === next[prefix])
    prefix++;
  let oldEnd = previous.length;
  let newEnd = next.length;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    previous[oldEnd - 1] === next[newEnd - 1]
  ) {
    oldEnd--;
    newEnd--;
  }
  const delta = newEnd - oldEnd;
  return mentions.flatMap((mention) => {
    if (mention.end <= prefix) return [mention];
    if (mention.start >= oldEnd)
      return [
        { ...mention, start: mention.start + delta, end: mention.end + delta },
      ];
    return [];
  });
}

function mentionAt(text: string, caret: number): MentionQuery | null {
  const match = text.slice(0, caret).match(/(?:^|[\s([{])@([^@\r\n]*)$/u);
  if (!match) return null;
  const value = match[1] ?? "";
  return { start: caret - value.length - 1, end: caret, value };
}

export function GroupChatComposer({
  members,
  disabled,
  onSend,
}: {
  members: readonly GroupMember[];
  disabled: boolean;
  onSend(input: Omit<GroupSend, "id" | "selection">): Promise<boolean>;
}) {
  const { t } = useTranslation("assistants");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState<PickedGroupMention[]>([]);
  const [mention, setMention] = useState<MentionQuery | null>(null);
  const [index, setIndex] = useState(0);
  const [mentionIssue, setMentionIssue] = useState<
    GroupMentionError["issue"] | null
  >(null);
  const sending = useRef(false);
  const dismissed = useRef<{ text: string; caret: number }>(null);
  const options: MentionOption[] = [
    ...members.map((member) => ({ name: member.name, member })),
    { name: t("groupEveryone") },
  ];
  const suggestions =
    mention && !disabled
      ? options.filter(
          (option) =>
            option.name
              .toLocaleLowerCase()
              .startsWith(mention.value.toLocaleLowerCase()) ||
            (!option.member &&
              "everyone".startsWith(mention.value.toLocaleLowerCase())),
        )
      : [];
  const showSuggestions = suggestions.length > 0;
  const selectedIndex = Math.min(index, suggestions.length - 1);

  function query(value: string, caret: number) {
    if (dismissed.current?.text === value && dismissed.current.caret === caret)
      return;
    dismissed.current = null;
    const next = mentionAt(value, caret);
    setMention(next);
    if (next?.start !== mention?.start || next?.value !== mention?.value)
      setIndex(0);
  }

  function edit(value: string, caret: number) {
    setMentionIssue(null);
    setPicked(updatePickedMentions(draft, value, picked));
    setDraft(value);
    query(value, caret);
  }

  function placeCaret(position: number) {
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(position, position);
    });
  }

  function choose(option: MentionOption) {
    if (!mention) return;
    setMentionIssue(null);
    const token = `@${option.member?.name ?? "everyone"}`;
    const start = mention.start;
    const end = start + token.length;
    const next = `${draft.slice(0, start)}${token} ${draft.slice(mention.end)}`;
    setPicked([
      ...updatePickedMentions(draft, next, picked).filter(
        (item) => item.end <= start || item.start > end,
      ),
      { start, end, ...(option.member ? { id: option.member.id } : {}) },
    ]);
    setDraft(next);
    setMention(null);
    placeCaret(end + 1);
  }

  function insertMention() {
    if (!textarea.current) return;
    const { selectionStart, selectionEnd } = textarea.current;
    const prefix = draft.slice(0, selectionStart);
    const extended = prefix && !/\s$/u.test(prefix) ? `${prefix} ` : prefix;
    edit(`${extended}@${draft.slice(selectionEnd)}`, extended.length + 1);
    placeCaret(extended.length + 1);
  }

  async function submit() {
    const content = draft.trim();
    if (!content || disabled || sending.current) return;
    sending.current = true;
    try {
      const selected = groupMentionRecipients(draft, members, picked);
      setMentionIssue(null);
      if (
        !(await onSend({
          content,
          ...(selected.length ? { memberIds: selected } : {}),
        }))
      )
        return;
      setDraft("");
      setPicked([]);
      setMention(null);
    } catch (error) {
      if (!(error instanceof GroupMentionError)) throw error;
      setMentionIssue(error.issue);
    } finally {
      sending.current = false;
    }
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (
      showSuggestions &&
      (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
      event.preventDefault();
      setIndex(
        (selectedIndex +
          suggestions.length +
          (event.key === "ArrowDown" ? 1 : -1)) %
          suggestions.length,
      );
    } else if (showSuggestions && event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      dismissed.current = {
        text: draft,
        caret: event.currentTarget.selectionStart,
      };
      setMention(null);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      const selected = suggestions[selectedIndex];
      if (selected) choose(selected);
      else void submit();
    }
  }

  return (
    <form
      className="yomni-group-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {showSuggestions && (
        <div
          id={listId}
          role="listbox"
          aria-label={t("groupMention")}
          className="yomni-group-mentions"
        >
          {suggestions.map((option, position) => (
            <Button
              id={`${listId}-${position}`}
              key={option.member?.id ?? "everyone"}
              role="option"
              variant="quiet"
              size="small"
              aria-selected={position === selectedIndex}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(option)}
            >
              {option.member ? (
                <AssistantAvatar
                  identity={option.member.id}
                  avatar={option.member.avatar}
                  size={18}
                />
              ) : (
                <AtSign size={15} aria-hidden />
              )}
              <span>{option.name}</span>
            </Button>
          ))}
        </div>
      )}
      <Textarea
        ref={textarea}
        label={t("groupCompose")}
        hideLabel
        placeholder={t("groupCompose")}
        disabled={disabled}
        rows={2}
        value={draft}
        aria-invalid={mentionIssue ? true : undefined}
        aria-describedby={mentionIssue ? `${listId}-issue` : undefined}
        aria-autocomplete="list"
        aria-controls={showSuggestions ? listId : undefined}
        aria-activedescendant={
          showSuggestions ? `${listId}-${selectedIndex}` : undefined
        }
        onChange={(event) =>
          edit(event.currentTarget.value, event.currentTarget.selectionStart)
        }
        onSelect={(event) =>
          query(event.currentTarget.value, event.currentTarget.selectionStart)
        }
        onKeyDown={handleKey}
      />
      <div className="yomni-group-composer-actions">
        <Tooltip content={t("groupMention")}>
          <IconButton
            aria-label={t("groupMention")}
            size="small"
            variant="quiet"
            disabled={disabled}
            onClick={insertMention}
          >
            <AtSign size={15} aria-hidden />
          </IconButton>
        </Tooltip>
        <Tooltip content={t("groupSend")}>
          <IconButton
            aria-label={t("groupSend")}
            size="small"
            variant="primary"
            type="submit"
            disabled={disabled || !draft.trim()}
          >
            <ArrowUp size={16} aria-hidden />
          </IconButton>
        </Tooltip>
      </div>
      {mentionIssue && (
        <p
          id={`${listId}-issue`}
          className="yomni-group-error yomni-group-composer-error"
          role="alert"
        >
          {t(
            mentionIssue === "ambiguous"
              ? "groupAmbiguousMention"
              : "groupUnknownMention",
          )}
        </p>
      )}
    </form>
  );
}
