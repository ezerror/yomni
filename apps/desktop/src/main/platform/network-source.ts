import type { PluginSource } from "@yomni/plugin-host";
import type {
  NativeNetworkConfiguration,
  NativeNetworkStatus,
} from "@yomni/contracts/network-proxy";
import {
  NATIVE_NETWORK_PROXY_CONTRACT,
  NATIVE_NETWORK_STATUS_CONTRACT,
  PROXY_ENV_KEYS,
} from "@yomni/contracts/network-proxy";
import {
  NATIVE_NETWORK_TRANSPORT_CONTRACT,
  type NetworkFetchRequest,
} from "@yomni/contracts/network-transport";
import { streamNetworkResponse } from "@yomni/plugin-sdk/network-transport";
import { z } from "zod";
export const NATIVE_NETWORK_OWNER = "yomni.native-network";
export interface NativeNetworkPorts {
  start(): void;
  close(): Promise<void>;
  status(): Promise<NativeNetworkStatus>;
  resolveProxy(url: string): Promise<string>;
  configure(
    value: NativeNetworkConfiguration,
    signal: AbortSignal,
  ): Promise<void>;
  probe(
    value: {
      proxy: NativeNetworkConfiguration["proxy"];
      url: string;
      timeoutMs: number;
    },
    signal: AbortSignal,
  ): Promise<{ status: number }>;
  fetch: typeof fetch;
}
const proxy = z.union([
  z.object({ mode: z.enum(["system", "direct"]) }).strict(),
  z.object({ proxyRules: z.string(), proxyBypassRules: z.string() }).strict(),
]);
const request = z
  .object({
    url: z.string().url(),
    method: z.string().min(1),
    headers: z.array(z.tuple([z.string(), z.string()])),
    body: z.instanceof(Uint8Array).optional(),
    redirect: z.enum(["follow", "error", "manual"]).optional(),
    credentials: z.enum(["omit", "same-origin", "include"]).optional(),
    cache: z
      .enum([
        "default",
        "no-store",
        "reload",
        "no-cache",
        "force-cache",
        "only-if-cached",
      ])
      .optional(),
  })
  .strict();
