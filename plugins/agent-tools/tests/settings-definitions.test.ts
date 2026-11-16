import { expect, it } from "vitest";
import { SettingsDefinitions } from "../src/settings-definitions";

it("shares only immutable directory metadata and preserves earlier catalog generations", () => {
  const definitions = new SettingsDefinitions();
  const original = {
    id: "read",
    title: "Read",
    description: "First",
    inputSchema: { type: "object", required: ["path"] },
    requiredPermissions: ["yomni.fs.read"],
  };
  const first = definitions.get(original);
  expect(definitions.get(original)).toBe(first);
  expect(first).not.toBe(original);
  expect(Object.isFrozen(original)).toBe(false);
  expect(Object.isFrozen(first.inputSchema.required)).toBe(true);
  expect(Reflect.set(first.inputSchema, "required", [])).toBe(false);
  const next = definitions.get({ ...original, description: "Updated" });
  expect(next.description).toBe("Updated");
  expect(first.description).toBe("First");
  expect(original.inputSchema.required).toEqual(["path"]);
});
