import type { PluginUiContribution } from "@yomni/plugin-sdk";
import type { ChannelAccount, ChannelSetupResult } from "./types";
import { channelCatalog, definition, normalizeFields } from "./catalog";
import type { ChannelRuntime } from "./runtime";
import { toDataURL } from "qrcode";

export interface ChannelDraft extends ChannelAccount {
  draftId?: string;
}
export function channelsUi(runtime: ChannelRuntime): PluginUiContribution[] {
  const setups = new Map<
    string,
    { result: ChannelSetupResult; qrImage?: string; account: ChannelDraft }
  >();
  const setupGenerations = new Map<string, number>();
  let probe: { id: string; ok: boolean } | undefined;
  return [
    {
      id: "yomni.channels.workbench",
      slot: "yomni.ui.workbench",
      hostRenderer: "channels",
      actionLimits: { maxValueChars: 160000, timeoutMs: 60000 },
      workbench: {
        title: "Channels",
        icon: "network",
        order: -90,
        locales: { "zh-CN": { title: "通道" } },
      },
      requiredPermissions: [
        "yomni.storage.read",
        "yomni.storage.write",
        "yomni.app-conversations.read",
        "yomni.app-conversations.write",
        "yomni.runs.execute",
        "yomni.runs.read",
      ],
      actions: [
        "refresh",
        "save",
        "remove",
        "toggle",
        "reconnect",
        "probe",
        "setup.begin",
        "setup.poll",
        "setup.cancel",
      ],
      async act(action) {
        if (action.id === "refresh") return;
        if (["save", "probe", "setup.begin"].includes(action.id)) {
          const draft = JSON.parse(action.value || "{}") as ChannelDraft;
          await runtime.ports.models(draft.projectId);
          draft.fields = normalizeFields(draft.kind, draft.fields ?? {});
          const previous = (await runtime.store.accounts()).find(
            (account) => account.id === draft.id,
          );
          const account = {
            ...draft,
            fields: { ...previous?.fields, ...draft.fields },
          };
          for (const item of definition(account.kind).fields)
            if (
              item.secret &&
              !draft.fields[item.key] &&
              previous?.fields[item.key]
            )
              account.fields[item.key] = previous.fields[item.key];
          const setup = setups.get(draft.draftId ?? draft.id);
          if (action.id === "setup.begin") {
            account.id = draft.draftId || draft.id;
            const generation = (setupGenerations.get(account.id) ?? 0) + 1;
            setupGenerations.set(account.id, generation);
            const result = await runtime.setup(account, {
              action: "begin",
              fields: account.fields,
            });
            if (setupGenerations.get(account.id) !== generation) return;
            const qrImage = result.qrUrl
              ? await toDataURL(result.qrUrl, { width: 220, margin: 2 })
              : undefined;
            setups.set(account.id, { result, qrImage, account });
            return;
          }
          if (setup?.result.status === "success")
            account.fields = { ...account.fields, ...setup.result.fields };
          if (action.id === "probe") {
            try {
              await runtime.probe(account);
              probe = { id: draft.draftId || draft.id, ok: true };
            } catch (error) {
              probe = { id: draft.draftId || draft.id, ok: false };
              console.warn(
                "Channel credential probe failed",
                account.kind,
                error,
              );
            }
            return;
          }
          const saved = await runtime.store.save(account);
          setups.delete(draft.draftId || draft.id);
          await runtime.connect(saved);
          return;
        }
        if (action.id.startsWith("setup.")) {
          const key = action.value || "";
          const setup = setups.get(key);
          if (!setup) throw new Error("Setup expired");
          const generation = setupGenerations.get(key);
          if (action.id === "setup.cancel")
            setupGenerations.set(key, (generation ?? 0) + 1);
          const result = await runtime.setup(setup.account, {
            action: action.id === "setup.cancel" ? "cancel" : "poll",
            token: setup.result.token,
          });
          if (
            action.id !== "setup.cancel" &&
            (setupGenerations.get(key) !== generation ||
              setups.get(key) !== setup)
          )
            return;
          const qrImage = result.qrUrl
            ? await toDataURL(result.qrUrl, { width: 220, margin: 2 })
            : setup.qrImage;
          setups.set(key, { ...setup, result, qrImage });
          if (action.id === "setup.cancel") setups.delete(key);
          return;
        }
        const account = (await runtime.store.accounts()).find(
          (item) => item.id === action.value,
        );
        if (!account) throw new Error("Channel no longer exists");
        if (action.id === "remove") {
          await runtime.disconnect(account.id);
          await runtime.store.remove(account.id);
        }
        if (action.id === "toggle") {
          const saved = await runtime.store.save({
            ...account,
            enabled: !account.enabled,
          });
          await runtime.connect(saved);
        }
        if (action.id === "reconnect") await runtime.connect(account);
      },
      async render(request, context) {
        runtime.setLocale(request.locale);
        const projects = await runtime.ports.projects();
        const selectedProject = projects.some(
          (project) => project.id === context.projectId,
        )
          ? context.projectId!
          : projects[0]?.id;
        const modelResults = await Promise.allSettled(
          projects.map(
            async (project) =>
              [project.id, await runtime.ports.models(project.id)] as const,
          ),
        );
        const modelsByProject = Object.fromEntries(
          modelResults.flatMap((result) =>
            result.status === "fulfilled" ? [result.value] : [],
          ),
        );
        const models = selectedProject
          ? (modelsByProject[selectedProject] ?? [])
          : [];
        const executorResults = await Promise.allSettled(
          projects.map(
            async (project) =>
              [
                project.id,
                (await runtime.ports.executors?.(project.id)) ?? [],
              ] as const,
          ),
        );
        const executorsByProject = Object.fromEntries(
          executorResults.flatMap((result) =>
            result.status === "fulfilled" ? [result.value] : [],
          ),
        );
        // Credential-bearing setup results stay backend-only.
        const setupViews = Object.fromEntries(
          [...setups].map(([key, value]) => [
            key,
            {
              status: value.result.status,
              qrImage: value.qrImage,
              verificationUrl: value.result.verificationUrl,
              userCode: value.result.userCode,
            },
          ]),
        );
        return {
          title: request.locale.startsWith("zh") ? "通道" : "Channels",
          children: [],
          data: {
            accounts: await runtime.store.publicAccounts(),
            routes: (await runtime.store.routes()).map(
              ({
                conversationId: _external,
                threadId: _thread,
                key: _key,
                activeRunId: _run,
                ...route
              }) => route,
            ),
            statuses: runtime.statuses(),
            catalog: channelCatalog,
            projects,
            models,
            modelsByProject,
            executorsByProject,
            currentProjectId: selectedProject,
            setups: setupViews,
            probe,
          },
        };
      },
    },
  ];
}
