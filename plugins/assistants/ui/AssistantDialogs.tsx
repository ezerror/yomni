import * as React from "react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type {
  AssistantInput,
  AssistantMemoryRecord,
  AssistantSummary,
} from "../shared/types";
import {
  AssistantMemoryDialog,
  AssistantSettingsDialog,
  type AssistantMemoryInput,
  type AssistantSettingsValue,
} from "./assistant-components";
import type { AssistantsController } from "./useAssistants";
import "./assistant-i18n";
import { resolveAssistantAvatar } from "@yomni/ui";

export type AssistantSettingsExtras = Pick<
  AssistantInput,
  "selection" | "tools" | "childAgents"
>;

export interface AssistantDialogOptions {
  onCreated?: (assistant: AssistantSummary) => void;
  onUpdated?: (assistant: AssistantSummary) => void;
}

/** Keeps transient editors out of the desktop shell's conversation state. */
export function useAssistantDialogs(
  assistants: AssistantsController,
  options: AssistantDialogOptions = {},
) {
  const { t } = useTranslation("assistants");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editingAssistant, setEditingAssistant] =
    useState<AssistantSummary | null>(null);
  const [settingsValue, setSettingsValue] = useState<AssistantSettingsValue>({
    name: "",
    prompt: "",
    memoryEnabled: true,
  });
  const [memoryAssistant, setMemoryAssistant] =
    useState<AssistantSummary | null>(null);
  const [memoryEntries, setMemoryEntries] = useState<
    readonly AssistantMemoryRecord[]
  >([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const memoryVersion = useRef(0);
  const memoryId = useRef<string | null>(null);

  const openCreate = useCallback(() => {
    setEditingAssistant(null);
    setSettingsValue({
      name: t("newName"),
      avatar: resolveAssistantAvatar(crypto.randomUUID()),
      prompt: "",
      memoryEnabled: true,
    });
    setSettingsOpen(true);
  }, [t]);
  const openSettings = useCallback((assistant: AssistantSummary) => {
    setEditingAssistant(assistant);
    setSettingsValue({
      name: assistant.name,
      avatar: resolveAssistantAvatar(assistant.id, assistant.avatar),
      prompt: assistant.prompt,
      memoryEnabled: assistant.memoryEnabled,
    });
    setSettingsOpen(true);
  }, []);
  const saveSettings = async (
    value: AssistantSettingsValue,
    extras?: AssistantSettingsExtras,
  ) => {
    const input = { ...value, ...extras };
    const saved = editingAssistant
      ? await assistants.update({ ...input, id: editingAssistant.id })
      : await assistants.create(input);
    setEditingAssistant(saved);
    setSettingsOpen(false);
    if (editingAssistant) options.onUpdated?.(saved);
    else options.onCreated?.(saved);
  };
  const openMemory = useCallback(
    (assistant: AssistantSummary) => {
      const current = ++memoryVersion.current;
      memoryId.current = assistant.id;
      setMemoryAssistant(assistant);
      setMemoryEntries([]);
      setMemoryLoading(true);
      void assistants
        .loadMemory(assistant.id)
        .then((entries) => {
          if (current === memoryVersion.current) setMemoryEntries(entries);
        })
        .catch(() => {})
        .finally(() => {
          if (current === memoryVersion.current) setMemoryLoading(false);
        });
    },
    [assistants.loadMemory],
  );
  const setMemoryOpen = useCallback((open: boolean) => {
    if (open) return;
    memoryVersion.current++;
    memoryId.current = null;
    setMemoryAssistant(null);
    setMemoryLoading(false);
  }, []);
  const saveMemory = async (input: AssistantMemoryInput) => {
    const id = memoryAssistant?.id;
    if (!id) return;
    const saved = await assistants.saveMemory(id, input);
    if (memoryId.current !== id) return;
    memoryVersion.current++;
    setMemoryEntries((current) =>
      current.some((entry) => entry.id === saved.id)
        ? current.map((entry) => (entry.id === saved.id ? saved : entry))
        : [saved, ...current],
    );
  };
  const removeMemory = async (entryId: string) => {
    const id = memoryAssistant?.id;
    if (!id) return;
    await assistants.removeMemory(id, entryId);
    if (memoryId.current !== id) return;
    memoryVersion.current++;
    setMemoryEntries((current) =>
      current.filter((entry) => entry.id !== entryId),
    );
  };

  return {
    openCreate,
    openSettings,
    openMemory,
    editingAssistant,
    settingsOpen,
    setSettingsOpen,
    settingsValue,
    saveSettings,
    memoryAssistant,
    memoryEntries,
    memoryLoading,
    setMemoryOpen,
    saveMemory,
    removeMemory,
    busy: assistants.busy,
  };
}

export type AssistantDialogsController = ReturnType<typeof useAssistantDialogs>;

export interface AssistantDialogsProps {
  controller: AssistantDialogsController;
  settingsExtras?: AssistantSettingsExtras;
  modelControl?: ReactNode;
  toolsControl?: ReactNode;
  childrenControl?: ReactNode;
}

export function AssistantDialogs({
  controller,
  settingsExtras,
  modelControl,
  toolsControl,
  childrenControl,
}: AssistantDialogsProps) {
  const { t } = useTranslation("assistants");
  return (
    <>
      <AssistantSettingsDialog
        open={controller.settingsOpen}
        onOpenChange={controller.setSettingsOpen}
        value={controller.settingsValue}
        onSave={(value) => controller.saveSettings(value, settingsExtras)}
        busy={controller.busy}
        modelControl={modelControl}
        toolsControl={toolsControl}
        childrenControl={childrenControl}
        labels={{
          title: controller.editingAssistant ? t("settings") : t("create"),
          name: t("name"),
          avatar: t("avatar"),
          prompt: t("prompt"),
          memoryEnabled: t("memoryEnabled"),
          cancel: t("cancel"),
          save: t("save"),
          saveFailed: t("settingsSaveFailed"),
        }}
      />
      <AssistantMemoryDialog
        open={Boolean(controller.memoryAssistant)}
        onOpenChange={controller.setMemoryOpen}
        entries={controller.memoryEntries}
        onSave={controller.saveMemory}
        onDelete={controller.removeMemory}
        busy={controller.busy || controller.memoryLoading}
        labels={{
          title: t("memory"),
          add: t("addMemory"),
          edit: t("editMemory"),
          remove: t("removeMemory"),
          text: t("memoryText"),
          kind: t("memoryKind"),
          empty: t("emptyMemory"),
          cancel: t("cancel"),
          save: t("save"),
          close: t("close"),
          saveFailed: t("memorySaveFailed"),
          deleteFailed: t("memoryDeleteFailed"),
          kinds: [
            { value: "fact", label: t("fact") },
            { value: "preference", label: t("preference") },
            { value: "note", label: t("note") },
          ],
        }}
      />
    </>
  );
}
