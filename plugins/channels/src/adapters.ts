import type { ChannelAdapterFactory, ChannelKind } from "./types";
import { createWeixinAdapter } from "./adapters/weixin";
import { createQqAdapter } from "./adapters/qq";
import { createWecomAdapter } from "./adapters/wecom";
import { createFeishuAdapter } from "./adapters/feishu";
import { createYuanbaoAdapter } from "./adapters/yuanbao";
import { createDingtalkAdapter } from "./adapters/dingtalk";
import { createTelegramAdapter } from "./adapters/telegram";
import { createDiscordAdapter } from "./adapters/discord";
import { createXiaoyiAdapter } from "./adapters/xiaoyi";
import { createMqttAdapter } from "./adapters/mqtt";
export const adapterFactories: Record<ChannelKind, ChannelAdapterFactory> = {
  weixin: createWeixinAdapter,
  qq: createQqAdapter,
  wecom: createWecomAdapter,
  feishu: createFeishuAdapter,
  yuanbao: createYuanbaoAdapter,
  dingtalk: createDingtalkAdapter,
  telegram: createTelegramAdapter,
  discord: createDiscordAdapter,
  xiaoyi: createXiaoyiAdapter,
  mqtt: createMqttAdapter,
};
