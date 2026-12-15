import { ConnectorBrandIcon } from "@yomni/ui";
import { ConnectorGlyph } from "./ConnectorGlyph";
import { ExtensionIcon } from "./ExtensionVisuals";

/** Bundled brand assets stay legible and available offline in either theme. */
export function ConnectorIcon({
  definitionId,
  icon,
  large = false,
}: {
  definitionId?: string | undefined;
  icon?: string | undefined;
  large?: boolean;
}) {
  const brand = definitionId?.startsWith("builtin:");
  return (
    <span
      className={`connector-logo${brand ? " connector-logo-brand" : ""}${large ? " connector-logo-large" : ""}`}
      aria-hidden="true"
      data-brand={brand ? definitionId : undefined}
      data-symbol={
        !brand && icon && !icon.startsWith("data:") ? icon : undefined
      }
    >
      <ConnectorBrandIcon
        definitionId={definitionId}
        size={large ? 40 : 30}
        fallback={
          <ConnectorGlyph
            symbol={icon}
            fallback={<ExtensionIcon kind="mcp" icon={icon} bare />}
          />
        }
      />
    </span>
  );
}
