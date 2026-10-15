import { useEffect } from "react";
import { mountPublicInteractions } from "@modera/plugin-sdk/public-interaction-view";
export function PublicInteractions() {
  useEffect(() => mountPublicInteractions(window.modera.publicHost), []);
  return null;
}
