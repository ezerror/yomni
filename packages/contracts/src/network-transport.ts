/** Pull transport: only request DTOs, response metadata and byte chunks cross services. */
export const NETWORK_TRANSPORT_CONTRACT = {
  contract: "yomni.network.transport",
  apiVersion: 1,
  transport: "clone",
} as const;
export const NATIVE_NETWORK_TRANSPORT_CONTRACT = {
  contract: "yomni.platform.network.transport",
  apiVersion: 1,
  transport: "clone",
} as const;
export interface NetworkFetchRequest {
  url: string;
  method: string;
  headers: [string, string][];
  body?: Uint8Array;
  redirect?: RequestRedirect;
  credentials?: RequestCredentials;
  cache?: RequestCache;
}
export type NetworkFetchPart =
  | {
      type: "headers";
      url: string;
      status: number;
      statusText: string;
      headers: [string, string][];
      redirected: boolean;
    }
  | { type: "chunk"; bytes: Uint8Array };
