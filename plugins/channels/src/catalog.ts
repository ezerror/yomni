import type { ChannelAccount, ChannelKind } from "./types";
import { normalizeProxyCredentials } from "./proxy-credentials";

export interface ChannelField {
  key: string;
  label: string;
  zh: string;
  secret?: boolean;
  required?: boolean;
  type?: "number" | "boolean" | "list" | "json" | "textarea";
  placeholder?: string;
  defaultValue?: boolean;
}
export interface ChannelDefinition {
  kind: ChannelKind;
  name: string;
  zh: string;
  setup?: boolean;
  quickOnly?: boolean;
  url?: string;
  fields: ChannelField[];
}
const field = (
  key: string,
  label: string,
  zh = label,
  extra: Partial<ChannelField> = {},
): ChannelField => ({ key, label, zh, ...extra });
export const channelCatalog: ChannelDefinition[] = [
  {
    kind: "weixin",
    name: "WeChat",
    zh: "微信",
    setup: true,
    quickOnly: true,
    fields: [
      field("bot_uin", "Bot UIN"),
      field("token", "Token", "令牌", { secret: true }),
      field("base_url", "API URL", "API 地址"),
    ],
  },
  {
    kind: "qq",
    name: "QQ",
    zh: "QQ",
    setup: true,
    url: "https://q.qq.com/qqbot/openclaw/",
    fields: [
      field("app_id", "App ID", "应用 ID", { required: true }),
      field("secret", "App Secret", "应用密钥", {
        secret: true,
        required: true,
      }),
      field("group_context", "Group context policy", "群上下文策略", {
        type: "json",
      }),
    ],
  },
  {
    kind: "wecom",
    name: "WeCom",
    zh: "企业微信",
    setup: true,
    url: "https://work.weixin.qq.com/wework_admin/frame#/aiHelper/create",
    fields: [
      field("bot_id", "Bot ID", "机器人 ID", { required: true }),
      field("secret", "Secret", "密钥", { required: true, secret: true }),
      field("websocket_url", "WebSocket URL", "WebSocket 地址"),
      field("allow_from", "Allowed senders", "允许的发送者", { type: "list" }),
      field("group_allow_from", "Allowed groups", "允许的群聊", {
        type: "list",
      }),
    ],
  },
  {
    kind: "feishu",
    name: "Feishu / Lark",
    zh: "飞书 / Lark",
    setup: true,
    url: "https://open.feishu.cn/app",
    fields: [
      field("app_id", "App ID", "应用 ID", { required: true }),
      field("app_secret", "App Secret", "应用密钥", {
        secret: true,
        required: true,
      }),
      field("platform", "Platform", "平台", { placeholder: "feishu / lark" }),
      field("encrypt_key", "Encrypt Key", "加密密钥", { secret: true }),
      field("verification_token", "Verification Token", "校验令牌", {
        secret: true,
      }),
    ],
  },
  {
    kind: "yuanbao",
    name: "Yuanbao",
    zh: "元宝",
    setup: true,
    url: "https://yuanbao.tencent.com/bot",
    fields: [
      field("app_key", "App Key", "应用 Key", { required: true }),
      field("app_secret", "App Secret", "应用密钥", {
        secret: true,
        required: true,
      }),
      field("api_domain", "API URL", "API 地址"),
      field("ws_url", "WebSocket URL", "WebSocket 地址"),
    ],
  },
  {
    kind: "dingtalk",
    name: "DingTalk",
    zh: "钉钉",
    setup: true,
    url: "https://open-dev.dingtalk.com/",
    fields: [
      field("client_id", "Client ID", "客户端 ID", { required: true }),
      field("client_secret", "Client Secret", "客户端密钥", {
        secret: true,
        required: true,
      }),
    ],
  },
  {
    kind: "telegram",
    name: "Telegram",
    zh: "Telegram",
    url: "https://t.me/BotFather",
    fields: [
      field("bot_token", "Bot Token", "机器人令牌", {
        required: true,
        secret: true,
      }),
      field("http_proxy", "HTTP Proxy", "HTTP 代理"),
      field("http_proxy_auth", "Proxy credentials", "代理凭证", {
        secret: true,
      }),
      field("show_typing", "Show typing", "显示输入状态", {
        type: "boolean",
        defaultValue: true,
      }),
    ],
  },
  {
    kind: "discord",
    name: "Discord",
    zh: "Discord",
    url: "https://discord.com/developers/applications",
    fields: [
      field("bot_token", "Bot Token", "机器人令牌", {
        required: true,
        secret: true,
      }),
      field("allow_all_channels", "Allow all channels", "允许所有频道", {
        type: "boolean",
        defaultValue: true,
      }),
      field("allowed_channel_ids", "Allowed channels", "允许的频道", {
        type: "list",
      }),
      field("allowed_user_ids", "Allowed users", "允许的用户", {
        type: "list",
      }),
      field("http_proxy", "HTTP Proxy", "HTTP 代理"),
      field("http_proxy_auth", "Proxy credentials", "代理凭证", {
        secret: true,
      }),
    ],
  },
  {
    kind: "xiaoyi",
    name: "Xiaoyi",
    zh: "小艺",
    fields: [
      field("ak", "Access Key", "访问密钥", { required: true }),
      field("sk", "Secret Key", "私有密钥", { required: true, secret: true }),
      field("agent_id", "Agent ID", "智能体 ID", { required: true }),
      field("ws_url", "WebSocket URL", "WebSocket 地址"),
      field("ws_url_backup", "Backup WebSocket URL", "备用 WebSocket 地址"),
    ],
  },
  {
    kind: "mqtt",
    name: "MQTT",
    zh: "MQTT",
    fields: [
      field("host", "Broker host", "服务器地址", { required: true }),
      field("port", "Port", "端口", { type: "number", placeholder: "8883" }),
      field("username", "Username", "用户名"),
      field("password", "Password", "密码", { secret: true }),
      field("subscribe_topic", "Subscribe topic", "订阅主题", {
        placeholder: "devices/+/in",
      }),
      field("publish_topic", "Publish topic", "发布主题", {
        placeholder: "devices/{client_id}/out",
      }),
      field("transport", "Transport", "传输协议", {
        placeholder: "tcp / websockets",
      }),
      field("qos", "Quality of service", "服务质量", {
        type: "number",
        placeholder: "2",
      }),
      field("tls_enabled", "Use TLS", "启用 TLS", {
        type: "boolean",
        defaultValue: true,
      }),
      field("tls_ca_pem", "CA certificate (PEM)", "CA 证书（PEM）", {
        type: "textarea",
      }),
      field("tls_ca_certs", "CA certificate file", "CA 证书文件"),
      field("tls_certfile", "Client certificate file", "客户端证书文件"),
      field("tls_keyfile", "Client private key file", "客户端私钥文件", {
        secret: true,
      }),
      field("clean_session", "Clean session", "清理会话", { type: "boolean" }),
    ],
  },
];

