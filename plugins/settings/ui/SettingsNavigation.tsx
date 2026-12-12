import { useRef, useState, type ReactNode } from "react";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarFooter,
  AnimatedSidebarGroup,
  AnimatedSidebarItem,
  ReorderableSidebarGroups,
  SidebarNameEditor,
} from "@yomni/ui/animated-sidebar";
import { Button, Input } from "@yomni/ui/primitives";
import { Plus, Search } from "@yomni/ui/icons";
import { Menu } from "@yomni/ui/menu";
import { Dialog } from "@yomni/ui/dialog";
import { Tooltip } from "@yomni/ui/tooltip";
import { useSettingsNavigation } from "./use-settings-navigation";
import {
  APPLICATION_GROUP,
  MODELS_GROUP,
  PLUGINS_GROUP,
  OTHER_GROUP,
  UNGROUPED,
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
    search: "Search settings",
    empty: "No matching settings",
    application: "Personal",
    models: "Connections",
    plugins: "Integrations",
    other: "Plugin provided",
    organize: "Organize settings",
    create: "New category",
    rename: "Rename category",
    remove: "Delete category",
    reset: "Restore default layout",
    resetNotice:
      "Restore the default categories and order? Your settings values will stay the same.",
    removeNotice:
      "Only the category is removed. Its settings pages remain available in Plugin provided or without a category.",
    name: "Category name",
    save: "Save",
    cancel: "Cancel",
    actions: "Category actions",
  },
  zh: {
    settings: "设置",
    search: "搜索设置",
    empty: "没有匹配的设置",
    application: "个人",
    models: "连接",
    plugins: "集成",
    other: "插件提供",
    organize: "整理设置",
    create: "新建分类",
    rename: "重命名分类",
    remove: "删除分类",
    reset: "恢复默认布局",
    resetNotice: "恢复默认分类和顺序？已保存的设置值保持不变。",
    removeNotice: "仅删除分类，其中的设置页会保留在“插件提供”或无分类列表中。",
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
  ready = true,
}: {
  entries: readonly SettingsNavigationItem[];
  section: string;
  locale: string;
  onSelect(section: string): void;
  ready?: boolean;
}) {
  const labels = messages[locale.startsWith("zh") ? "zh" : "en"];
  const { layout, save } = useSettingsNavigation(entries, ready);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const groups = layout.groups
    .map((group) => ({
      id: group.id,
      label:
        group.name ??
        (group.id === APPLICATION_GROUP
          ? labels.application
          : group.id === MODELS_GROUP
            ? labels.models
            : group.id === PLUGINS_GROUP
              ? labels.plugins
              : group.id === OTHER_GROUP
                ? labels.other
                : ""),
      items: group.items.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
    }))
    .filter(
      (group) =>
        ![OTHER_GROUP, UNGROUPED].includes(group.id) || group.items.length > 0,
    );
  const openName = (kind: "create" | "rename", groupId?: string) => {
    setName(groups.find((group) => group.id === groupId)?.label ?? "");
    setEditor({ kind, ...(groupId ? { groupId } : {}) });
  };
  const closeEditor = (groupId = editor?.groupId) => {
    setEditor(null);
    requestAnimationFrame(() => {
      const group = Array.from(
        createButton.current
          ?.closest("aside")
          ?.querySelectorAll<HTMLElement>("[data-sidebar-group]") ?? [],
      ).find((node) => node.dataset.sidebarGroup === groupId);
      (
        group?.querySelector<HTMLButtonElement>(
          ".yomni-animated-sidebar-group-actions button",
        ) ?? createButton.current
      )?.focus({ preventScroll: true });
    });
  };
  const commit = () => {
    if (!editor) return;
    let groupId = editor.groupId;
    if (editor.kind === "reset") save(null);
    else if (editor.kind === "remove")
      save(removeSettingsNavigationGroup(layout, editor.groupId!));
    else {
      if (!name.trim()) return;
      if (editor.kind === "create") groupId = `custom:${crypto.randomUUID()}`;
      save({
        groups:
          editor.kind === "create"
            ? [
                ...layout.groups,
                {
                  id: groupId!,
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
    closeEditor(groupId);
  };
  const naming = editor?.kind === "create" || editor?.kind === "rename";
  const term = query.trim().toLowerCase();
  const matches = term
    ? groups.flatMap((group) =>
        group.items.filter((entry) =>
          [entry.label, group.label].some((value) =>
            value.toLowerCase().includes(term),
          ),
        ),
      )
    : [];
  const openMatch = (entry: SettingsNavigationItem) => {
    setQuery("");
    onSelect(entry.section);
  };
  return (
    <>
      <AnimatedSidebar className="settings-nav" aria-label={labels.settings}>
        <div className="settings-nav-header">
          <div className="settings-nav-title">{labels.settings}</div>
          <Input
            type="search"
            label={labels.search}
            hideLabel
            placeholder={labels.search}
            leftIcon={<Search size={14} />}
            value={query}
            onChange={setQuery}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
              if (event.key === "Enter" && matches[0]) {
                event.preventDefault();
                openMatch(matches[0]);
              }
            }}
          />
        </div>
        <AnimatedSidebarContent>
          {term && !naming ? (
            matches.length ? (
              matches.map((entry) => (
                <AnimatedSidebarItem
                  key={entry.id}
                  active={section === entry.section}
                  icon={entry.icon}
                  onClick={() => openMatch(entry)}
                >
                  {entry.label}
                </AnimatedSidebarItem>
              ))
            ) : (
              <p role="status" className="settings-nav-empty">
                {labels.empty}
              </p>
            )
          ) : (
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
              groupLabel={(group) =>
                editor?.kind === "rename" && editor.groupId === group.id ? (
                  <SidebarNameEditor
                    label={labels.name}
                    value={name}
                    onChange={setName}
                    onSubmit={commit}
                    onCancel={() => closeEditor()}
                  />
                ) : (
                  group.label
                )
              }
              groupActions={(group) =>
                group.id === UNGROUPED ||
                (editor?.kind === "rename" &&
                  editor.groupId === group.id) ? null : (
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
          )}
          {editor?.kind === "create" && (
            <AnimatedSidebarGroup
              label={labels.create}
              labelContent={
                <SidebarNameEditor
                  label={labels.name}
                  value={name}
                  onChange={setName}
                  onSubmit={commit}
                  onCancel={() => closeEditor()}
                />
              }
            >
              {null}
            </AnimatedSidebarGroup>
          )}
        </AnimatedSidebarContent>
        <AnimatedSidebarFooter className="settings-nav-footer">
          <Button
            ref={createButton}
            variant="quiet"
            size="small"
            className="settings-nav-create"
            onClick={() => openName("create")}
          >
            <Plus size={14} aria-hidden />
            {labels.create}
          </Button>
          <Tooltip
            content={labels.organize}
            open={openMenu === "navigation" || !!editor ? false : undefined}
          >
            <span>
              <Menu
                label={labels.organize}
                size="compact"
                popupAlign="end"
                onOpenChange={(open) => setOpenMenu(open ? "navigation" : null)}
                items={[
                  {
                    label: labels.reset,
                    onSelect: () => setEditor({ kind: "reset" }),
                  },
                ]}
              />
            </span>
          </Tooltip>
        </AnimatedSidebarFooter>
      </AnimatedSidebar>
      <Dialog
        open={!!editor && !naming}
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
            <Button onClick={commit}>
              {editor?.kind === "reset"
                ? labels.reset
                : editor?.kind === "remove"
                  ? labels.remove
                  : labels.save}
            </Button>
          </>
        }
      >
        {!naming && (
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
