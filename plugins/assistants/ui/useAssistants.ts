import { client } from "./client";
import { useCallback, useEffect, useRef, useState } from "react";
import { unwrapHostResult } from "@yomni/contracts";
import {
  type AssistantInput,
  type AssistantMemoryRecord,
  type AssistantsApi,
  type AssistantSummary,
} from "../shared/types";
import { useTranslation } from "react-i18next";
import { reportOperationError } from "./operation-errors";
import "./assistant-i18n";
import type { AssistantErrorAction } from "./assistant-i18n";

export interface UseAssistantsOptions {
  signal?: AbortSignal;
  onError?: (
    action: AssistantErrorAction,
    cause: unknown,
    message: string,
  ) => void;
}

/** Long-lived identities use the same host-result boundary as ordinary conversations. */
export function useAssistants({ onError, signal }: UseAssistantsOptions = {}) {
  const { t } = useTranslation("assistants");
  const [items, setItems] = useState<readonly AssistantSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(0);
  const [errorCause, setErrorCause] = useState<unknown>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const version = useRef(0);
  const alive = useRef(false);
  const errorHandler = useRef(onError);
  const translate = useRef(t);
  errorHandler.current = onError;
  translate.current = t;

  const failed = useCallback((action: AssistantErrorAction, cause: unknown) => {
    if (alive.current) setErrorCause(cause);
    const message = translate.current(`${action}Failed`);
    if (errorHandler.current) errorHandler.current(action, cause, message);
    else reportOperationError(cause);
  }, []);

  const refresh = useCallback(async () => {
    const current = ++version.current;
    if (alive.current) setLoading(true);
    try {
      const value = unwrapHostResult(await client.assistants.list());
      if (alive.current && current === version.current) {
        setItems(value);
        setErrorCause(null);
        setLoadError(null);
      }
      return value;
    } catch (cause) {
      if (alive.current && current === version.current) {
        setLoadError(cause);
        failed("load", cause);
      }
      throw cause;
    } finally {
      if (alive.current && current === version.current) setLoading(false);
    }
  }, [failed]);

  useEffect(() => {
    alive.current = true;
    void refresh().catch(() => {});
    const unsubscribe = client.assistants.onChanged(() => {
      void refresh().catch(() => {});
    });
    return () => {
      alive.current = false;
      version.current++;
      unsubscribe();
    };
  }, [refresh, signal]);

  const perform = useCallback(
    async <T>(
      action: AssistantErrorAction,
      operation: () => Promise<T>,
      reportFailure = true,
    ): Promise<T> => {
      if (alive.current) {
        setPending((current) => current + 1);
        setErrorCause(null);
      }
      try {
        return await operation();
      } catch (cause) {
        if (reportFailure) failed(action, cause);
        throw cause;
      } finally {
        if (alive.current) setPending((current) => Math.max(0, current - 1));
      }
    },
    [failed],
  );

  const remember = useCallback(
    (value: AssistantSummary) => {
      version.current++;
      if (alive.current) {
        setItems((current) =>
          current.some((item) => item.id === value.id)
            ? current.map((item) => (item.id === value.id ? value : item))
            : [...current, value],
        );
        setLoading(false);
        void refresh().catch(() => {});
      }
      return value;
    },
    [refresh],
  );

  const create = useCallback(
    (input: AssistantInput) =>
      perform("create", async () =>
        remember(unwrapHostResult(await client.assistants.create(input))),
      ),
    [perform, remember],
  );
  const update = useCallback(
    (input: Partial<AssistantInput> & { id: string }) =>
      perform("update", async () =>
        remember(unwrapHostResult(await client.assistants.update(input))),
      ),
    [perform, remember],
  );
  const remove = useCallback(
    (id: string) =>
      perform("remove", async () => {
        unwrapHostResult(await client.assistants.remove(id));
        version.current++;
        if (alive.current) {
          setItems((current) => current.filter((item) => item.id !== id));
          setLoading(false);
          void refresh().catch(() => {});
        }
      }),
    [perform, refresh],
  );
  const open = useCallback(
    (id: string, options?: Parameters<AssistantsApi["open"]>[1]) =>
      perform(
        "open",
        async () => unwrapHostResult(await client.assistants.open(id, options)),
        false,
      ),
    [perform],
  );
  const loadMemory = useCallback(
    (id: string) =>
      perform("memoryLoad", async () =>
        unwrapHostResult(await client.assistants.memory.list(id)),
      ),
    [perform],
  );
  const saveMemory = useCallback(
    (
      id: string,
      input: { id?: string; text: string; kind: AssistantMemoryRecord["kind"] },
    ) =>
      perform("memorySave", async () =>
        unwrapHostResult(await client.assistants.memory.save(id, input)),
      ),
    [perform],
  );
  const removeMemory = useCallback(
    (id: string, entryId: string) =>
      perform("memoryDelete", async () => {
        unwrapHostResult(await client.assistants.memory.remove(id, entryId));
      }),
    [perform],
  );
  const clearError = useCallback(() => setErrorCause(null), []);

  return {
    items,
    loading,
    busy: pending > 0,
    errorCause,
    loadError,
    clearError,
    refresh,
    create,
    update,
    remove,
    open,
    loadMemory,
    saveMemory,
    removeMemory,
  };
}

export type AssistantsController = ReturnType<typeof useAssistants>;
