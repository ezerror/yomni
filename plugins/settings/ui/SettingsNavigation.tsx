import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarFooter,
  AnimatedSidebarGroup,
  AnimatedSidebarItem,
  ReorderableSidebarGroups,
  SidebarNameEditor,
} from "@yomni/ui/animated-sidebar";
import { Button, Select, StudioSearch } from "@yomni/ui/primitives";
import { ArrowLeft, Plus } from "@yomni/ui/icons";
import { YomniLogo } from "@yomni/ui/yomni-logo";
import { Menu } from "@yomni/ui/menu";
import { UiProvider } from "@yomni/ui/provider";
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
    application: "Application",
    models: "Agents",
    plugins: "Extensions",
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
    application: "应用",
    models: "智能体",
    plugins: "扩展",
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
  drawer,
  drawerReturnFocus,
  setDrawer,
  organize,
  projectActions,
  onBack,
}: {
  drawer: boolean;
  drawerReturnFocus: import("react").RefObject<HTMLElement | null>;
  setDrawer(open: boolean): void;
  organize: number;
  entries: readonly SettingsNavigationItem[];
  section: string;
  locale: string;
  onSelect(section: string): void;
  ready?: boolean;
  projectActions?: ReactNode;
  onBack?: (() => void) | undefined;
}) {
  const zh = locale.startsWith("zh");
  const labels = messages[locale.startsWith("zh") ? "zh" : "en"];
  const { layout, save } = useSettingsNavigation(entries, ready);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [name, setName] = useState("");
  const [arrange, show] = useState(false);
  const [query, setQuery] = useState("");
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (organize) show(true);
  }, [organize]);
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
  const navigation = (
    <AnimatedSidebar className="settings-nav" aria-label={labels.settings}>
      <div className="settings-nav-header">
        {onBack && (
          <button type="button" className="studio-return" onClick={onBack}>
            <ArrowLeft size={16} />
            {zh ? "返回工作台" : "Back to workspace"}
          </button>
        )}
        <div className="settings-nav-title">{labels.settings}</div>
        <StudioSearch
          label={labels.search}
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
      {projectActions}
      <AnimatedSidebarFooter className="settings-nav-footer">
        <YomniLogo width={23} height={23} />
        <b>Yomni</b>

        <Tooltip
          content={labels.organize}
          open={openMenu === "navigation" || !!editor ? false : undefined}
        >
          <span>
            <Menu
              triggerRef={createButton}
              label={labels.organize}
              size="compact"
              popupAlign="end"
              onOpenChange={(open) => setOpenMenu(open ? "navigation" : null)}
              items={[
                {
                  label: labels.create,
                  icon: Plus,
                  onSelect: () => openName("create"),
                },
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
  );
  return (
    <>
      {drawer ? (
        <Dialog
          title={labels.settings}
          open
          onOpenChange={setDrawer}
          className="atlas-navigation-drawer"
          returnFocusRef={drawerReturnFocus}
          onEscapeKeyDown={(event) => {
            if (query) {
              event.preventDefault();
              setQuery("");
            }
          }}
        >
          <UiProvider className="desktop-settings-ui yomni-settings-codex" inheritTheme>
            {navigation}
          </UiProvider>
        </Dialog>
      ) : (
        navigation
      )}
      <Dialog
        open={arrange}
        title={labels.organize}
        onOpenChange={show}
        footer={
          <>
            <Button
              variant="quiet"
              onClick={() => {
                show(false);
                setEditor({ kind: "reset" });
              }}
            >
              {labels.reset}
            </Button>
            <Button
              onClick={() => {
                show(false);
                openName("create");
              }}
            >
              {labels.create}
            </Button>
          </>
        }
      >
        {groups.map((group) => (
          <details key={group.id} className="atlas-organize">
            <summary>
              {group.label} · {group.items.length}
            </summary>
            {group.items.map((item) => (
              <div key={item.id}>
                <span>{item.label}</span>
                <Select
                  label={item.label}
                  width="compact"
                  value={group.id}
                  options={groups.map((g) => ({ value: g.id, label: g.label }))}
                  onValueChange={(to) =>
                    save(moveSettingsNavigation(layout, item.id, to))
                  }
                />
              </div>
            ))}
          </details>
        ))}
      </Dialog>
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
