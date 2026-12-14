import { connectorBrandAssets } from "./connector-brand-assets.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { Plug } from "./icons.js";
import type { ReactNode } from "react";

export function ConnectorBrandIcon({
  definitionId,
  size = 16,
  fallback,
}: {
  definitionId?: string | undefined;
  size?: number;
  fallback?: ReactNode;
}) {
  if (
    definitionId === "builtin:github" ||
    definitionId === "builtin:figma" ||
    definitionId === "builtin:notion"
  ) {
    return <ModelBrandIcon model={definitionId.slice(8)} size={size} />;
  }
  const src = definitionId && connectorBrandAssets[definitionId];
  return src ? (
    <img src={src} alt="" width={size} height={size} draggable={false} />
  ) : (
    (fallback ?? <Plug size={size} />)
  );
}
