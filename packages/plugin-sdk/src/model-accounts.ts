import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type { ModelProfile } from "@yomni/contracts/model-profiles";
import type {
  VendorAccount,
  VendorAccountProvider,
  VendorLoginEvent,
  VendorLoginStatus,
} from "@yomni/contracts/model-accounts";
export * from "@yomni/contracts/model-accounts";

export interface ModelAccountsClientPorts {
  readonly catalog: ServiceHandle;
  readonly operations: ServiceHandle;
  readonly login: ServiceHandle;
}

/** Public account operations never expose tokens or encrypted credential records. */
export class ModelAccountsClient {
  configure(
    accountId: string,
    modelId: string,
    configuration: import("@yomni/contracts").ModelConfiguration,
    budget: import("@yomni/contracts").ModelRuntimeBudget,
  ) {
    return this.ports.operations.call("configure", {
      accountId,
      modelId,
      configuration,
      budget,
    }) as Promise<VendorAccount>;
  }
  constructor(private readonly ports: ModelAccountsClientPorts) {}
  usage(
    accountId: string,
    refresh = false,
    scope?: ServiceCallScope,
  ): Promise<import("@yomni/contracts").ModelAccountStatus> {
    return this.ports.catalog.call(
      "usage",
      { accountId, refresh },
      scope,
    ) as Promise<import("@yomni/contracts").ModelAccountStatus>;
  }
  list(scope?: ServiceCallScope): Promise<readonly VendorAccountProvider[]> {
    return this.ports.catalog.call("list", {}, scope) as Promise<
      readonly VendorAccountProvider[]
    >;
  }
  profiles(scope?: ServiceCallScope): Promise<readonly ModelProfile[]> {
    return this.ports.catalog.call("profiles", {}, scope) as Promise<
      readonly ModelProfile[]
    >;
  }
  start(
    vendorId: string,
    scope?: ServiceCallScope,
  ): Promise<{ readonly loginId: string }> {
    return this.ports.login.call("start", { vendorId }, scope) as Promise<{
      readonly loginId: string;
    }>;
  }
  status(
    loginId: string,
    scope?: ServiceCallScope,
  ): Promise<VendorLoginStatus> {
    return this.ports.login.call(
      "status",
      { loginId },
      scope,
    ) as Promise<VendorLoginStatus>;
  }
  async respond(
    loginId: string,
    promptId: string,
    value: string,
    scope?: ServiceCallScope,
  ): Promise<void> {
    await this.ports.login.call("respond", { loginId, promptId, value }, scope);
  }
  async cancel(loginId: string, scope?: ServiceCallScope): Promise<void> {
    await this.ports.login.call("cancel", { loginId }, scope);
  }
  async remove(accountId: string, scope?: ServiceCallScope): Promise<void> {
    await this.ports.operations.call("remove", { accountId }, scope);
  }
  rename(
    accountId: string,
    label: string,
    scope?: ServiceCallScope,
  ): Promise<VendorAccount> {
    return this.ports.operations.call(
      "rename",
      { accountId, label },
      scope,
    ) as Promise<VendorAccount>;
  }
  refresh(accountId: string, scope?: ServiceCallScope): Promise<VendorAccount> {
    return this.ports.operations.call(
      "refresh",
      { accountId },
      scope,
    ) as Promise<VendorAccount>;
  }
  setModels(
    accountId: string,
    modelIds: readonly string[],
    scope?: ServiceCallScope,
  ): Promise<VendorAccount> {
    return this.ports.operations.call(
      "setModels",
      { accountId, modelIds },
      scope,
    ) as Promise<VendorAccount>;
  }
  setEnabled(
    accountId: string,
    enabled: boolean,
    scope?: ServiceCallScope,
  ): Promise<VendorAccount> {
    return this.ports.operations.call(
      "setEnabled",
      { accountId, enabled },
      scope,
    ) as Promise<VendorAccount>;
  }
  subscribe(
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<{ readonly revision: number }> {
    return this.ports.catalog.subscribe(
      "changed",
      scope,
    ) as AsyncIterableIterator<{ readonly revision: number }>;
  }
  loginEvents(
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<VendorLoginEvent> {
    return this.ports.login.subscribe(
      "login",
      scope,
    ) as AsyncIterableIterator<VendorLoginEvent>;
  }
}