/** Native effects only: no settings file, domain startup stage, or plugin-specific proxy policy. */
export function networkSource(ports: NativeNetworkPorts): PluginSource {
  const read = "yomni.native-network.read",
    manage = "yomni.native-network.manage";
  const definitions = [
    {
      id: read,
      title: "Read native network status",
      description: "Read the operating system platform and proxy endpoint",
      scope: "global" as const,
    },
    {
      id: manage,
      title: "Apply native proxy configuration",
      description:
        "Apply Chromium proxy rules and proxy environment assignments and probe a separate native session",
      scope: "global" as const,
    },
  ];
  const group = {
    id: NATIVE_NETWORK_OWNER,
    title: "Native networking",
    locales: { zh: { title: "原生网络" } },
  };
  const description = (
    title: string,
    zh: string,
    effect: "read" | "write" | "execute",
  ) => ({
    title,
    description: title,
    group,
    locales: { zh: { title: zh, description: zh } },
    effect,
    scope: "global" as const,
  });
  return {
    manifest: {
      id: NATIVE_NETWORK_OWNER,
      name: "Native networking",
      apiVersion: 1,
      version: "1.0.0",
      main: "embedded",
      permissions: [read, manage, "yomni.network.fetch"],
      contributions: ["permissions", "services"],
      provides: {
        "yomni.native-network.status": NATIVE_NETWORK_STATUS_CONTRACT,
        "yomni.native-network.proxy": NATIVE_NETWORK_PROXY_CONTRACT,
        "yomni.native-network.transport": NATIVE_NETWORK_TRANSPORT_CONTRACT,
      },
      declarations: {
        provides: {
          permissions: definitions,
          access: [
            {
              id: read,
              ...description(
                definitions[0]!.title,
                "读取操作系统网络状态",
                "read",
              ),
              target: { kind: "permission", id: read },
            },
            {
              id: manage,
              ...description(
                definitions[1]!.title,
                "应用原生代理配置",
                "write",
              ),
              target: { kind: "permission", id: manage },
            },
            ...(
              [
                [
                  "status",
                  NATIVE_NETWORK_STATUS_CONTRACT.contract,
                  "Read system proxy status",
                  "读取系统代理状态",
                  "read",
                ],
                [
                  "resolve",
                  NATIVE_NETWORK_STATUS_CONTRACT.contract,
                  "Resolve native proxy routing",
                  "解析原生代理路由",
                  "read",
                ],
                [
                  "configure",
                  NATIVE_NETWORK_PROXY_CONTRACT.contract,
                  "Apply native proxy configuration",
                  "应用原生代理配置",
                  "write",
                ],
                [
                  "probe",
                  NATIVE_NETWORK_PROXY_CONTRACT.contract,
                  "Probe a native proxy session",
                  "测试原生代理会话",
                  "execute",
                ],
                [
                  "fetch",
                  NATIVE_NETWORK_TRANSPORT_CONTRACT.contract,
                  "Request native network bytes",
                  "请求原生网络字节流",
                  "execute",
                ],
              ] as const
            ).map(([operation, contract, title, zh, effect]) => ({
              id: `${NATIVE_NETWORK_OWNER}.${operation}`,
              ...description(title, zh, effect),
              target: { kind: "service-method" as const, contract, operation },
            })),
          ],
        },
      },
    },
    load: async () => ({
      activate: async (host) => {
        ports.start();
        host.lifetime.defer(() => ports.close());
        return {
          permissions: definitions,
          services: {
            "yomni.native-network.status": {
              ...NATIVE_NETWORK_STATUS_CONTRACT,
              methods: {
                resolve: {
                  requiredPermissions: [read],
                  call: async (input) => {
                    const { url } = z
                      .object({ url: z.string().url() })
                      .strict()
                      .parse(input);
                    return ports.resolveProxy(url);
                  },
                },
                status: {
                  requiredPermissions: [read],
                  call: async (input) => {
                    z.object({}).strict().parse(input);
                    return ports.status();
                  },
                },
              },
            },
            "yomni.native-network.proxy": {
              ...NATIVE_NETWORK_PROXY_CONTRACT,
              methods: {
                configure: {
                  requiredPermissions: [manage],
                  call: async (input, context) => {
                    if (context.callerAuthority?.readOnly)
                      throw new Error(
                        "Proxy configuration is unavailable in a read-only operation",
                      );
                    const value = z
                      .object({
                        proxy,
                        environment: z.record(z.string().nullable()).nullable(),
                      })
                      .strict()
                      .parse(input);
                    if (
                      value.environment &&
                      Object.keys(value.environment).some(
                        (key) =>
                          !(PROXY_ENV_KEYS as readonly string[]).includes(key),
                      )
                    )
                      throw new Error(
                        "Only proxy environment assignments are supported",
                      );
                    if (!context.ownerSignal)
                      throw new Error(
                        "An active plugin must own native proxy configuration",
                      );
                    const signal = context.authorizationSignal
                      ? AbortSignal.any([
                          context.ownerSignal,
                          context.authorizationSignal,
                        ])
                      : context.ownerSignal;
                    await ports.configure(
                      value as NativeNetworkConfiguration,
                      signal,
                    );
                  },
                },
                probe: {
                  requiredPermissions: [manage],

                  call: (input, context) =>
                    ports.probe(
                      z
                        .object({
                          proxy,
                          url: z.string().url(),
                          timeoutMs: z.number().positive(),
                        })
                        .strict()
                        .parse(input) as Parameters<
                        NativeNetworkPorts["probe"]
                      >[0],
                      context.signal,
                    ),
                },
              },
            },
            "yomni.native-network.transport": {
              ...NATIVE_NETWORK_TRANSPORT_CONTRACT,
              methods: {
                fetch: {
                  requiredPermissions: ["yomni.network.fetch"],

                  call: async () => {
                    throw new Error("Use the network response stream");
                  },
                  stream: (input, context) =>
                    streamNetworkResponse(
                      request.parse(input) as NetworkFetchRequest,
                      context.signal,
                      ports.fetch,
                    ),
                },
              },
            },
          },
        };
      },
    }),
  };
}
