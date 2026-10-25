import { ipcMain } from "electron";
import { z } from "zod";
import type {
  DiscoverModelsInput,
  SaveModelProfileInput,
} from "@anypal/contracts";
import type { ModelProfileService } from "../services/model-profile-service";
import {
  discoverModelsSchema,
  saveModelProfileSchema,
  duplicateProfileSchema,
  profileEnabledSchema,
} from "./model-schemas";
const idSchema = z.string().uuid();
export function registerModelIpc(models: ModelProfileService): void {
  ipcMain.handle("models:list-profiles", () => models.list());
  ipcMain.handle("models:set-enabled", (_event, input: unknown) => {
    const { id, enabled } = profileEnabledSchema.parse(input);
    return models.setEnabled(id, enabled);
  });
  ipcMain.handle("models:delete", (_event, id: string) =>
    models.delete(idSchema.parse(id)),
  );
  ipcMain.handle("models:duplicate", (_event, input: unknown) => {
    const { id, name } = duplicateProfileSchema.parse(input);
    return models.duplicate(id, name);
  });
  ipcMain.handle(
    "models:save-profile",
    (_event, input: SaveModelProfileInput) =>
      models.save(saveModelProfileSchema.parse(input) as SaveModelProfileInput),
  );
  ipcMain.handle("models:discover", (_event, input: DiscoverModelsInput) =>
    models.discover(discoverModelsSchema.parse(input) as DiscoverModelsInput),
  );
  ipcMain.handle("models:catalog", () => models.catalog.list());
  ipcMain.handle("models:refresh-catalog", () => models.catalog.refresh());
  ipcMain.handle("models:test", (_event, input: unknown) =>
    models.test(
      discoverModelsSchema
        .extend({ model: z.string().trim().min(1).max(200) })
        .parse(input) as DiscoverModelsInput & { model: string },
    ),
  );
}
