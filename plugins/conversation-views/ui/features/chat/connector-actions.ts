import type { ComposerContextReference } from "@yomni/contracts";
import {
  CONNECTOR_MENTION,
  connectorResourceId,
  readConnectorResource,
} from "@yomni/contracts/connectors-entry";

const actionTitles: Record<string, string> = {
  search: "搜索内容",
  fetch: "读取内容",
  "create pages": "创建页面",
  "create page": "创建页面",
  "update page": "更新页面",
  "move pages": "移动页面",
  "duplicate page": "复制页面",
  "create database": "创建数据库",
  "update database": "更新数据库",
  "query database": "查询数据库",
  "get page": "读取页面",
  "get comments": "查看评论",
  "create comment": "添加评论",
  "get teams": "查看团队",
  "get users": "查看用户",
  "list issues": "查看议题",
  "create issue": "创建议题",
  "search issues": "搜索议题",
  "search repositories": "搜索仓库",
  "search code": "搜索代码",
  "get file contents": "读取文件内容",
  "list pull requests": "查看合并请求",
  "create pull request": "创建合并请求",
  "get design context": "读取设计上下文",
  "get screenshot": "获取截图",
  "get metadata": "查看元数据",
};

function words(value: string) {
  return value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[._:/ -]+/g, " ")
    .trim();
}

export function connectorActions(
  service: string,
  tools: readonly string[],
  zh: boolean,
) {
  const prefix = words(service).toLowerCase() + " ";
  const labels = tools.map((name) => {
    const full = words(name);
    const action = full.toLowerCase().startsWith(prefix)
      ? full.slice(prefix.length)
      : full;
    const key = action.toLowerCase();
    if (zh && Object.hasOwn(actionTitles, key)) return actionTitles[key]!;
    return action ? action[0]!.toUpperCase() + action.slice(1) : name;
  });
  const duplicates = new Set<string>();
  const seen = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) duplicates.add(label);
    seen.add(label);
  }
  return tools.map((name, index) => {
    const label = labels[index]!;
    return {
      name,
      label: duplicates.has(label) ? label + " (" + name + ")" : label,
    };
  });
}

export function selectConnector(
  references: readonly ComposerContextReference[],
  instance: string,
  title: string,
  tool?: string,
) {
  const next = {
    providerId: CONNECTOR_MENTION,
    resourceId: connectorResourceId(instance, tool),
    title,
  };
  const index = references.findIndex(
    (ref) => connectorTarget(ref)?.instance === instance,
  );
  if (index < 0) return [...references, next];
  return references.map((ref, i) => (i === index ? next : ref));
}

export function connectorTarget(ref: ComposerContextReference) {
  return ref.providerId === CONNECTOR_MENTION
    ? readConnectorResource(ref.resourceId)
    : undefined;
}
