import React from "react";
import type { ChannelKind } from "../src/types";
import weixin from "./assets/weixin.svg";
import qq from "./assets/qq.svg";
import wecom from "./assets/wecom.svg";
import feishu from "./assets/feishu.svg";
import yuanbao from "./assets/yuanbao.svg";
import dingtalk from "./assets/dingtalk.svg";
import telegram from "./assets/telegram.svg";
import discord from "./assets/discord.svg";
import xiaoyi from "./assets/xiaoyi.png";
import mqtt from "./assets/mqtt.png";

// Offline brand artwork from Octop dashboard/src/assets/channels (MIT, 2026 Octop).
// Original artwork is preserved. PNG viewBoxes frame the mark without its wordmark
// or export margins; light carriers retain the source contrast in either theme.
interface ChannelArtwork {
  src: string;
  viewBox?: string;
  width?: number;
  height?: number;
  carrier?: boolean;
  round?: boolean;
}

const artwork: Record<ChannelKind, ChannelArtwork> = {
  weixin: { src: weixin },
  qq: { src: qq, carrier: true },
  wecom: { src: wecom },
  feishu: { src: feishu },
  yuanbao: { src: yuanbao },
  dingtalk: { src: dingtalk },
  telegram: { src: telegram },
  discord: { src: discord },
  xiaoyi: {
    src: xiaoyi,
    viewBox: "74 77 328 328",
    width: 476,
    height: 476,
    round: true,
  },
  mqtt: {
    src: mqtt,
    viewBox: "111 45 181 181",
    width: 400,
    height: 400,
    carrier: true,
  },
};

export function ChannelIcon({
  kind,
  size = 20,
  className,
}: {
  kind: ChannelKind;
  size?: number;
  className?: string;
}) {
  const asset = artwork[kind];
  return (
    <span
      className={["channels-channel-icon", className].filter(Boolean).join(" ")}
      data-channel-kind={kind}
      aria-hidden="true"
      style={{
        display: "inline-block",
        flexShrink: 0,
        verticalAlign: "middle",
        lineHeight: 0,
        width: size,
        height: size,
        overflow: "hidden",
        borderRadius: asset.round
          ? "50%"
          : asset.carrier
            ? Math.max(2, size * 0.14)
            : undefined,
        background: asset.carrier ? "#fff" : undefined,
      }}
    >
      {asset.viewBox ? (
        <svg
          width={size}
          height={size}
          viewBox={asset.viewBox}
          focusable="false"
        >
          <image href={asset.src} width={asset.width} height={asset.height} />
        </svg>
      ) : (
        <img
          src={asset.src}
          width={size}
          height={size}
          alt=""
          draggable={false}
        />
      )}
    </span>
  );
}
