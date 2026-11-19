import type {
  ConnectionAdapterDescriptor,
  VendorAccountProvider,
} from "@yomni/contracts";
import {
  MODEL_PROVIDER_PRESETS,
  type ModelProviderPreset,
  providerSupportsPurpose,
} from "@yomni/model-catalog";

export interface SupplierDirectoryEntry {
  readonly id: string;
  readonly name: string;
  readonly preset?: ModelProviderPreset;
  readonly accounts: readonly VendorAccountProvider[];
  readonly adapters: readonly ConnectionAdapterDescriptor[];
}

/** Brand aliases are catalog data, independent of the owning plugin. */
export function supplierBrandId(id: string): string {
  return (
    MODEL_PROVIDER_PRESETS.find(
      (preset) => preset.id === id || preset.accountProviderIds?.includes(id),
    )?.id ?? id
  );
}

export function supplierDirectory(
  accounts: readonly VendorAccountProvider[],
  adapters: readonly ConnectionAdapterDescriptor[],
): SupplierDirectoryEntry[] {
  const entries = new Map<string, SupplierDirectoryEntry>();
  for (const preset of MODEL_PROVIDER_PRESETS) {
    if (!providerSupportsPurpose(preset, "chat")) continue;
    entries.set(preset.id, {
      id: preset.id,
      name: preset.name,
      preset,
      accounts: [],
      adapters: [],
    });
  }
  for (const account of accounts) {
    const id = supplierBrandId(account.id);
    const previous = entries.get(id) ?? {
      id,
      name: account.name,
      accounts: [],
      adapters: [],
    };
    entries.set(id, { ...previous, accounts: [...previous.accounts, account] });
  }
  for (const adapter of adapters.filter(
    (a) => a.capabilities.subscriptionInference,
  )) {
    const id = supplierBrandId(adapter.providerId);
    const previous = entries.get(id) ?? {
      id,
      name: adapter.name,
      accounts: [],
      adapters: [],
    };
    entries.set(id, { ...previous, adapters: [...previous.adapters, adapter] });
  }
  return [...entries.values()].map((entry) => ({
    ...entry,
    accounts: [...entry.accounts].sort((a, b) => {
      const preferred = entry.preset?.accountProviderIds ?? [];
      const rank = (id: string) => {
        const n = preferred.indexOf(id);
        return n < 0 ? preferred.length : n;
      };
      return rank(a.id) - rank(b.id);
    }),
  }));
}
