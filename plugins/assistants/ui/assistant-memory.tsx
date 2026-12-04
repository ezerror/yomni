import * as React from "react";
("use client");
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AssistantMemoryOperation } from "../shared/types";
import { AssistantProfileActions } from "./assistants.js";
import { Button, Input, Textarea, ToggleRow, Select } from "@yomni/ui";
import { Dialog, DialogNotice } from "@yomni/ui";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@yomni/ui";
import { Tooltip } from "@yomni/ui";
import { Plus, RefreshCw, Search } from "@yomni/ui/icons";
import {
  assistantMemoryLabels,
  type AssistantMemoryWorkspaceLabels,
} from "./assistant-memory-labels.js";

import type {
  AssistantMemoryClient,
  AssistantMemoryWorkspaceProps,
  Row,
  Tab,
} from "./assistant-memory-types.js";
export type {
  AssistantMemoryClient,
  AssistantMemoryWorkspaceProps,
} from "./assistant-memory-types.js";
import {
  row,
  items,
  text,
  content,
  localDate,
} from "./assistant-memory-data.js";
import { MemorySettingsEditor } from "./assistant-memory-settings.js";
import {
  MemoryOverview,
  MemoryProfile,
  MemoryTopic,
  MemoryDocument,
} from "./assistant-memory-views.js";
const TABS: Tab[] = [
  "overview",
  "profile",
  "library",
  "strong",
  "userFile",
  "episodes",
  "candidates",
  "journal",
  "conversations",
  "settings",
];
/** A host-neutral, themed workbench over Octop Memory's public data operations. */
export function AssistantMemoryWorkspace({
  api,
  labels,
  enabled = true,
  onEnabledChange,
  models = [],
}: AssistantMemoryWorkspaceProps) {
  const copy = useMemo(
    () => ({ ...assistantMemoryLabels, ...labels }),
    [labels],
  );
  const label = (key: unknown) =>
    copy[
      (
        {
          create: "memoryCreated",
          update: "memoryUpdated",
          deprecate: "memoryForgotten",
          delete: "memoryForgotten",
          promote: "candidateAccepted",
          reject: "candidateIgnored",
          merge: "memoryMerged",
          conflict: "conflictFound",
          page_regen: "pageUpdated",
          page_user_edit: "pageUpdated",
          user_edit: "memoryUpdated",
          page_regen_failed: "pageFailed",
          consolidate: "organized",
          entity_merge: "memoryMerged",
          migration_in: "importedAction",
          extract_run: "extract",
          auto: "automaticSource",
          rule: "automaticSource",
          user_message: "user",
          assistant_message: "assistant",
        } as Record<string, string>
      )[text(key)] as keyof AssistantMemoryWorkspaceLabels
    ] ??
    copy[text(key) as keyof AssistantMemoryWorkspaceLabels] ??
    text(key);
  const [tab, setTab] = useState<Tab>("overview");
  const [view, setView] = useState("tree");
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<unknown>();
  const [counts, setCounts] = useState<Row>({});
  const [status, setStatus] = useState<Row>({});
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [working, setWorking] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [candidateStatus, setCandidateStatus] = useState("");
  const [importance, setImportance] = useState("");
  const [offset, setOffset] = useState(0);
  const [detail, setDetail] = useState<{ value: Row; sources: Row[] }>();
  const [editing, setEditing] = useState<Row>();
  const [assertion, setAssertion] = useState("");
  const [topic, setTopic] = useState("");
  const [editKind, setEditKind] = useState("Fact");
  const [editImportance, setEditImportance] = useState("medium");
  const [confirmation, setConfirmation] = useState<{
    message: string;
    action: () => Promise<unknown>;
  }>();
  const [rejecting, setRejecting] = useState<Row>();
  const [reason, setReason] = useState("");
  const [deletingChat, setDeletingChat] = useState<Row>();
  const [forgetDerived, setForgetDerived] = useState(false);
  const requestVersion = useRef(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => api.subscribe?.(refresh), [api, refresh]);
  useEffect(() => {
    setOffset(0);
    setNotice("");
    setActionFailed(false);
  }, [tab, view, query, kind, candidateStatus, importance]);
  useEffect(() => {
    if (working) return;
    const current = ++requestVersion.current;
    setLoading(true);
    setFailed(false);
    const load = async () => {
      const params = {
        query,
        candidate_type: kind || undefined,
        importance_min: importance || undefined,
        status: candidateStatus || undefined,
        offset,
        limit: 30,
      };
      const operation: AssistantMemoryOperation =
        tab === "library"
          ? view === "tree"
            ? "tree"
            : view === "raw"
              ? "list_raw_events"
              : "list_atoms"
          : tab === "episodes"
            ? "list_episodes"
            : tab === "candidates"
              ? "list_candidates"
              : tab === "journal"
                ? "list_journal"
                : tab === "conversations"
                  ? "conversation_records"
                  : "stats_counts";
      const [result, summary, state] = await Promise.all([
        api.request(operation, params),
        api.request<Row>("stats_counts"),
        api.request<Row>("status"),
      ]);
      if (current === requestVersion.current) {
        setData(result);
        setCounts(summary);
        setStatus(state);
      }
    };
    void load()
      .catch(() => {
        if (current === requestVersion.current) setFailed(true);
      })
      .finally(() => {
        if (current === requestVersion.current) setLoading(false);
      });
    return () => {
      requestVersion.current++;
    };
  }, [
    api,
    tab,
    view,
    revision,
    query,
    kind,
    candidateStatus,
    importance,
    offset,
    working,
  ]);
  useEffect(() => {
    if (!status.extracting && (!status.pending || status.failed)) return;
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [status.extracting, status.pending, status.failed, refresh]);
  const execute = async (action: () => Promise<unknown>, message = "") => {
    if (working) return;
    setWorking(true);
    setActionFailed(false);
    setNotice("");
    try {
      const result = await action();
      setNotice(message);
      refresh();
      return result;
    } catch {
      setActionFailed(true);
      return undefined;
    } finally {
      setWorking(false);
    }
  };
  const mutate = (
    operation: AssistantMemoryOperation,
    params: Row = {},
    message = "",
  ) => execute(() => api.request(operation, params), message);
  const confirm = (message: string, action: () => Promise<unknown>) =>
    setConfirmation({ message, action });
  const openSources = async (value: Row) => {
    setDetail({ value, sources: [] });
    const ids = Array.isArray(value.raw_event_ids)
      ? value.raw_event_ids
      : value.quote_event_id
        ? [value.quote_event_id]
        : [];
    try {
      const sources = await Promise.all(
        ids.map((id) => api.request("get_raw_event", { id })),
      );
      setDetail((current) =>
        current?.value === value
          ? { value, sources: sources.map(row) }
          : current,
      );
    } catch {
      setActionFailed(true);
    }
  };
  const openEditor = (value: Row = {}) => {
    setEditing(value);
    setAssertion(text(value.assertion));
    setTopic(text(value.canonical_name));
    setEditKind(text(value.kind) || "Fact");
    setEditImportance(text(value.importance) || "medium");
  };
  const saveAtom = async () => {
    const result = await mutate(
      editing?.id ? "replace_atom" : "create_atom",
      editing?.id
        ? { id: editing.id, assertion }
        : {
            assertion,
            entity_name: topic || "General",
            kind: editKind,
            importance: editImportance,
          },
    );
    if (result) setEditing(undefined);
  };
  const listRows = items(data);
  const filteredRows =
    tab === "library" && view === "tree" && query
      ? listRows.filter((item) =>
          (
            content(item) +
            " " +
            (Array.isArray(item.atoms)
              ? item.atoms.map((atom) => content(row(atom))).join(" ")
              : "")
          )
            .toLowerCase()
            .includes(query.toLowerCase()),
        )
      : listRows;
  const recordActions = (value: Row) => (
    <div className="yomni-memory-row-actions">
      <Button
        variant="quiet"
        size="small"
        onClick={() => {
          void openSources(value);
        }}
      >
        {copy.sources}
      </Button>
      {tab === "candidates" &&
        ["pending", "needs_review", "conflict"].includes(
          text(value.status),
        ) && (
          <>
            <Button
              variant="quiet"
              size="small"
              disabled={working}
              onClick={() =>
                confirm(copy.acceptConfirm, () =>
                  api.request("promote_candidate", { id: value.id }),
                )
              }
            >
              {copy.accept}
            </Button>
            <Button
              variant="quiet"
              size="small"
              disabled={working}
              onClick={() => {
                setRejecting(value);
                setReason("");
              }}
            >
              {copy.reject}
            </Button>
          </>
        )}
      {tab === "library" && view !== "raw" && !value.deprecated_at && (
        <>
          <Button
            variant="quiet"
            size="small"
            onClick={() => openEditor(value)}
          >
            {copy.edit}
          </Button>
          <Button
            variant="quiet"
            size="small"
            disabled={working}
            onClick={() =>
              confirm(copy.forgetConfirm, () =>
                api.request("deprecate_atom", {
                  id: value.id,
                  reason: "Forgotten by the owner",
                }),
              )
            }
          >
            {copy.forget}
          </Button>
        </>
      )}
    </div>
  );
  return (
    <div className="yomni-memory-workspace">
      <AssistantProfileActions>
        <Tooltip content={copy.refresh}>
          <Button
            variant="quiet"
            size="small"
            aria-label={copy.refresh}
            aria-busy={loading || undefined}
            disabled={loading}
            onClick={refresh}
          >
            <RefreshCw size={14} />
          </Button>
        </Tooltip>
        {["overview", "candidates", "journal"].includes(tab) && (
          <Button
            variant="quiet"
            size="small"
            disabled={!enabled || working || !!status.extracting}
            onClick={() => {
              void mutate("extract");
            }}
          >
            {status.extracting ? copy.extracting : copy.extract}
          </Button>
        )}
        {tab === "library" && view !== "raw" && (
          <Button variant="quiet" size="small" onClick={() => openEditor()}>
            <Plus size={14} />
            {copy.add}
          </Button>
        )}
      </AssistantProfileActions>
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as Tab)}
        variant="underline"
        size="small"
      >
        <TabsList aria-label={copy.library}>
          {TABS.map((value) => (
            <TabsTrigger
              key={value}
              value={value}
              {...(value === "candidates" &&
              Number(counts.candidates_pending) > 0
                ? { count: Number(counts.candidates_pending) }
                : {})}
            >
              {copy[value]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={tab}>
          {(failed || actionFailed) && (
            <DialogNotice tone="error">
              <span>{failed ? copy.failed : copy.actionFailed}</span>
              <Button variant="quiet" size="small" onClick={refresh}>
                {copy.retry}
              </Button>
            </DialogNotice>
          )}
          {notice && <DialogNotice>{notice}</DialogNotice>}
          {status.failed === true && (
            <DialogNotice tone="error">
              <span>
                {
                  copy[
                    (
                      {
                        configuration: "extractionConfiguration",
                        credentials: "extractionCredentials",
                        access: "extractionAccess",
                        not_found: "extractionNotFound",
                        unsupported_parameters: "extractionParameters",
                        output_limit: "extractionOutputLimit",
                        context_limit: "extractionContextLimit",
                        rate_limit: "extractionRateLimit",
                        timeout: "extractionTimeout",
                        connection: "extractionConnection",
                        invalid_response: "extractionResponse",
                        provider: "extractionProvider",
                      } as Record<string, keyof AssistantMemoryWorkspaceLabels>
                    )[text(row(status.failure).reason)] ?? "extractionFailed"
                  ]
                }
              </span>
              <Button
                variant="quiet"
                size="small"
                onClick={() => setTab("settings")}
              >
                {copy.settings}
              </Button>
              <Button
                variant="quiet"
                size="small"
                disabled={!enabled || working || !!status.extracting}
                onClick={() => {
                  void mutate("extract");
                }}
              >
                {copy.retry}
              </Button>
            </DialogNotice>
          )}
          {tab === "overview" ? (
            <MemoryOverview
              api={api}
              counts={counts}
              revision={revision}
              copy={copy}
              onTab={setTab}
              label={label}
            />
          ) : tab === "profile" ? (
            <MemoryProfile api={api} copy={copy} revision={revision} />
          ) : tab === "strong" || tab === "userFile" ? (
            <MemoryDocument
              key={tab}
              api={api}
              name={tab === "strong" ? "MEMORY.md" : "USER.md"}
              copy={copy}
            />
          ) : tab === "settings" ? (
            <MemorySettingsEditor
              key={tab}
              api={api}
              copy={copy}
              models={models}
              enabled={enabled}
              onEnabledChange={onEnabledChange}
            />
          ) : (
            <>
              <div className="yomni-memory-toolbar">
                {tab === "library" && (
                  <Tabs
                    value={view}
                    onValueChange={setView}
                    variant="segment"
                    size="small"
                    tone="neutral"
                  >
                    <TabsList aria-label={copy.library}>
                      {["tree", "atoms", "raw"].map((value) => (
                        <TabsTrigger key={value} value={value}>
                          {copy[value as "tree" | "atoms" | "raw"]}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                )}
                <Input
                  label={copy.search}
                  placeholder={copy.search}
                  hideLabel
                  value={query}
                  onChange={setQuery}
                  leftIcon={<Search size={14} />}
                />
                {((tab === "library" && view === "atoms") ||
                  tab === "candidates") && (
                  <Select
                    label={copy.kind}
                    value={kind || "__all__"}
                    onValueChange={(value) =>
                      setKind(value === "__all__" ? "" : value)
                    }
                    options={[
                      { value: "__all__", label: copy.all },
                      ...[
                        "Fact",
                        "Decision",
                        "Task",
                        "Preference",
                        "ConflictCandidate",
                      ].map((value) => ({ value, label: label(value) })),
                    ]}
                  />
                )}
                {tab === "candidates" && (
                  <Select
                    label={copy.status}
                    value={candidateStatus || "__all__"}
                    onValueChange={(value) =>
                      setCandidateStatus(value === "__all__" ? "" : value)
                    }
                    options={[
                      { value: "__all__", label: copy.all },
                      ...[
                        "pending",
                        "needs_review",
                        "conflict",
                        "promoted",
                        "rejected",
                      ].map((value) => ({ value, label: label(value) })),
                    ]}
                  />
                )}
                {tab === "library" && view === "atoms" && (
                  <Select
                    label={copy.importance}
                    value={importance || "__all__"}
                    onValueChange={(value) =>
                      setImportance(value === "__all__" ? "" : value)
                    }
                    options={[
                      { value: "__all__", label: copy.all },
                      ...["low", "medium", "high"].map((value) => ({
                        value,
                        label: label(value),
                      })),
                    ]}
                  />
                )}
              </div>
              {loading && !data ? (
                <p className="yomni-memory-empty">{copy.loading}</p>
              ) : !filteredRows.length ? (
                <p className="yomni-memory-empty">
                  {query ? copy.noResults : copy.empty}
                </p>
              ) : (
                <div className="yomni-memory-records">
                  {filteredRows.map((value, index) =>
                    tab === "library" && view === "tree" ? (
                      <MemoryTopic
                        key={text(value.id) || index}
                        value={value}
                        api={api}
                        copy={copy}
                        onSources={openSources}
                        onEdit={openEditor}
                        onForget={(atom) =>
                          confirm(copy.forgetConfirm, () =>
                            api.request("deprecate_atom", { id: atom.id }),
                          )
                        }
                      />
                    ) : tab === "conversations" ? (
                      <details
                        className="yomni-memory-topic"
                        key={text(value.session_id) || index}
                      >
                        <summary>
                          {text(value.title) || localDate(value.timestamp)}
                          <span>
                            {Array.isArray(value.messages)
                              ? value.messages.length
                              : 0}
                          </span>
                        </summary>
                        <div>
                          <div className="yomni-memory-row-actions">
                            {api.openConversation && (
                              <Button
                                variant="quiet"
                                size="small"
                                onClick={() => {
                                  void execute(() =>
                                    api.openConversation!(
                                      text(value.session_id),
                                    ),
                                  );
                                }}
                              >
                                {copy.openChat}
                              </Button>
                            )}
                            {api.deleteConversation && (
                              <Button
                                variant="quiet"
                                size="small"
                                onClick={() => {
                                  setDeletingChat(value);
                                  setForgetDerived(false);
                                }}
                              >
                                {copy.deleteChat}
                              </Button>
                            )}
                          </div>
                          {(Array.isArray(value.messages)
                            ? value.messages
                            : []
                          ).map((message, n) => {
                            const entry = row(message);
                            return (
                              <article className="yomni-memory-record" key={n}>
                                <small>
                                  {label(
                                    text(entry.event_type).replace(
                                      "_message",
                                      "",
                                    ),
                                  )}{" "}
                                  · {localDate(entry.timestamp)}
                                </small>
                                <p>{content(entry)}</p>
                              </article>
                            );
                          })}
                        </div>
                      </details>
                    ) : (
                      <article
                        key={text(value.id) || index}
                        className="yomni-memory-record"
                      >
                        <div className="yomni-memory-record-heading">
                          <strong>
                            {tab === "journal"
                              ? label(value.action)
                              : content(value)}
                          </strong>
                          <span>
                            {label(
                              value.status || value.importance || value.emotion,
                            )}
                          </span>
                        </div>
                        <small>
                          {[
                            label(
                              value.kind ||
                                value.candidate_type ||
                                value.event_type ||
                                value.actor,
                            ),
                            localDate(
                              value.occurred_at ||
                                value.created_at ||
                                value.timestamp,
                            ),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                        {tab === "journal" && content(value) && (
                          <p>{content(value)}</p>
                        )}
                        {tab === "episodes" && (
                          <p>{text(value.verbatim_quote)}</p>
                        )}
                        {recordActions(value)}
                      </article>
                    ),
                  )}
                </div>
              )}
              {!(tab === "library" && view === "tree") && (
                <div className="yomni-memory-pagination">
                  <Button
                    variant="quiet"
                    size="small"
                    disabled={offset === 0 || loading}
                    onClick={() => setOffset(Math.max(0, offset - 30))}
                  >
                    {copy.previous}
                  </Button>
                  <span>
                    {copy.page} {Math.floor(offset / 30) + 1}
                  </span>
                  <Button
                    variant="quiet"
                    size="small"
                    disabled={!row(data).has_more || loading}
                    onClick={() => setOffset(offset + 30)}
                  >
                    {copy.next}
                  </Button>
                </div>
              )}
            </>
          )}
        </TabsContent>
      </Tabs>
      <Dialog
        open={!!deletingChat}
        onOpenChange={(open) => {
          if (!open && !working) setDeletingChat(undefined);
        }}
        title={copy.deleteChatConfirm}
        size="form"
        footer={
          <>
            <Button
              variant="quiet"
              size="small"
              disabled={working}
              onClick={() => setDeletingChat(undefined)}
            >
              {copy.cancel}
            </Button>
            <Button
              size="small"
              loading={working}
              onClick={() => {
                if (deletingChat && api.deleteConversation)
                  void execute(() =>
                    api.deleteConversation!(
                      text(deletingChat.session_id),
                      forgetDerived,
                    ),
                  ).then(() => setDeletingChat(undefined));
              }}
            >
              {copy.confirm}
            </Button>
          </>
        }
      >
        <ToggleRow
          label={copy.forgetDerived}
          checked={forgetDerived}
          onCheckedChange={setForgetDerived}
        />
      </Dialog>
      <Dialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open && !working) setEditing(undefined);
        }}
        title={editing?.id ? copy.edit : copy.add}
        size="form"
        footer={
          <>
            <Button
              variant="quiet"
              size="small"
              onClick={() => setEditing(undefined)}
              disabled={working}
            >
              {copy.cancel}
            </Button>
            <Button
              size="small"
              loading={working}
              disabled={working || !assertion.trim()}
              onClick={() => {
                void saveAtom();
              }}
            >
              {copy.save}
            </Button>
          </>
        }
      >
        <div className="yomni-memory-form">
          <Textarea
            label={copy.assertion}
            value={assertion}
            onChange={(event) => setAssertion(event.currentTarget.value)}
            rows={5}
          />
          {!editing?.id && (
            <>
              <Input label={copy.topic} value={topic} onChange={setTopic} />
              <Select
                label={copy.kind}
                value={editKind}
                onValueChange={setEditKind}
                options={["Fact", "Decision", "Task", "Preference"].map(
                  (value) => ({ value, label: label(value) }),
                )}
              />
              <Select
                label={copy.importance}
                value={editImportance}
                onValueChange={setEditImportance}
                options={["low", "medium", "high"].map((value) => ({
                  value,
                  label: label(value),
                }))}
              />
            </>
          )}
          {actionFailed && (
            <DialogNotice tone="error">{copy.actionFailed}</DialogNotice>
          )}
        </div>
      </Dialog>
      <Dialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open && !working) setConfirmation(undefined);
        }}
        title={confirmation?.message ?? ""}
        size="form"
        footer={
          <>
            <Button
              variant="quiet"
              size="small"
              disabled={working}
              onClick={() => setConfirmation(undefined)}
            >
              {copy.cancel}
            </Button>
            <Button
              size="small"
              loading={working}
              onClick={() => {
                const selected = confirmation;
                if (selected)
                  void execute(selected.action).then(() =>
                    setConfirmation(undefined),
                  );
              }}
            >
              {copy.confirm}
            </Button>
          </>
        }
      >
        <span />
      </Dialog>
      <Dialog
        open={!!rejecting}
        onOpenChange={(open) => {
          if (!open) setRejecting(undefined);
        }}
        title={copy.rejectConfirm}
        size="form"
        footer={
          <>
            <Button
              variant="quiet"
              size="small"
              onClick={() => setRejecting(undefined)}
            >
              {copy.cancel}
            </Button>
            <Button
              size="small"
              loading={working}
              onClick={() => {
                void mutate("reject_candidate", {
                  id: rejecting?.id,
                  reason,
                }).then(() => setRejecting(undefined));
              }}
            >
              {copy.reject}
            </Button>
          </>
        }
      >
        <Textarea
          label={copy.rejectReason}
          value={reason}
          onChange={(event) => setReason(event.currentTarget.value)}
          rows={3}
        />
      </Dialog>
      <Dialog
        open={!!detail}
        onOpenChange={(open) => {
          if (!open) setDetail(undefined);
        }}
        title={copy.details}
        size="form"
      >
        <div className="yomni-memory-detail">
          <p>{detail ? content(detail.value) : ""}</p>
          {detail?.value.promotion_reason ? (
            <p>{text(detail.value.promotion_reason)}</p>
          ) : null}
          <dl>
            {[
              "kind",
              "confidence",
              "importance",
              "status",
              "emotion",
              "intensity",
            ]
              .filter((key) => detail?.value[key] != null)
              .map((key) => (
                <div key={key}>
                  <dt>{label(key)}</dt>
                  <dd>{label(detail?.value[key])}</dd>
                </div>
              ))}
          </dl>
          <h3>{copy.quote}</h3>
          {detail?.sources.length ? (
            detail.sources.map((source, index) => (
              <blockquote key={index}>
                <p>{content(source)}</p>
                <small>{localDate(source.timestamp)}</small>
              </blockquote>
            ))
          ) : (
            <blockquote>
              {text(detail?.value.verbatim_quote) || copy.noSources}
            </blockquote>
          )}
        </div>
      </Dialog>
    </div>
  );
}
