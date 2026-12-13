import type { PluginManifest } from "@yomni/contracts";
import { CatalogIcon } from "@yomni/ui/collection";
import { resolveAppIcon } from "@yomni/ui/icons";
import { coverArtwork } from "./market-cover-art";

interface MarketCoverProps {
  manifest: PluginManifest;
  installedBanner?: string | undefined;
  detail?: boolean;
}

function embeddedImage(value?: string) {
  return value && /^data:image\/(?:png|jpeg|webp);base64,/.test(value)
    ? value
    : undefined;
}

/** Stable across searches, sorting and language changes, including for entries with no category. */
function Emblem({ manifest }: { manifest: PluginManifest }) {
  let seed = 0;
  for (const character of manifest.id)
    seed = (Math.imul(seed, 31) + character.charCodeAt(0)) >>> 0;
  const icon = embeddedImage(manifest.icon);
  const Glyph = resolveAppIcon(
    icon || !manifest.icon || Object.hasOwn(Object.prototype, manifest.icon)
      ? undefined
      : manifest.icon,
  );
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
      <span className="market-cover-glyph">
        <CatalogIcon src={icon} fallback={<Glyph size={32} />} />
      </span>
    </span>
  );
}

function Artwork({ manifest }: { manifest: PluginManifest }) {
  const motif = coverArtwork(manifest);
  return motif ? (
    <span className="market-cover-art" data-artwork={motif} />
  ) : (
    <Emblem manifest={manifest} />
  );
}

export function MarketCover({
  manifest,
  installedBanner,
  detail,
}: MarketCoverProps) {
  const primary = embeddedImage(manifest.banner);
  const secondary = embeddedImage(installedBanner);
  const artwork = <Artwork manifest={manifest} />;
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
