import type {
  ModelProfile,
  ModelProviderPublication,
  ModelProviderReference,
} from "@yomni/contracts/model-profiles";
import type { ServiceCallContext } from "@yomni/contracts/plugin";
import { isDeepStrictEqual } from "node:util";
import { validateModelHeaders } from "@yomni/model-catalog";
import {
  MODEL_ENDPOINT_CONTRACT,
  type ModelEndpointProviderReference,
} from "@yomni/contracts/model-endpoint";
import type {
  ModelProtocol,
  ModelProviderKey,
} from "@yomni/contracts/model-profiles";

interface Entry {
  readonly reference: ModelProviderReference;
  readonly publication: ModelProviderPublication;
  readonly signal: AbortSignal;
  readonly release: () => void;
}
/** Providers push projections into this owner; it never constructs or calls their runtimes. */
export class ModelProviders {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly changed: () => void) {}

  publish(
    input: ModelProviderPublication,
    context: ServiceCallContext,
    localIds: ReadonlySet<string>,
  ) {
    const signal = context.ownerSignal;
    if (!signal)
      throw new Error("Model providers require a calling plugin activation");
    signal.throwIfAborted();
    if (!input.service.id.startsWith(`${context.caller}.`))
      throw new Error("A model provider must publish its own service");
    if (input.endpoints && !input.endpoints.id.startsWith(`${context.caller}.`))
      throw new Error("A model provider must publish its own endpoint service");
    for (const ref of [input.embeddings, input.workerTransport, input.agentRuntime])
      if (ref && !ref.id.startsWith(`${context.caller}.`))
        throw new Error(
          "A model provider must publish its own transport service",
        );
    if (input.kind === "api" && !input.protocols?.length)
      throw new Error("An API provider must declare supported protocols");
    if (input.agentRuntime && input.kind !== "cli")
      throw new Error("A native agent runtime requires a CLI model provider");
    const key = JSON.stringify([context.caller, input.id]);
    const claimed = new Set(localIds);
    for (const [otherKey, entry] of this.entries)
      if (otherKey !== key && !entry.signal.aborted)
        for (const profile of entry.publication.profiles)
          claimed.add(profile.id);
    for (const profile of input.profiles) {
      validateModelHeaders(profile.headers);
      if (profile.nativeProfileId && !(input.kind === "account" &&
          [...this.entries.values()].some(entry => entry.reference.owner === context.caller &&
            entry.publication.kind === "cli" && entry.publication.profiles.some(native => native.id === profile.nativeProfileId))))
        throw new Error("Paired native connections must belong to the same provider");
      if (claimed.has(profile.id))
        throw new Error("Duplicate model profile owner");
      claimed.add(profile.id);
      const kind = profile.connection?.kind;
      if (
        (input.kind === "cli" && kind !== "agent") ||
        (input.kind === "account" && kind !== "account") ||
        (input.kind === "api" && kind !== undefined && kind !== "api")
      )
        throw new Error("Model profile connection does not match its provider");
    }
    const previous = this.entries.get(key);
    // Equivalent metadata retains its connection only within the same activation.
    if (
      previous?.signal === signal &&
      isDeepStrictEqual(previous.publication, input)
    )
      return previous.reference;
    previous?.release();
    const entry: Entry = {
      reference: {
        owner: context.caller,
        id: input.id,
        kind: input.kind,
        service: input.service,
        ...(input.agentRuntime ? { agentRuntime: input.agentRuntime } : {}),
        ...(input.embeddings ? { embeddings: input.embeddings } : {}),
        ...(input.workerTransport
          ? { workerTransport: input.workerTransport }
          : {}),
        ...(input.workerTransport && input.workerProtocols
          ? { workerProtocols: input.workerProtocols }
          : {}),
      },
      publication: structuredClone(input),
      signal,
      release: () => signal.removeEventListener("abort", revoke),
    };
    const revoke = () => {
      if (this.entries.get(key) !== entry) return;
      entry.release();
      this.entries.delete(key);
      this.changed();
    };
    signal.addEventListener("abort", revoke, { once: true });
    this.entries.set(key, entry);
    this.changed();
    return entry.reference;
  }
  remove(id: string, caller: string): void {
    const key = JSON.stringify([caller, id]);
    const entry = this.entries.get(key);
    if (!entry) throw new Error("Model provider publication not found");
    entry.release();
    this.entries.delete(key);
    this.changed();
  }
  profiles(): readonly ModelProfile[] {
    return [...this.entries.values()]
      .filter((entry) => !entry.signal.aborted)
      .flatMap((entry) => entry.publication.profiles);
  }
  resolve(profile: ModelProfile, local: boolean): ModelProviderReference {
    const entries = [...this.entries.values()].filter(
      (entry) => !entry.signal.aborted,
    );
    const matches = local
      ? entries.filter(
          (entry) =>
            entry.publication.kind === "api" &&
            entry.publication.protocols?.includes(profile.protocol) &&
            (!profile.runtimeProvider ||
              (entry.reference.owner === profile.runtimeProvider.owner &&
                entry.reference.id === profile.runtimeProvider.id)),
        )
      : entries.filter((entry) =>
          entry.publication.profiles.some((item) => item.id === profile.id),
        );
    if (!matches.length) throw new Error("Model provider unavailable");
    if (matches.length !== 1)
      throw new Error("Model provider binding is ambiguous");
    return matches[0]!.reference;
  }
  close(): void {
    for (const entry of this.entries.values()) entry.release();
    this.entries.clear();
  }
  endpoint(
    protocol: ModelProtocol,
    binding?: ModelProviderKey,
  ): ModelEndpointProviderReference {
    const matches = [...this.entries.values()].filter(
      (entry) =>
        !entry.signal.aborted &&
        entry.publication.kind === "api" &&
        entry.publication.protocols?.includes(protocol) &&
        entry.publication.endpoints?.contract ===
          MODEL_ENDPOINT_CONTRACT.contract &&
        entry.publication.endpoints.apiVersion ===
          MODEL_ENDPOINT_CONTRACT.apiVersion &&
        (entry.publication.endpoints.transport ?? "clone") === "clone" &&
        (!binding ||
          (entry.reference.owner === binding.owner &&
            entry.reference.id === binding.id)),
    );
    if (!matches.length) throw new Error("Model endpoint provider unavailable");
    if (matches.length !== 1)
      throw new Error("Model endpoint provider binding is ambiguous");
    const entry = matches[0]!;
    return {
      ...entry.reference,
      kind: "api",
      service: entry.publication.endpoints!,
    };
  }
}
