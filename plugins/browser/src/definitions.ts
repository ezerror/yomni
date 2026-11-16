import manifest from "../yomni-manifest.json";
import { declaredTools } from "@yomni/plugin-sdk/agent";

/**
 * Tool metadata declared in `yomni-manifest.json`, in declaration order.
 *
 * Schemas, titles and permissions live in the manifest so the host can list
 * them without loading this plugin; `tools.ts` supplies the behaviour.
 */
export const definitions = declaredTools(manifest);
