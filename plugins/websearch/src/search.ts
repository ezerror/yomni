import manifest from "../pal-manifest.json";
import { declaredTool } from "@yomni/plugin-sdk/agent";
export const searchDefinition = declaredTool(manifest, "web_search");
