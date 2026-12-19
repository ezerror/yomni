import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@yomni/ui";
import { CapsuleButton } from "@yomni/ui/capsule-toolbar";
import "@yomni/ui/capsule-toolbar.css";
import { ChevronDown, ChevronUp, X } from "@yomni/ui/icons";
import type { ChatMessage } from "@yomni/contracts";
import { usePluginUi } from "@yomni/ui-runtime";
import { useConversationTerminalOutput } from "./terminal-find-output";
import {
  conversationFindDocumentPatch,
  conversationFindDocuments,
  type ConversationFindMatch,
} from "./conversation-find-documents";
import FindWorker from "./conversation-find.worker?worker&inline";
import type { ConversationFindResponse } from "./conversation-find.worker";
import type { ConversationFindCommand, ConversationFindSelection } from "./conversation-find-session";

export interface ConversationFindTarget extends ConversationFindMatch {
  matchText: string;
}

export function ConversationFindBar({
  messages,
  running,
  liveMessage,
  liveResults,
  input,
  onMatch,
  onClose,
}: {
  messages: readonly ChatMessage[];
  running: boolean;
  liveMessage: ChatMessage | undefined;
  liveResults: ReadonlyMap<string, ChatMessage>;
  input: RefObject<HTMLInputElement | null>;
  onMatch: (match: ConversationFindTarget | undefined) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("core");
  const { tools } = usePluginUi({ select: "tools" });
  const terminalOutputs = useConversationTerminalOutput();
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [jump, setJump] = useState(0);
  const [selection, setSelection] = useState<ConversationFindSelection & {
    term: string;
    error?: boolean;
  }>();
  const previousSelection = useRef(selection);
  previousSelection.current = selection;
  const term = query.trim();
  const result = selection?.term === term ? selection : undefined;
  const active = result?.match;
  const messageId = active?.messageId;
  const occurrence = active?.occurrence;
  const part = active?.part;
  const toolCallId = active?.toolCallId;
  const fileIndex = active?.fileIndex;
  const diffPage = active?.diffPage;
  const diffCell = active?.diffCell;
  const worker = useRef<Worker | undefined>(undefined);
  const requestId = useRef(0);
  const documents = useMemo(
    () => conversationFindDocuments(messages, running, tools, {
      message: liveMessage,
      results: liveResults,
      terminalOutputs,
    }),
    [messages, running, tools, liveMessage, liveResults, terminalOutputs],
  );
  const latestDocuments = useRef(documents);
  latestDocuments.current = documents;
  const sentDocuments = useRef<typeof documents | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);

  const request = useCallback((term: string, command: ConversationFindCommand) => {
    const id = ++requestId.current;
    const fail = () => setSelection({ term, count: 0, index: 0, error: true });
    try {
      const current = (worker.current ??= new FindWorker());
      current.onmessage = ({ data }: MessageEvent<ConversationFindResponse>) => {
        if (data.id !== id || requestId.current !== id) return;
        if ("error" in data) return fail();
        setSelection({ ...data, term });
        if ("direction" in command) setJump((previous) => previous + 1);
      };
      current.onerror = () => {
        current.terminate();
        if (worker.current === current) {
          worker.current = undefined;
          sentDocuments.current = undefined;
        }
        if (requestId.current === id) fail();
      };
      current.postMessage({ id, ...command });
      return true;
    } catch {
      fail();
      return false;
    }
  }, []);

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
            ...(diffPage !== undefined ? { diffPage } : {}),
            ...(diffCell ? { diffCell } : {}),
          }
        : undefined,
    );
  }, [diffCell, diffPage, fileIndex, jump, messageId, occurrence, onMatch, part, term, toolCallId]);

  useEffect(() => () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    requestId.current++;
  }, [composing, term]);

  useEffect(() => {
    if (!term || composing || timer.current !== undefined) return;
    // Frequent output updates share one timer and deliver its newest snapshot.
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      const documents = latestDocuments.current;
      const previous = sentDocuments.current;
      const patch = previous && previous !== documents
        ? conversationFindDocumentPatch(previous, documents)
        : undefined;
      const sent = request(term, {
        query: term,
        preserve: previousSelection.current?.term === term,
        ...(previous ? (patch ? { patch } : {}) : { documents }),
      });
      // Messages to the same worker are ordered, including requests whose replies we ignore.
      if (sent) sentDocuments.current = documents;
    }, 90);
  }, [composing, documents, request, term]);

  const count = result?.count ?? 0;
  const step = (direction: -1 | 1) => {
    if (count) request(term, { direction });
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
