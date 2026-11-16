import Ajv from "ajv";
import Ajv2019 from "ajv/dist/2019.js";
import Ajv2020 from "ajv/dist/2020.js";
import type { ToolDefinition } from "@yomni/contracts";
/** Validates executable metadata before a dynamically discovered tool enters the catalog. */
export function validateToolDefinition(input: unknown): ToolDefinition {
  const value = structuredClone(input) as ToolDefinition;
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.id !== "string" ||
    !/^[a-zA-Z0-9_]{1,64}$/.test(value.id) ||
    ["tool_result_read", "yomni_tool_search", "yomni_tool_call"].includes(
      value.id,
    ) ||
    typeof value.title !== "string" ||
    !value.title ||
    typeof value.description !== "string" ||
    !Array.isArray(value.requiredPermissions) ||
    !value.requiredPermissions.every(
      (permission) => typeof permission === "string",
    ) ||
    !value.inputSchema ||
    typeof value.inputSchema !== "object" ||
    Array.isArray(value.inputSchema) ||
    (value.workspaceEffects !== undefined &&
      !["none", "input"].includes(value.workspaceEffects)) ||
    (value.executionKind !== undefined &&
      !["operation", "interaction"].includes(value.executionKind)) ||
    (value.executionKind === "interaction" &&
      value.requiredPermissions.length > 0)
  )
    throw new Error("Update the tool provider's invalid tool definition");
  const options = { strict: false, validateFormats: false };
  const dialect =
    typeof value.inputSchema.$schema === "string"
      ? value.inputSchema.$schema.replace(/#$/, "")
      : "";
  const compiler =
    dialect === "https://json-schema.org/draft/2020-12/schema"
      ? new Ajv2020(options)
      : dialect === "https://json-schema.org/draft/2019-09/schema"
        ? new Ajv2019(options)
        : new Ajv(options);
  compiler.compile(value.inputSchema);
  return value;
}
