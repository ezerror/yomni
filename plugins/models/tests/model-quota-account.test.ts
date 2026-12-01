import { describe, expect, it } from "vitest";
import type { VendorAccount } from "@yomni/contracts/model-accounts";
import { selectQuotaAccount } from "../ui/model-quota-account";

function account(
  id: string,
  options: Partial<VendorAccount> = {},
): VendorAccount {
  return {
    id,
    vendorId: "openai-codex",
    vendorName: "ChatGPT",
    label: id,
    enabled: true,
    connected: true,
    models: [],
    selectedModelIds: [],
    updatedAt: "2026-12-01T00:00:00Z",
    ...options,
  };
}

function provider(id: string, ...accounts: VendorAccount[]) {
  return { id, name: id, loginLabel: "Sign in", accounts };
}

describe("status bar quota account", () => {
  it("uses the selected ChatGPT account when more than one is connected", () => {
    const personal = account("personal");
    const work = account("work");
    expect(
      selectQuotaAccount([provider("openai-codex", personal, work)], "work"),
    ).toBe(work);
  });

  it("uses the only enabled, connected ChatGPT account with an API selection", () => {
    const personal = account("personal", { vendorId: "openai" });
    const disabled = account("disabled", { enabled: false });
    const disconnected = account("disconnected", { connected: false });
    const other = account("other", { vendorId: "anthropic" });
    expect(
      selectQuotaAccount(
        [
          provider("openai", personal),
          provider("openai-codex", disabled, disconnected),
          provider("anthropic", other),
        ],
        "other",
      ),
    ).toBe(personal);
  });

  it("avoids choosing a default when multiple ChatGPT accounts are connected", () => {
    expect(
      selectQuotaAccount([
        provider("openai-codex", account("personal"), account("work")),
      ]),
    ).toBeUndefined();
  });
});
