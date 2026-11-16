import {
  COMPOSER_QUERY_CONTRACT,
  COMPOSER_OPERATIONS_CONTRACT,
} from "@yomni/contracts/composer";
import type { PluginSource } from "@yomni/plugin-host";
import { COMPOSER_DRAFTS_CONTRACT } from "@yomni/contracts/composer-drafts";
export const DESKTOP_COMPOSER_OWNER = "yomni.desktop-composer-client";
/** Transitional public consumer. The composer plugin alone owns startup state and execution. */
export const desktopComposerSource: PluginSource = {
  manifest: {
    id: DESKTOP_COMPOSER_OWNER,
    name: "Desktop composer client",
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    permissions: ["yomni.composer.read", "yomni.composer.write"],
    optionalPermissions: ["yomni.composer.read", "yomni.composer.write"],
    declarations: {},
    consumes: {
      inputsQuery: {
        ...COMPOSER_QUERY_CONTRACT,
        optional: true,
        autoBind: true,
        bindingMode: "dynamic",
      },
      inputsOperations: {
        ...COMPOSER_OPERATIONS_CONTRACT,
        optional: true,
        autoBind: true,
        bindingMode: "dynamic",
      },
      drafts: {
        ...COMPOSER_DRAFTS_CONTRACT,
        optional: true,
        autoBind: true,
        bindingMode: "dynamic",
      },
    },
  },
  load: async () => ({ activate: async () => ({}) }),
};
