import { z } from "zod";
import type { PluginConfigValues } from "@anypal/contracts/plugin-config";

export interface AuthConfiguration {
  url: string;
  publishableKey: string;
  callbackPort: number;
}

/** Desktop applications are public clients. Never accept a privileged server key. */
export function authConfiguration(
  values: PluginConfigValues,
): AuthConfiguration | null {
  const rawUrl = String(values.supabaseUrl ?? "").trim();
  const publishableKey = String(values.supabasePublishableKey ?? "").trim();
  if (!rawUrl && !publishableKey) return null;
  try {
    const url = new URL(rawUrl);
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !["/", "/rest/v1", "/rest/v1/"].includes(url.pathname)
    )
      throw new Error();
    if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey))
      throw new Error();
    return {
      url: url.origin,
      publishableKey,
      callbackPort: z
        .number()
        .int()
        .min(1024)
        .max(65535)
        .parse(values.callbackPort ?? 43183),
    };
  } catch {
    throw new Error("account.invalidConfiguration");
  }
}
