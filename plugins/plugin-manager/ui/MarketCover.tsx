import type { ReactNode } from "react";
import type { PluginManifest } from "@yomni/contracts";
import { CatalogIcon } from "@yomni/ui/collection";
import {
  Command,
  Eye,
  SlidersHorizontal,
  resolveAppIcon,
} from "@yomni/ui/icons";
import { coverArtwork } from "./market-cover-art";

interface MarketCoverProps {
  manifest: PluginManifest;
  installedBanner?: string | undefined;
  detail?: boolean;
  member?: boolean;
  memberIcons?: readonly (string | undefined)[] | undefined;
}

function embeddedImage(value?: string) {
  return value && /^data:image\/(?:png|jpeg|webp);base64,/.test(value)
    ? value
    : undefined;
}

/** Stable across searches, sorting and language changes, including for entries with no category. */
export function CatalogEmblem({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  let seed = 0;
  for (const character of id)
    seed = (Math.imul(seed, 31) + character.charCodeAt(0)) >>> 0;
  return (
    <span className="market-cover-emblem" data-tint={seed % 8}>
      <svg viewBox="0 0 320 200" fill="none" focusable="false">
        <g
          transform={`rotate(${((seed >>> 3) % 81) - 40} 160 100)`}
          stroke="currentColor"
          opacity=".38"
        >
          {[0, 1, 2, 3].map((i) => (
            <ellipse
              key={i}
              cx="160"
              cy="100"
              rx={73 + i * 26}
              ry={43 + i * 10}
            />
          ))}
          <circle cx="61" cy="100" r="5" fill="currentColor" />
          <circle cx="285" cy="100" r="7" fill="currentColor" />
        </g>
      </svg>
      <span className="market-cover-glyph">{children}</span>
    </span>
  );
}

function emblemIcon(manifest: PluginManifest) {
  if (!manifest.icon) {
    const access = manifest.declarations?.provides?.access;
    if (access?.some((item) => item.effect === "write"))
      return SlidersHorizontal;
    if (access?.some((item) => item.effect === "execute")) return Command;
    if (access?.some((item) => item.effect === "read")) return Eye;
  }
  return resolveAppIcon(
    !manifest.icon ||
      embeddedImage(manifest.icon) ||
      Object.hasOwn(Object.prototype, manifest.icon)
      ? undefined
      : manifest.icon,
  );
}

/** Use the visible name when a collection has no distinguishing image. */
export function CatalogMonogram({
  name,
  fallback,
}: {
  name: string;
  fallback: ReactNode;
}) {
  const initials = name
    .split(/[\s_-]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  return initials ? (
    <span className="catalog-monogram">{initials}</span>
  ) : (
    <>{fallback}</>
  );
}

function Artwork({ manifest, memberIcons, member }: MarketCoverProps) {
  const motif = coverArtwork(manifest, memberIcons);
  const icon = embeddedImage(manifest.icon);
  const Glyph = emblemIcon(manifest);

  return motif ? (
    <span className="market-cover-art" data-artwork={motif} />
  ) : (
    <CatalogEmblem id={manifest.id}>
      {member && !manifest.icon ? (
        <CatalogMonogram name={manifest.name} fallback={<Glyph size={32} />} />
      ) : (
        <CatalogIcon src={icon} fallback={<Glyph size={32} />} />
      )}
    </CatalogEmblem>
  );
}

export function MarketCover({
  manifest,
  installedBanner,
  detail,
  memberIcons,
  member = false,
}: MarketCoverProps) {
  const primary = embeddedImage(manifest.banner);
  const secondary = embeddedImage(installedBanner);
  const artwork = (
    <Artwork manifest={manifest} memberIcons={memberIcons} member={member} />
  );
  return (
    <span className="market-cover" data-detail={detail} aria-hidden="true">
      <CatalogIcon
        src={primary}
        fallback={
          secondary && secondary !== primary ? (
            <CatalogIcon src={secondary} fallback={artwork} />
          ) : (
            artwork
          )
        }
      />
    </span>
  );
}
