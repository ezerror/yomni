import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@yomni/ui";
import { CapsuleButton } from "@yomni/ui/capsule-toolbar";
import "@yomni/ui/capsule-toolbar.css";
import { ChevronDown, ChevronUp, X } from "@yomni/ui/icons";
import type { ChatMessage } from "@yomni/contracts";
import {
  conversationFindDocuments,
  type ConversationFindMatch,
} from "./conversation-find-documents";
import FindWorker from "./conversation-find.worker?worker&inline";
import type { ConversationFindResponse } from "./conversation-find.worker";

export interface ConversationFindTarget extends ConversationFindMatch {
  matchText: string;
}

export function ConversationFindBar({
  messages,
  running,
  input,
  onMatch,
  onClose,
}: {
  messages: readonly ChatMessage[];
  running: boolean;
  input: RefObject<HTMLInputElement | null>;
  onMatch: (match: ConversationFindTarget | undefined) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("core");
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [jump, setJump] = useState(0);
  const [selection, setSelection] = useState<{
    term: string;
    matches: ConversationFindMatch[];
    index: number;
    error?: boolean;
  }>();
  const term = query.trim();
  const result = selection?.term === term ? selection : undefined;
  const active = result?.matches[result.index];
  const messageId = active?.messageId;
  const occurrence = active?.occurrence;
  const part = active?.part;
  const toolCallId = active?.toolCallId;
  const fileIndex = active?.fileIndex;
  const diffCell = active?.diffCell;
  const worker = useRef<Worker | undefined>(undefined);
  const requestId = useRef(0);
  const documents = useMemo(
    () => conversationFindDocuments(messages, running),
    [messages, running],
  );
  const sentDocuments = useRef<typeof documents | undefined>(undefined);

  useEffect(() => {
    input.current?.focus();
    return () => {
      worker.current?.terminate();
      worker.current = undefined;
      sentDocuments.current = undefined;
    };
  }, [input]);

  useEffect(() => {
    onMatch(
      messageId && occurrence !== undefined
        ? {
            messageId,
            occurrence,
            matchText: term,
            ...(part ? { part } : {}),
            ...(toolCallId ? { toolCallId } : {}),
            ...(fileIndex !== undefined ? { fileIndex } : {}),
            ...(diffCell ? { diffCell } : {}),
          }
        : undefined,
    );
  }, [diffCell, fileIndex, jump, messageId, occurrence, onMatch, part, term, toolCallId]);

  useEffect(() => {
    if (!term || composing) return;
    const id = ++requestId.current;
    const fail = () => setSelection({ term, matches: [], index: 0, error: true });
    const start = window.setTimeout(() => {
      try {
        const current = (worker.current ??= new FindWorker());
        current.onmessage = ({ data }: MessageEvent<ConversationFindResponse>) => {
          if (data.id !== id || requestId.current !== id) return;
          if ("error" in data) return fail();
          setSelection((previous) => {
            const old = previous?.term === term ? previous.matches[previous.index] : undefined;
            const index = old
              ? data.matches.findIndex((match) =>
                  match.messageId === old.messageId &&
                  match.occurrence === old.occurrence &&
                  match.part === old.part &&
                  match.toolCallId === old.toolCallId &&
                  match.fileIndex === old.fileIndex &&
                  match.diffCell === old.diffCell,
                )
              : 0;
            return { term, matches: data.matches, index: Math.max(0, index) };
          });
        };
        current.onerror = () => {
          current.terminate();
          if (worker.current === current) {
            worker.current = undefined;
            sentDocuments.current = undefined;
          }
          if (requestId.current === id) fail();
        };
        current.postMessage({
          id,
          query: term,
          ...(sentDocuments.current === documents ? {} : { documents }),
        });
        sentDocuments.current = documents;
      } catch {
        fail();
      }
    }, 90);
    return () => {
      window.clearTimeout(start);
      requestId.current++;
    };
  }, [composing, documents, term]);

  const count = result?.matches.length ?? 0;
  const step = (direction: number) => {
    if (!count) return;
    setJump((previous) => previous + 1);
    setSelection((previous) => {
      if (!previous || previous.term !== term || !previous.matches.length) return previous;
      const size = previous.matches.length;
      return { ...previous, index: (previous.index + direction + size) % size };
    });
  };
  const label = t("conversation.findInChat");

  return (
    <div
      className="conversation-find-bar"
      role="search"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === "Enter" && event.target === input.current) {
          event.preventDefault();
          step(event.shiftKey ? -1 : 1);
        }
      }}
    >
      <Input
        ref={input}
        label={label}
        hideLabel
        type="search"
        placeholder={label}
        value={query}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onChange={(value) => {
          setQuery(value);
          if (value.trim() !== term) setSelection(undefined);
        }}
      />
      <output className="conversation-find-count" aria-live="polite">
        {result?.error
          ? t("conversation.findUnavailable")
          : count
            ? `${result!.index + 1}/${count}`
            : term && result
              ? t("conversation.findNoResults")
              : term
                ? t("conversation.findSearching")
                : ""}
      </output>
      <CapsuleButton title={t("conversation.findPrevious")} disabled={!count} onClick={() => step(-1)}>
        <ChevronUp size={14} />
      </CapsuleButton>
      <CapsuleButton title={t("conversation.findNext")} disabled={!count} onClick={() => step(1)}>
        <ChevronDown size={14} />
      </CapsuleButton>
      <CapsuleButton title={t("conversation.findClose")} onClick={onClose}>
        <X size={14} />
      </CapsuleButton>
    </div>
  );
}