for (const channel of channelCatalog) {
  channel.fields.push(
    field("constraints", "Reply limits", "回复限制", { type: "json" }),
  );
  if (!channel.fields.some((item) => item.key === "group_context"))
    channel.fields.push(
      field("group_context", "Group context policy", "群上下文策略", {
        type: "json",
      }),
    );
}

export function definition(kind: ChannelKind): ChannelDefinition {
  const found = channelCatalog.find((item) => item.kind === kind);
  if (!found) throw new Error("Unknown channel type");
  return found;
}
export function normalizeFields(
  kind: ChannelKind,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const next = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      typeof value === "string" ? value.trim() : value,
    ]),
  );
  const aliases: Partial<Record<ChannelKind, Record<string, string[]>>> = {
    qq: { secret: ["client_secret", "app_secret"], app_id: ["client_id"] },
    dingtalk: {
      client_id: ["app_key", "app_id"],
      client_secret: ["app_secret", "secret"],
    },
    telegram: { bot_token: ["token"] },
    discord: { bot_token: ["token"] },
  };
  for (const [key, values] of Object.entries(aliases[kind] ?? {}))
    if (!next[key]) {
      const found = values.find((name) => next[name]);
      if (found) next[key] = next[found];
    }
  for (const item of definition(kind).fields) {
    const value = next[item.key];
    if (value === undefined && item.defaultValue !== undefined)
      next[item.key] = item.defaultValue;
    if (item.type === "list" && typeof value === "string")
      next[item.key] = [...new Set(value.split(/[,\s]+/).filter(Boolean))];
    if (item.type === "number" && value !== undefined && value !== "") {
      next[item.key] = Number(value);
      if (!Number.isFinite(next[item.key]))
        throw new Error("Invalid numeric field");
    }
    if (item.type === "json" && typeof value === "string" && value.trim())
      next[item.key] = JSON.parse(value);
  }
  if (kind === "qq") {
    next.c2c_streaming = true;
    next.group_context ??= {
      enabled: true,
      visibility: "auto",
      activation: "mention",
      history: "recent",
      history_limit: 10,
      history_ttl_seconds: 300,
      clear_after_reply: true,
    };
  }
  if (kind === "weixin" && Array.isArray(next.accounts))
    next.accounts = next.accounts.filter(
      (value) =>
        value &&
        typeof value === "object" &&
        typeof value.token === "string" &&
        value.token.trim(),
    );
  if (next.constraints !== undefined) {
    const value = next.constraints as Record<string, unknown>;
    const invalid = () => {
      throw new Error("Choose valid reply limits.");
    };
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
    for (const key of [
      "reply_timeout",
      "typing_keepalive_interval",
      "tool_hint_throttle",
    ])
      if (
        value[key] !== undefined &&
        (typeof value[key] !== "number" ||
          !Number.isFinite(value[key]) ||
          Number(value[key]) < 0)
      )
        invalid();
    const rate = value.send_rate_limit;
    if (
      rate !== undefined &&
      rate !== null &&
      (!Array.isArray(rate) ||
        rate.length !== 2 ||
        !Number.isInteger(rate[0]) ||
        rate[0] <= 0 ||
        typeof rate[1] !== "number" ||
        !Number.isFinite(rate[1]) ||
        rate[1] <= 0)
    )
      invalid();
    if (
      value.timeout_strategy !== undefined &&
      !["none", "placeholder"].includes(String(value.timeout_strategy))
    )
      invalid();
    if (
      value.placeholder_texts !== undefined &&
      (!Array.isArray(value.placeholder_texts) ||
        !value.placeholder_texts.every((item) => typeof item === "string"))
    )
      invalid();
    for (const key of [
      "tool_hint_template",
      "tool_end_template",
      "thinking_template",
    ])
      if (value[key] !== undefined && typeof value[key] !== "string") invalid();
  }
  return normalizeProxyCredentials(kind, next);
}
export function validateAccount(account: ChannelAccount): void {
  if (
    !account.name.trim() ||
    !account.projectId ||
    !account.selection?.profileId ||
    !account.selection.model
  )
    throw new Error("Choose a name, project and model");
  if (account.enabled) {
    for (const item of definition(account.kind).fields)
      if (item.required && !String(account.fields[item.key] ?? "").trim())
        throw new Error("Complete the channel credentials");
    if (
      account.kind === "weixin" &&
      !account.fields.token &&
      !(
        Array.isArray(account.fields.accounts) &&
        account.fields.accounts.some(
          (value) =>
            value &&
            typeof value === "object" &&
            typeof value.token === "string" &&
            value.token.trim(),
        )
      )
    )
      throw new Error("Bind a WeChat account first");
  }
}
