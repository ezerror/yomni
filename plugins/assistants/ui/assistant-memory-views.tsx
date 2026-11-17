import * as React from "react";
("use client");
import type { AssistantMemoryOperation } from "../shared/types";
import { useEffect, useState } from "react";
import { AssistantProfileActions } from "./assistants.js";
import { Button, Textarea } from "@yomni/ui";
import { Dialog, DialogNotice } from "@yomni/ui";
import type {
  AssistantMemoryClient,
  Row,
  Tab,
} from "./assistant-memory-types.js";
import type { AssistantMemoryWorkspaceLabels } from "./assistant-memory-labels.js";
import {
  row,
  items,
  text,
  content,
  localDate,
} from "./assistant-memory-data.js";
export function MemoryOverview({
  api,
  counts,
  revision,
  copy,
  onTab,
  label,
}: {
  api: AssistantMemoryClient;
  counts: Row;
  revision: number;
  copy: AssistantMemoryWorkspaceLabels;
  onTab: (tab: Tab) => void;
  label: (value: unknown) => string;
}) {
  const [growth, setGrowth] = useState<Row[]>([]);
  const [recent, setRecent] = useState<Row[]>([]);
  useEffect(() => {
    let alive = true;
    void Promise.all([
      api.request("stats_growth", { days: 7 }),
      api.request("recent_journal", { limit: 5 }),
    ])
      .then(([series, journal]) => {
        if (alive) {
          setGrowth(
            Array.isArray(row(series).series)
              ? (row(series).series as unknown[]).map(row)
              : [],
          );
          setRecent(items(journal));
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api, revision]);
  const fields: [string, keyof AssistantMemoryWorkspaceLabels, Tab][] = [
    ["atoms", "atomsCount", "library"],
    ["raw_events", "rawCount", "library"],
    ["entities", "entitiesCount", "library"],
    ["episodes", "episodesCount", "episodes"],
    ["candidates_pending", "pendingCount", "candidates"],
  ];
  const maximum = Math.max(
    1,
    ...growth.map((point) => Number(point.atoms) || 0),
  );
  return (
    <div className="yomni-memory-overview">
      <div className="yomni-memory-stats">
        {fields.map(([key, name, tab]) => (
          <Button variant="quiet" key={key} onClick={() => onTab(tab)}>
            <span>{copy[name]}</span>
            <strong>{Number(counts[key]) || 0}</strong>
          </Button>
        ))}
      </div>
      {growth.length > 0 && (
        <section className="yomni-memory-section">
          <h3>{copy.growth}</h3>
          <div className="yomni-memory-growth">
            {growth.map((point, index) => (
              <div key={index}>
                <span
                  className="yomni-memory-growth-bar"
                  style={{
                    height: `${((Number(point.atoms) || 0) / maximum) * 80}px`,
                  }}
                />
                <strong>{Number(point.atoms) || 0}</strong>
                <small>{text(point.date).slice(5)}</small>
              </div>
            ))}
          </div>
        </section>
      )}
      <section className="yomni-memory-section">
        <h3>{copy.recentChanges}</h3>
        {recent.length ? (
          recent.map((entry, index) => (
            <article className="yomni-memory-record" key={index}>
              <strong>{label(entry.action)}</strong>
              <small>{localDate(entry.timestamp)}</small>
            </article>
          ))
        ) : (
          <p className="yomni-memory-empty">{copy.empty}</p>
        )}
      </section>
    </div>
  );
}

export function MemoryProfile({
  api,
  copy,
  revision,
}: {
  api: AssistantMemoryClient;
  copy: AssistantMemoryWorkspaceLabels;
  revision: number;
}) {
  const [groups, setGroups] = useState<Row[][]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void Promise.all(
      [
        "terminal_about_me",
        "terminal_current_focus",
        "terminal_things_you_told_me",
        "terminal_recent_stories",
        "terminal_entities",
      ].map((operation) =>
        api.request(operation as AssistantMemoryOperation, { limit: 8 }),
      ),
    )
      .then((values) => {
        if (alive) {
          setGroups(values.map(items));
          setFailed(false);
        }
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [api, revision]);
  return (
    <div className="yomni-memory-profile-grid">
      {failed && <DialogNotice tone="error">{copy.failed}</DialogNotice>}
      {[
        copy.aboutMe,
        copy.currentFocus,
        copy.toldYou,
        copy.recentStories,
        copy.topics,
      ].map((title, index) => (
        <section className="yomni-memory-section" key={title}>
          <h3>{title}</h3>
          {groups[index]?.length ? (
            groups[index].map((value, n) => (
              <article className="yomni-memory-record" key={n}>
                <p>{content(value)}</p>
              </article>
            ))
          ) : (
            <p className="yomni-memory-empty">{copy.empty}</p>
          )}
        </section>
      ))}
    </div>
  );
}

export function MemoryTopic({
  value,
  api,
  copy,
  onSources,
  onEdit,
  onForget,
}: {
  value: Row;
  api: AssistantMemoryClient;
  copy: AssistantMemoryWorkspaceLabels;
  onSources: (value: Row) => Promise<void>;
  onEdit: (value: Row) => void;
  onForget: (value: Row) => void;
}) {
  const [editingSummary, setEditingSummary] = useState(false);
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const regenerate = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const result = await api.request<Row>("entity_page_regenerate", {
        entity_id: value.id,
      });
      if (result.success === false) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="yomni-memory-topic">
      <summary>
        {text(value.canonical_name)}
        <span>{Number(value.atom_count) || 0}</span>
      </summary>
      <div>
        <div className="yomni-memory-row-actions">
          <Button
            variant="quiet"
            size="small"
            disabled={busy}
            onClick={() => {
              setSummary(text(row(value.page).summary_markdown));
              setEditingSummary(true);
            }}
          >
            {copy.editSummary}
          </Button>
          <Button
            variant="quiet"
            size="small"
            loading={busy}
            onClick={() => {
              void regenerate();
            }}
          >
            {copy.regenerate}
          </Button>
        </div>
        {failed && (
          <DialogNotice tone="error">{copy.actionFailed}</DialogNotice>
        )}
        {text(row(value.page).summary_markdown) && (
          <div className="yomni-memory-topic-summary">
            <p>{text(row(value.page).summary_markdown)}</p>
          </div>
        )}
        {(Array.isArray(value.atoms) ? value.atoms : []).map((entry, index) => {
          const atom = row(entry);
          return (
            <article className="yomni-memory-record" key={text(atom.id) || index}>
              <p>{content(atom)}</p>
              <div className="yomni-memory-row-actions">
                <Button
                  variant="quiet"
                  size="small"
                  onClick={() => {
                    void onSources(atom);
                  }}
                >
                  {copy.sources}
                </Button>
                <Button
                  variant="quiet"
                  size="small"
                  onClick={() => onEdit(atom)}
                >
                  {copy.edit}
                </Button>
                <Button
                  variant="quiet"
                  size="small"
                  onClick={() => onForget(atom)}
                >
                  {copy.forget}
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      <Dialog
        open={editingSummary}
        onOpenChange={(open) => {
          if (!busy) setEditingSummary(open);
        }}
        title={copy.editSummary}
        size="form"
        footer={
          <>
            <Button
              variant="quiet"
              size="small"
              disabled={busy}
              onClick={() => setEditingSummary(false)}
            >
              {copy.cancel}
            </Button>
            <Button
              size="small"
              loading={busy}
              onClick={() => {
                setBusy(true);
                setFailed(false);
                void api
                  .request("entity_page_save", {
                    entity_id: value.id,
                    content: summary,
                  })
                  .then(() => setEditingSummary(false))
                  .catch(() => setFailed(true))
                  .finally(() => setBusy(false));
              }}
            >
              {copy.save}
            </Button>
          </>
        }
      >
        <Textarea
          label={copy.entitySummary}
          value={summary}
          onChange={(event) => setSummary(event.currentTarget.value)}
          rows={12}
        />
        {failed && (
          <DialogNotice tone="error">{copy.actionFailed}</DialogNotice>
        )}
      </Dialog>
    </details>
  );
}

// Documents and settings keep draft ownership while their actions are placed in the page header.
export function MemoryDocument({
  api,
  name,
  copy,
}: {
  api: AssistantMemoryClient;
  name: string;
  copy: AssistantMemoryWorkspaceLabels;
}) {
  const [value, setValue] = useState("");
  const [original, setOriginal] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let alive = true;
    void api
      .request<Row>("documents_get")
      .then((documents) => {
        if (alive) {
          const content = text(row(documents[name]).content);
          setValue(content);
          setOriginal(content);
          setFailed(false);
        }
      })
      .catch(() => {
        if (alive) setFailed(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [api, name]);
  const save = async () => {
    setBusy(true);
    setFailed(false);
    setNotice("");
    try {
      await api.request("document_save", { name, content: value });
      setOriginal(value);
      setNotice(copy.documentSaved);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const reconcile = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const result = await api.request<Row>("reconcile_documents");
      setNotice(
        result.status === "complete"
          ? copy.reviewComplete
          : copy.reviewUnavailable,
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="yomni-memory-document">
      <AssistantProfileActions>
        <Button
          variant="quiet"
          size="small"
          disabled={busy || loading || value !== original}
          onClick={() => {
            void reconcile();
          }}
        >
          {copy.reviewDocuments}
        </Button>
        <Button
          size="small"
          loading={busy}
          disabled={busy || loading || value === original}
          onClick={() => {
            void save();
          }}
        >
          {copy.save}
        </Button>
      </AssistantProfileActions>
      {failed && <DialogNotice tone="error">{copy.actionFailed}</DialogNotice>}
      {notice && <DialogNotice>{notice}</DialogNotice>}
      <Textarea
        label={name}
        value={value}
        disabled={loading || busy}
        onChange={(event) => setValue(event.currentTarget.value)}
        rows={22}
      />
    </div>
  );
}
