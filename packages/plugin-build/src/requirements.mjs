import ts from "typescript";
import { join } from "node:path";
import {
  HOST_CAPABILITIES,
  HOST_CAPABILITY_TYPES,
  HOST_CAPABILITY_MEMBERS,
  requiredHostCapabilities,
} from "@yomni/contracts";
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
  const requireExactMember = (owner, name) => {
    const exact = HOST_CAPABILITY_MEMBERS[`${owner}.${name}`];
    if (!exact) return false;
    for (const key of exact) {
      if (!HOST_CAPABILITIES[key])
        throw new Error(`Missing capability registration for ${key}`);
      requirements[key] = HOST_CAPABILITIES[key];
    }
    return true;
  };
  const requireLifecycleMember = (owner, name) => {
    if (
      owner === "PluginLifetime" ||
      owner === "PluginFinalizationLease" ||
      (owner === "PluginContext" && name === "lifetime")
    )
      requirements["yomni.context.lifetime"] = 2;
    if (
      owner === "ServiceCallContext" &&
      ["ownerSignal", "authorizationSignal", "finalization"].includes(name)
    )
      requirements[`yomni.services.context.${name}`] = 1;
    if (owner === "PluginServiceEvent" && name === "completion")
      requirements["yomni.services.events.completion"] = 1;
  };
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
            requireLifecycleMember(owner, name);
            if (
              (owner === "WorkspaceModeSnapshot" && name === "navigation") ||
              [
                "WorkspaceModeNavigation",
                "WorkspaceModeConversationRouting",
                "WorkspaceConversationResolutionInput",
                "WorkspaceConversationResolutionMatch",
              ].includes(owner)
            ) {
              requirements["yomni.ui.workspace-mode.conversation-routing"] = 1;
              requirements["yomni.ui.workspace-mode"] = 1;
              continue;
            }
            if (
              owner === "PluginWorkspaceModeProps" ||
              owner === "PluginWorkspaceModeProps.api" ||
              owner === "NativeConversationPresentation" ||
              owner === "WorkspaceModeSnapshot"
            ) {
              requirements["yomni.ui.workspace-mode"] = 1;
              requireExactMember(owner, name);
              continue;
            }
            if (
              owner === "PluginHostWorkbenchProps" ||
              owner === "PluginHostWorkbenchApi"
            ) {
              requirements["yomni.ui.workbench.hostRenderer"] = 1;
              continue;
            }
            if (requireExactMember(owner, name)) continue;
            for (const prefix of HOST_CAPABILITY_TYPES[owner] ?? []) {
              const key = `${prefix}.${name}`;
              if (!HOST_CAPABILITIES[key])
                throw new Error(`Missing capability registration for ${key}`);
              requirements[key] = HOST_CAPABILITIES[key];
            }
          }
        }
      }
      // Completion is normally declared as an event object field, rather than read.
      if (
        ts.isPropertyAssignment(node) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
      ) {
        const type = checker.getContextualType(node.parent);
        const name = node.name.text;
        for (const declaration of type?.getProperty(name)?.declarations ?? []) {
          if (ts.isInterfaceDeclaration(declaration.parent)) {
            requireLifecycleMember(declaration.parent.name.text, name);
            requireExactMember(declaration.parent.name.text, name);
          }
        }
      }
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        if (ts.isIdentifier(key) || ts.isStringLiteral(key)) {
          const type = checker.getTypeAtLocation(node.parent);
          for (const declaration of type.getProperty(key.text)?.declarations ??
            []) {
            if (ts.isInterfaceDeclaration(declaration.parent)) {
              requireLifecycleMember(declaration.parent.name.text, key.text);
              requireExactMember(declaration.parent.name.text, key.text);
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
