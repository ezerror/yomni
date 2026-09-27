import type {
  PluginUiContribution,
  PluginUiNode,
  ToolContext,
} from "@modera/plugin-sdk";

export function databaseUi(
  read: (input: unknown, context: ToolContext) => Promise<unknown>,
): PluginUiContribution[] {
  const views = new Map<
    string,
    { path: string; result: any; error?: string }
  >();
  return [
    {
      id: "modera.database.panel",
      slot: "panel",
      launcher: {
        title: "数据库 / Database",
        description: "查看数据库结构并查询数据",
        icon: "box",
      },
      requiredPermissions: ["workspace.read"],
      actions: ["open", "query", "refresh"],
      async act(action, context) {
        const key = context.sessionId;
        const old = views.get(key);
        const path = action.id === "open" ? action.value?.trim() : old?.path;
        if (!path)
          throw new Error("Select a project-relative SQLite database first");
        try {
          const result = await read(
            {
              action: action.id === "query" ? "query" : "schema",
              path,
              ...(action.id === "query" ? { sql: action.value } : {}),
              limit: 50,
            },
            context,
          );
          if (views.size >= 64 && !views.has(key))
            views.delete(views.keys().next().value!);
          views.set(key, { path, result });
        } catch (error) {
          views.set(key, { path, result: old?.result, error: String(error) });
        }
      },
      async render(request, context) {
        const zh = request.locale.startsWith("zh");
        const view = views.get(context.sessionId);
        const children: PluginUiNode[] = [
          {
            type: "form",
            label: zh ? "打开数据库" : "Open database",
            placeholder: zh
              ? "项目内路径，例如 data/app.sqlite"
              : "Project path, e.g. data/app.sqlite",
            action: "open",
            maxLength: 2000,
          },
        ];
        if (view) {
          children.push(
            { type: "text", text: view.path.slice(0, 190) },
            {
              type: "button",
              action: "refresh",
              label: zh ? "查看结构" : "Show schema",
            },
            {
              type: "form",
              action: "query",
              label: zh ? "只读查询" : "Read-only query",
              placeholder: "SELECT * FROM ... LIMIT 50",
              maxLength: 4000,
            },
          );
          if (view.error)
            children.push({
              type: "document",
              text: view.error.slice(0, 4000),
              label: zh ? "查询失败" : "Query failed",
            });
          const result = view.result;
          if (Array.isArray(result?.columns) && result.columns.length) {
            const columns = result.columns.slice(0, 20);
            children.push({
              type: "table",
              columns,
              rows: (result.rows ?? [])
                .slice(0, 50)
                .map((row: Record<string, unknown>) =>
                  columns.map((column: string) =>
                    (row[column] === null
                      ? "NULL"
                      : typeof row[column] === "object"
                        ? JSON.stringify(row[column])
                        : String(row[column] ?? "")
                    ).slice(0, 2000),
                  ),
                ),
            });
            if (result.truncated || result.columns.length > 20)
              children.push({
                type: "text",
                text: zh
                  ? "结果已截断，请缩小查询范围。"
                  : "Results truncated; narrow the query.",
              });
          }
        }
        return {
          title: zh ? "数据库" : "Database",
          scroll: true,
          width: "wide",
          children,
        };
      },
    },
  ];
}
