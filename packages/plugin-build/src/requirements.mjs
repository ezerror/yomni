import ts from "typescript";
import { join } from "node:path";
import {
  HOST_CAPABILITIES,
  HOST_CAPABILITY_TYPES,
  requiredHostCapabilities,
} from "@anypal/contracts";
export function inferHostRequirements(directory, manifest) {
  const requirements = requiredHostCapabilities(manifest);
  const files = ["src", "ui"].flatMap((name) =>
    ts.sys.readDirectory(
      join(directory, name),
      [".ts", ".tsx"],
      ["node_modules", "dist"],
    ),
  );
  const configPath = ts.findConfigFile(directory, ts.sys.fileExists);
  const config = configPath
    ? ts.readConfigFile(configPath, ts.sys.readFile).config
    : {};
  const options = ts.parseJsonConfigFileContent(
    config,
    ts.sys,
    directory,
  ).options;
  const program = ts.createProgram(files, options);
  const checker = program.getTypeChecker();
  for (const file of program.getSourceFiles()) {
    if (!files.includes(file.fileName)) continue;
    function visit(node) {
      if (
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)
      ) {
        const object = node.expression;
        const name = ts.isPropertyAccessExpression(node)
          ? node.name.text
          : ts.isStringLiteral(node.argumentExpression)
            ? node.argumentExpression.text
            : undefined;
        if (name) {
          const type = checker.getNonNullableType(
            checker.getTypeAtLocation(object),
          );
          const symbol = type.getProperty(name);
          for (const declaration of symbol?.declarations ?? []) {
            const parent = declaration.parent;
            let owner;
            if (ts.isInterfaceDeclaration(parent)) owner = parent.name.text;
            else if (
              ts.isTypeLiteralNode(parent) &&
              ts.isPropertySignature(parent.parent) &&
              ts.isInterfaceDeclaration(parent.parent.parent)
            )
              owner = `${parent.parent.parent.name.text}.${parent.parent.name.getText()}`;
            if (
              owner === "PluginBackgroundModelsApi" &&
              ["listEmbeddings", "embed"].includes(name)
            )
              requirements["pal.context.models.embeddings"] = 1;
            if (
              owner === "PluginBackgroundModelsApi" &&
              ["listTextModels", "complete"].includes(name)
            )
              requirements["pal.context.models.text"] = 1;
            if (
              (owner === "WorkspaceModeSnapshot" && name === "navigation") ||
              [
                "WorkspaceModeNavigation",
                "WorkspaceModeConversationRouting",
                "WorkspaceConversationResolutionInput",
                "WorkspaceConversationResolutionMatch",
              ].includes(owner)
            ) {
              requirements["pal.ui.workspace-mode.conversation-routing"] = 1;
              requirements["pal.ui.workspace-mode"] = 1;
              continue;
            }
            if (
              owner === "PluginWorkspaceModeProps" ||
              owner === "PluginWorkspaceModeProps.api" ||
              owner === "NativeConversationPresentation" ||
              owner === "WorkspaceModeSnapshot"
            ) {
              requirements["pal.ui.workspace-mode"] = 1;
              continue;
            }
            if (
              owner === "PluginHostWorkbenchProps" ||
              owner === "PluginHostWorkbenchApi"
            ) {
              requirements["pal.ui.workbench.hostRenderer"] = 1;
              continue;
            }
            for (const prefix of HOST_CAPABILITY_TYPES[owner] ?? []) {
              const key = `${prefix}.${name}`;
              if (!HOST_CAPABILITIES[key])
                throw new Error(`Missing capability registration for ${key}`);
              requirements[key] = HOST_CAPABILITIES[key];
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return requirements;
}
