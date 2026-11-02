import {
  COMPOSER_QUERY_CONTRACT,
  COMPOSER_OPERATIONS_CONTRACT,
} from "@anypal/contracts/composer";
import type { PluginSource } from "@anypal/plugin-host";
import { COMPOSER_DRAFTS_CONTRACT } from "@anypal/contracts/composer-drafts";
export const DESKTOP_COMPOSER_OWNER = "pal.desktop-composer-client";
/** Transitional public consumer. The composer plugin alone owns startup state and execution. */
export const desktopComposerSource: PluginSource = {
  manifest: {
    id: DESKTOP_COMPOSER_OWNER,
    name: "Desktop composer client",
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    permissions: ["pal.composer.read", "pal.composer.write"],
    optionalPermissions: ["pal.composer.read", "pal.composer.write"],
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
