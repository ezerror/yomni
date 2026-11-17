"use client";

import { useRef, useState, type CSSProperties } from "react";
import { Popover } from "radix-ui";
import { Button } from "./primitives.js";
import { Tooltip } from "./tooltip.js";
import { useUi } from "./provider.js";
import { assistantAvatarArt } from "./assistant-avatar-art.js";

export const ASSISTANT_AVATARS = [
  "artist",
  "astronaut",
  "detective",
  "wizard",
  "pirate",
  "musician",
  "gardener",
  "chef",
  "samurai",
  "dreamer",
  "inventor",
  "explorer",
] as const;
export type AssistantAvatarId = (typeof ASSISTANT_AVATARS)[number];

const names = {
  en: [
    "Artist",
    "Astronaut",
    "Detective",
    "Wizard",
    "Pirate",
    "Musician",
    "Gardener",
    "Chef",
    "Samurai",
    "Dreamer",
    "Inventor",
    "Explorer",
  ],
  zh: [
    "画家",
    "宇航员",
    "侦探",
    "巫师",
    "海盗",
    "音乐家",
    "园丁",
    "厨师",
    "武士",
    "困困鸟",
    "发明家",
    "探险家",
  ],
};

/** Unknown or missing selections keep a stable identity without changing saved data. */
export function resolveAssistantAvatar(
  identity = "",
  avatar?: string,
): AssistantAvatarId {
  if (ASSISTANT_AVATARS.includes(avatar as AssistantAvatarId))
    return avatar as AssistantAvatarId;
  let hash = 2166136261;
  for (const char of identity)
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return ASSISTANT_AVATARS[hash % ASSISTANT_AVATARS.length]!;
}

export function AssistantAvatar({
  identity,
  avatar,
  size = 28,
}: {
  identity?: string | undefined;
  avatar?: string | undefined;
  size?: number;
}) {
  const selected = resolveAssistantAvatar(identity, avatar);
  return (
    <img
      className="yomni-bird-avatar"
      src={assistantAvatarArt[selected]}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      draggable={false}
      style={{ "--yomni-bird-size": `${size}px` } as CSSProperties}
    />
  );
}

export function AssistantAvatarPicker({
  value,
  identity,
  onChange,
  disabled,
  label,
}: {
  value?: string | undefined;
  identity?: string | undefined;
  onChange: (avatar: AssistantAvatarId) => void;
  disabled?: boolean | undefined;
  label?: string | undefined;
}) {
  const { locale, portal } = useUi();
  const copy = names[locale === "en" ? "en" : "zh"];
  const title = label ?? (locale === "en" ? "Choose avatar" : "选择头像");
  const selected = resolveAssistantAvatar(identity, value);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<AssistantAvatarId | null>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Popover.Root
      open={open && !disabled}
      onOpenChange={(next) => {
        setOpen(next);
        setPreview(null);
      }}
    >
      <Tooltip content={title} open={open ? false : undefined}>
        <Popover.Trigger asChild>
          <Button
            ref={trigger}
            variant="quiet"
            className="yomni-bird-picker-trigger"
            aria-label={title}
            disabled={disabled}
          >
            <AssistantAvatar
              identity={identity}
              avatar={preview ?? selected}
              size={48}
            />
          </Button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal
        container={
          trigger.current?.closest<HTMLElement>('[data-ui-overlay="dialog"]') ??
          portal ??
          undefined
        }
      >
        <Popover.Content
          className="yomni-bird-picker"
          sideOffset={6}
          align="start"
          collisionPadding={8}
          data-ui-overlay="popover"
          style={{ pointerEvents: "auto" }}
          onKeyDownCapture={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setPreview(null);
          }}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setPreview(null);
          }}
          aria-label={title}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            buttons.current[ASSISTANT_AVATARS.indexOf(selected)]?.focus();
          }}
        >
          <div
            className="yomni-bird-grid"
            role="radiogroup"
            aria-label={title}
            onPointerLeave={() => setPreview(null)}
          >
            {ASSISTANT_AVATARS.map((avatar, index) => (
              <Tooltip key={avatar} content={copy[index]}>
                <Button
                  variant="quiet"
                  className="yomni-bird-choice"
                  role="radio"
                  aria-checked={selected === avatar}
                  aria-label={copy[index]}
                  tabIndex={selected === avatar ? 0 : -1}
                  ref={(node) => {
                    buttons.current[index] = node;
                  }}
                  onPointerEnter={() => setPreview(avatar)}
                  onFocus={() => setPreview(avatar)}
                  onKeyDown={(event) => {
                    const next = (
                      {
                        ArrowRight: index + 1,
                        ArrowLeft: index - 1,
                        ArrowDown: index + 4,
                        ArrowUp: index - 4,
                        Home: 0,
                        End: 11,
                      } as Record<string, number>
                    )[event.key];
                    if (next === undefined) return;
                    event.preventDefault();
                    const position = Math.max(0, Math.min(11, next));
                    onChange(ASSISTANT_AVATARS[position]!);
                    buttons.current[position]?.focus();
                  }}
                  onClick={() => {
                    onChange(avatar);
                    setOpen(false);
                    setPreview(null);
                  }}
                >
                  <AssistantAvatar avatar={avatar} size={36} />
                </Button>
              </Tooltip>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
