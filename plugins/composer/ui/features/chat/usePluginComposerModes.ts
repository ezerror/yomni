import { ComposerInputs } from "./composer-inputs";
import { domainUiRequest } from "../../app/project-scope";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@yomni/contracts";
import { usePluginUi, useUiSlotDirectory } from "@yomni/ui-runtime";

type ModeChange = { id: string; enabled: boolean };
type ModeBinding = { active: boolean; writing: boolean; generation: number };
type ModeValue = { enabled: boolean; revision: string };
type ModeValues = Record<string, ModeValue>;
const emptyValues: ModeValues = {};

export function usePluginComposerModes() {
  const platform = useApplicationPlatform();
  const { projectId, sessionId, revisions } = usePluginUi({ select: "updates" });
  const { i18n } = useTranslation();
  const inputs = useContext(ComposerInputs);
  const directory = useUiSlotDirectory("yomni.composer.before-input", { active: !inputs });
  const descriptors = inputs?.items ?? directory;
  const binding = useMemo<ModeBinding>(
    () => ({ active: false, writing: false, generation: 0 }),
    [projectId, sessionId, platform],
  );
  useLayoutEffect(() => {
    binding.active = true;
    return () => {
      binding.active = false;
    };
  }, [binding]);

  const [snapshot, setSnapshot] = useState<{
    binding: ModeBinding;
    values: ModeValues;
  }>();
  const [pending, setPending] = useState<ModeBinding>();
  const busy = pending === binding;
  const values = snapshot?.binding === binding ? snapshot.values : emptyValues;
  const modes = descriptors.flatMap((item) =>
    item.composerMode && (sessionId || item.scope === "project")
      ? [
          {
            id: item.id,
            mode: item.composerMode,
            revision: JSON.stringify([
              item.owner,
              revisions[item.owner] ?? 0,
              revisions["*"] ?? 0,
              i18n.language,
            ]),
          },
        ]
      : [],
  );
  const refreshKey = JSON.stringify(
    modes.map(({ id, revision }) => [id, revision]),
  );

  const request = async (
    id: string,
    action?: { id: string; value: string },
  ) => {
    const mounted = action ? undefined : inputs?.reading(id);
    const view = await (mounted ??
      platform.ui.uiRequest(
        domainUiRequest({
          id,
          projectId,
          sessionId,
          locale: i18n.language,
          ...(action ? { action } : {}),
        }),
      ));
    return (view.data as { enabled?: boolean } | undefined)?.enabled === true;
  };
  const update = (updates: ModeValues) => {
    setSnapshot((current) => ({
      binding,
      values: {
        ...(current?.binding === binding ? current.values : {}),
        ...updates,
      },
    }));
  };

  const refresh = useEffectEvent(async () => {
    const generation = ++binding.generation;
    const stale = modes.filter(
      ({ id, revision }) => values[id]?.revision !== revision,
    );
    const reads = await Promise.allSettled(
      stale.map(
        async ({ id, revision }) =>
          [id, { revision, enabled: await request(id) }] as const,
      ),
    );
    if (!binding.active || binding.generation !== generation || binding.writing)
      return;
    const updates = reads.flatMap((read) =>
      read.status === "fulfilled" ? [read.value] : [],
    );
    if (updates.length) update(Object.fromEntries(updates));
  });
  useEffect(() => {
    if (!busy) void refresh();
    return () => {
      binding.generation++;
    };
  }, [binding, busy, refreshKey]);

  async function changeModes(
    changes: readonly ModeChange[],
    onCommit?: () => void,
  ) {
    if (!binding.active || binding.writing) return false;
    const targets = changes.map((change) => {
      const item = modes.find(({ id }) => id === change.id);
      if (!item) throw new Error("Composer mode is unavailable");
      return { ...change, action: item.mode.action, revision: item.revision };
    });
    if (!targets.length) {
      onCommit?.();
      return true;
    }
    binding.writing = true;
    binding.generation++;
    setPending(binding);

    const write = (id: string, action: string, enabled: boolean) =>
      request(id, { id: action, value: JSON.stringify({ enabled }) });
    const attempted: typeof targets = [];
    try {
      try {
        for (const target of targets) {
          attempted.push(target);
          if (
            (await write(target.id, target.action, target.enabled)) !==
            target.enabled
          )
            throw new Error("Composer mode did not change");
        }
      } catch (error) {
        for (const { id, action } of attempted.reverse()) {
          await write(id, action, values[id]?.enabled === true).catch((cause) =>
            console.warn("Could not restore composer mode", cause),
          );
        }
        throw error;
      }
      if (!binding.active) return false;
      // Commit the plugin modes and the built-in mode in the same React update.
      update(
        Object.fromEntries(
          targets.map(({ id, enabled, revision }) => [
            id,
            { enabled, revision },
          ]),
        ),
      );
      onCommit?.();
      return true;
    } finally {
      binding.writing = false;
      if (binding.active)
        setPending((current) => (current === binding ? undefined : current));
    }
  }

  return {
    modes: modes.map(({ id, mode }) => ({
      ...localizeMetadata(mode, i18n.language),
      id,
      enabled: values[id]?.enabled === true,
    })),
    busy,
    changeModes,
  };
}
