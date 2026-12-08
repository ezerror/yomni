import { createHash, randomUUID } from "node:crypto";
import { BrowserWindow } from "electron";
import { z } from "zod";
import { resolveLocale, type ProviderDelegationGrant } from "@yomni/contracts";
import { approvalMessages } from "./provider-approval-messages";
import type {
  ProviderApprovalLease,
  ProviderDelegationRequest,
} from "@yomni/plugin-host";
import type { PublicCapabilityService } from "../../public-capabilities/public-capability-service";
import { readJson, writeJson } from "../../infrastructure/atomic-json";
import { findNativeWindow } from "../../platform/native-window-context";

const storedGrant = z
  .object({
    id: z.string(),
    key: z.string(),
    projectId: z.string(),
    source: z.string(),
    capability: z.string(),
    provider: z.string(),
    version: z.number().int().positive(),
    createdAt: z.string(),
  })
  .strict();
type StoredGrant = z.infer<typeof storedGrant>;

/** Host-owned consent; neither caller identity nor approval decisions come from plugin arguments. */
export class ProviderDelegationService {
  private grants: StoredGrant[] = [];
  private queue = Promise.resolve();
  private readonly leases = new Map<string, Set<AbortController>>();
  constructor(
    private readonly file: string,
    private readonly publicCapabilities: PublicCapabilityService,
    private readonly metadata: (
      owner: string,
      locale: string,
    ) => { label: string; fingerprint: string },
    private readonly changed: () => void,
  ) {}
  async initialize(): Promise<void> {
    const value = z
      .array(storedGrant)
      .safeParse(await readJson<unknown>(this.file, []));
    this.grants = value.success ? value.data : [];
  }
  list(projectId: string): ProviderDelegationGrant[] {
    return this.grants
      .filter((g) => g.projectId === projectId)
      .map(({ key: _key, projectId: _project, ...grant }) => ({ ...grant }));
  }
  private update(operation: () => Promise<void>): Promise<void> {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }
  revoke(id: string, projectId: string): Promise<void> {
    return this.update(async () => {
      const grant = this.grants.find(
        (g) => g.id === id && g.projectId === projectId,
      );
      if (!grant) return;
      // Revoke the running lease before waiting for persistence.
      for (const controller of this.leases.get(grant.key) ?? [])
        controller.abort(new Error("Provider approval revoked"));
      const next = this.grants.filter((g) => g !== grant);
      await writeJson(this.file, next);
      this.grants = next;
      this.changed();
    });
  }
  async approve(
    request: ProviderDelegationRequest,
  ): Promise<ProviderApprovalLease | undefined> {
    const locale = request.request.locale || "en";
    const messages =
      approvalMessages[
        resolveLocale(
          locale,
          Object.keys(approvalMessages),
        ) as keyof typeof approvalMessages
      ];
    const source = this.metadata(request.source, locale);
    const provider = this.metadata(request.provider.owner, locale);
    const providerLabel =
      request.provider.title === provider.label
        ? provider.label
        : `${request.provider.title} · ${provider.label}`;
    const capability = request.capability;
    const translation =
      capability.locales?.[
        resolveLocale(locale, Object.keys(capability.locales ?? {}))
      ];
    const title = translation?.title ?? capability.title;
    const controller = new AbortController();
    const window =
      findNativeWindow() ??
      BrowserWindow.getFocusedWindow() ??
      BrowserWindow.getAllWindows().find((candidate) => candidate.isVisible());
    if (!window) throw new Error("Application window unavailable");
    const signal = AbortSignal.any([
      request.context.signal,
      this.publicCapabilities.accountSignal,
      this.publicCapabilities.windowSignal(window),
      controller.signal,
    ]);
    const makeKey = () =>
      createHash("sha256")
        .update(
          JSON.stringify([
            request.context.projectId ?? "",
            request.source,
            this.metadata(request.source, locale).fingerprint,
            capability,
            request.provider,
            request.command,
            this.metadata(request.provider.owner, locale).fingerprint,
          ]),
        )
        .digest("hex");
    const key = makeKey();
    const active = () =>
      !signal.aborted && request.active() && key === makeKey();
    if (!active()) throw new Error("Provider delegation expired");
    if (request.promptForConsent === false) {
      return { signal, active, release: () => {} };
    }
    let remembered = this.grants.some((g) => g.key === key);
    if (!remembered) {
      const input = request.input as Record<string, unknown>;
      const details = (capability.approval?.fields ?? [])
        .map((field) => {
          let value = input?.[field.key];
          if (
            typeof value !== "string" &&
            typeof value !== "number" &&
            typeof value !== "boolean"
          )
            return "";
          let text = String(value);
          if (field.format === "workspace-path") {
            const normalized = text.replace(/\\/g, "/");
            const root = request.context.workspacePath
              ?.replace(/\\/g, "/")
              .replace(/\/$/, "");
            text =
              root &&
              normalized.toLowerCase().startsWith(root.toLowerCase() + "/")
                ? normalized.slice(root.length + 1)
                : normalized.split("/").at(-1) || normalized;
          }
          return `${translation?.labels?.[field.key] ?? field.label}: ${text.slice(0, 4000)}`;
        })
        .filter(Boolean)
        .join("\n");
      const decision = await this.publicCapabilities.providerApproval(
        window,
        signal,
        {
          title: messages.request(source.label, title),
          description: `${messages.using}: ${providerLabel}`,
          content: `${details}${details ? "\n\n" : ""}${messages.scope}`,
          choices: [
            { id: "deny", title: messages.deny },
            { id: "once", title: messages.once },
            ...(request.context.projectId
              ? [{ id: "always", title: messages.always }]
              : []),
          ],
        },
      );
      if (active() && decision === "deny")
        this.publicCapabilities.providerDenied(window, messages.denied(title));
      if (!active() || (decision !== "once" && decision !== "always"))
        return undefined;
      if (decision === "always") {
        await this.update(async () => {
          if (!active() || this.grants.some((g) => g.key === key)) return;
          const next: StoredGrant[] = [
            ...this.grants,
            {
              id: randomUUID(),
              key,
              projectId: request.context.projectId!,
              source: source.label,
              capability: title,
              provider: providerLabel,
              version: capability.version,
              createdAt: new Date().toISOString(),
            },
          ];
          await writeJson(this.file, next);
          if (!active()) {
            await writeJson(this.file, this.grants);
            return;
          }
          this.grants = next;
          this.changed();
        });
        remembered = this.grants.some((g) => g.key === key);
        if (!remembered) return undefined;
      }
    }
    if (!active()) return undefined;
    const leases = this.leases.get(key) ?? new Set<AbortController>();
    leases.add(controller);
    this.leases.set(key, leases);
    return {
      signal,
      active: () =>
        active() && (!remembered || this.grants.some((g) => g.key === key)),
      release: () => {
        leases.delete(controller);
        if (!leases.size) this.leases.delete(key);
      },
    };
  }
}
