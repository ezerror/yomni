import { useState, type ReactNode } from "react";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  ReorderableSidebarGroups,
} from "@anypal/ui/animated-sidebar";
import { Button, Input } from "@anypal/ui/primitives";
import { Menu } from "@anypal/ui/menu";
import { Dialog } from "@anypal/ui/dialog";
import { Tooltip } from "@anypal/ui/tooltip";
import { useSettingsNavigation } from "./use-settings-navigation";
import {
  APPLICATION_GROUP,
  MODELS_GROUP,
  PLUGINS_GROUP,
  OTHER_GROUP,
  isDefaultSettingsGroup,
  moveSettingsNavigation,
  removeSettingsNavigationGroup,
  type SettingsNavigationEntry,
} from "./settings-navigation-layout";

export interface SettingsNavigationItem extends SettingsNavigationEntry {
  label: string;
  icon: ReactNode;
}
const messages = {
  en: {
    settings: "Settings",
    application: "General settings",
    models: "Models and connections",
    plugins: "Plugins and execution",
    other: "Other settings",
    organize: "Organize settings",
    create: "New category",
    rename: "Rename category",
    remove: "Delete category",
    reset: "Restore default layout",
    resetNotice:
      "Restore the default categories and order? Your settings values will stay the same.",
    removeNotice: "Pages in this category will move to Other settings.",
    name: "Category name",
    save: "Save",
    cancel: "Cancel",
    actions: "Category actions",
  },
  zh: {
    settings: "设置",
    application: "通用设置",
    models: "模型与连接",
    plugins: "插件与运行",
    other: "其他设置",
    organize: "整理设置",
    create: "新建分类",
    rename: "重命名分类",
    remove: "删除分类",
    reset: "恢复默认布局",
    resetNotice: "恢复默认分类和顺序？已保存的设置值保持不变。",
    removeNotice: "此分类中的页面将移至“其他设置”。",
    name: "分类名称",
    save: "保存",
    cancel: "取消",
    actions: "分类操作",
  },
};
type Editor =
  | { kind: "create" | "rename"; groupId?: string }
  | { kind: "reset" | "remove"; groupId?: string };

export function SettingsNavigation({
  entries,
  section,
  locale,
  onSelect,
}: {
  entries: readonly SettingsNavigationItem[];
  section: string;
  locale: string;
  onSelect(section: string): void;
}) {
  const labels = messages[locale.startsWith("zh") ? "zh" : "en"];
  const { layout, save } = useSettingsNavigation(entries);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [name, setName] = useState("");
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const groups = layout.groups.map((group) => ({
    id: group.id,
    label:
      group.id === APPLICATION_GROUP
        ? labels.application
        : group.id === MODELS_GROUP
          ? labels.models
          : group.id === PLUGINS_GROUP
            ? labels.plugins
            : group.id === OTHER_GROUP
              ? labels.other
              : (group.name ?? ""),
    items: group.items.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
  }));
  const openName = (kind: "create" | "rename", groupId?: string) => {
    setName(layout.groups.find((group) => group.id === groupId)?.name ?? "");
    setEditor({ kind, ...(groupId ? { groupId } : {}) });
  };
  const commit = () => {
    if (!editor) return;
    if (editor.kind === "reset") save(null);
    else if (editor.kind === "remove")
      save(removeSettingsNavigationGroup(layout, editor.groupId!));
    else {
      if (!name.trim()) return;
      save({
        groups:
          editor.kind === "create"
            ? [
                ...layout.groups,
                {
                  id: `custom:${crypto.randomUUID()}`,
                  name: name.trim(),
                  items: [],
                },
              ]
            : layout.groups.map((group) =>
                group.id === editor.groupId
                  ? { ...group, name: name.trim() }
                  : group,
              ),
      });
    }
    setEditor(null);
  };
  const naming = editor?.kind === "create" || editor?.kind === "rename";
  return (
    <>
      <AnimatedSidebar className="settings-nav" aria-label={labels.settings}>
        <AnimatedSidebarContent>
          <div className="settings-nav-heading">
            <div className="settings-nav-title">{labels.settings}</div>
            <Tooltip
              content={labels.organize}
              open={openMenu === "navigation" || !!editor ? false : undefined}
            >
              <span>
                <Menu
                  onOpenChange={(open) =>
                    setOpenMenu(open ? "navigation" : null)
                  }
                  label={labels.organize}
                  size="compact"
                  popupAlign="end"
                  items={[
                    {
                      label: labels.create,
                      onSelect: () => openName("create"),
                    },
                    {
                      label: labels.reset,
                      separatorBefore: true,
                      onSelect: () => setEditor({ kind: "reset" }),
                    },
                  ]}
                />
              </span>
            </Tooltip>
          </div>
          <ReorderableSidebarGroups
            groups={groups}
            activeId={entries.find((entry) => entry.section === section)?.id}
            onSelect={(id) => {
              const entry = byId.get(id);
              if (entry) onSelect(entry.section);
            }}
            onMove={(id, group, before) =>
              save(moveSettingsNavigation(layout, id, group, before))
            }
            groupActions={(group) =>
              isDefaultSettingsGroup(group.id) ? null : (
                <Tooltip
                  content={labels.actions}
                  open={openMenu === group.id || !!editor ? false : undefined}
                >
                  <span>
                    <Menu
                      onOpenChange={(open) =>
                        setOpenMenu(open ? group.id : null)
                      }
                      label={`${labels.actions}: ${group.label}`}
                      size="compact"
                      items={[
                        {
                          label: labels.rename,
                          onSelect: () => openName("rename", group.id),
                        },
                        {
                          label: labels.remove,
                          onSelect: () =>
                            setEditor({ kind: "remove", groupId: group.id }),
                        },
                      ]}
                    />
                  </span>
                </Tooltip>
              )
            }
          />
        </AnimatedSidebarContent>
      </AnimatedSidebar>
      <Dialog
        open={!!editor}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        size="compact"
        title={
          editor
            ? labels[editor.kind === "remove" ? "remove" : editor.kind]
            : labels.create
        }
        footer={
          <>
            <Button variant="quiet" onClick={() => setEditor(null)}>
              {labels.cancel}
            </Button>
            <Button disabled={naming && !name.trim()} onClick={commit}>
              {editor?.kind === "reset"
                ? labels.reset
                : editor?.kind === "remove"
                  ? labels.remove
                  : labels.save}
            </Button>
          </>
        }
      >
        {naming ? (
          <>
            <Input
              label={labels.name}
              value={name}
              onChange={setName}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  commit();
                }
              }}
            />
          </>
        ) : (
          <p>
            {editor?.kind === "reset"
              ? labels.resetNotice
              : labels.removeNotice}
          </p>
        )}
      </Dialog>
    </>
  );
}
