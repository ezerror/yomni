import { app, type JumpListCategory, type JumpListItem } from "electron";
import type { NativeJumpListGroup } from "@anypal/contracts/platform-window";

/** Native categories only. The contributing frontend owns labels and launch data. */
export class NativeJumpList {
  private customCategoriesDenied = false;

  set(groups: readonly NativeJumpListGroup[]): boolean {
    const tasks: JumpListItem[] = [];
    const custom: JumpListCategory[] = [];
    for (const group of groups) {
      const items: JumpListItem[] = group.items.map((item) => ({
        type: "task",
        title: item.title,
        description: item.description ?? item.title,
        args: item.args,
        program: process.execPath,
        iconPath: process.execPath,
        iconIndex: 0,
      }));
      if (group.type === "tasks") tasks.push(...items);
      else custom.push({ type: "custom", name: group.title, items });
    }
    const standard: JumpListCategory[] = tasks.length
      ? [{ type: "tasks", items: tasks }]
      : [];
    const result = app.setJumpList([
      ...(this.customCategoriesDenied ? [] : custom),
      ...standard,
    ]);
    if (result === "customCategoryAccessDeniedError") {
      this.customCategoriesDenied = true;
      app.setJumpList(standard);
      return false;
    }
    return result === "ok" && !(this.customCategoriesDenied && custom.length);
  }

  clear(): void {
    app.setJumpList(null);
  }
}
