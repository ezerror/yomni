import { describe, expect, it } from "vitest";
import type { AgentConnection } from "@yomni/contracts";
import type { VendorAccount } from "@yomni/contracts/model-accounts";
import {
  selectCodexQuotaConnection,
  selectQuotaAccount,
} from "../ui/model-quota-account";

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

function codexConnection(
  id: string,
  options: Partial<AgentConnection> = {},
): AgentConnection {
  return {
    id,
    name: id,
    adapterId: "codex",
    executable: "codex",
    authentication: "cli",
    enabled: true,
    models: [],
    updatedAt: "2026-12-01T00:00:00Z",
    inspection: {
      connected: true,
      account: { state: "connected", label: id, managed: false },
      models: [],
    },
    ...options,
  };
}

describe("status bar Codex CLI fallback", () => {
  it("finds the only active, signed-in Codex CLI with an API selection", () => {
    const codex = codexConnection("codex");
    const { inspection: _inspection, ...unchecked } =
      codexConnection("unchecked");
    const signedOut = codexConnection("signed-out", {
      inspection: {
        connected: true,
        account: { state: "sign-in-required", label: "", managed: false },
        models: [],
      },
    });
    expect(
      selectCodexQuotaConnection([
        signedOut,
        codexConnection("claude", { adapterId: "claude-code" }),
        codexConnection("disabled", { enabled: false }),
        unchecked,
        codex,
      ]),
    ).toBe(codex);
  });

  it("does not choose between multiple signed-in Codex CLI connections", () => {
    expect(
      selectCodexQuotaConnection([
        codexConnection("personal"),
        codexConnection("work"),
      ]),
    ).toBeUndefined();
  });
});
