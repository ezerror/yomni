/** Public account facts. Tokens, endpoints and internal account identifiers stay with the provider. */
export interface ModelQuotaWindow {
  id: string;
  minutes?: number;
  remainingPercent: number;
  resetsAt?: number;
}
export interface ModelResetCredit {
  expiresAt: number | null;
  grantedAt?: number;
}
export interface ModelAccountStatus {
  avatarUrl?: string;
  identity?: string;
  product?: string;
  plan?: string;
  observedAt: number;
  state: "ready" | "signed-out" | "unsupported" | "unavailable";
  error?: "auth" | "forbidden" | "network" | "rate-limited" | "invalid-response";
  windows: readonly ModelQuotaWindow[];
  pools?: readonly {
    id: string;
    label?: string;
    windows: readonly ModelQuotaWindow[];
  }[];
  credits?: { balance?: string; unlimited?: boolean; hasCredits?: boolean };
  resetCredits?: {
    availableCount: number;
    nextExpiresAt?: number;
    cards?: readonly ModelResetCredit[];
  };
}
