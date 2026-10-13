import { useState } from "react";
import {
  Button,
  CatalogCard,
  CardGrid,
  CollectionToolbar,
  Dialog,
  Input,
  useUi,
} from "@modera/ui";
import { Compass, Folder, Search } from "@modera/ui/icons";

export default function CollectionPreview() {
  const en = useUi().locale === "en";
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [opened, setOpened] = useState("");
  const [installed, setInstalled] = useState<string[]>([]);
  const items = [
    {
      id: "web",
      name: en ? "Browser" : "浏览器",
      description: en
        ? "Read web pages and capture screenshots."
        : "浏览网页、读取内容和截图。",
      icon: Compass,
    },
    {
      id: "files",
      name: en ? "File manager" : "文件管理器",
      description: en
        ? "Browse, preview and edit project files."
        : "在侧栏浏览、预览和编辑项目文件。",
      icon: Folder,
    },
  ];
  return (
    <div>
      <CollectionToolbar
        search={
          <Input
            label={en ? "Search" : "搜索"}
            hideLabel
            placeholder={en ? "Search capabilities" : "搜索能力"}
            leftIcon={<Search size={16} />}
            value={query}
            onChange={setQuery}
          />
        }
        filters={
          <>
            {["all", "files"].map((value) => (
              <Button
                key={value}
                variant={filter === value ? "primary" : "quiet"}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {value === "all"
                  ? en
                    ? "All"
                    : "全部"
                  : en
                    ? "Files"
                    : "文件"}
              </Button>
            ))}
          </>
        }
      />
      <CardGrid>
        {items
          .filter(
            (item) =>
              (filter === "all" || item.id === filter) &&
              item.name.toLowerCase().includes(query.toLowerCase()),
          )
          .map((item) => (
            <CatalogCard
              key={item.id}
              title={item.name}
              description={item.description}
              icon={<item.icon size={22} />}
              metadata={en ? "Workspace" : "工作区"}
              onOpen={() => setOpened(item.name)}
              action={
                <Button
                  variant={installed.includes(item.id) ? "quiet" : "primary"}
                  onClick={() =>
                    setInstalled((current) =>
                      current.includes(item.id)
                        ? current.filter((id) => id !== item.id)
                        : [...current, item.id],
                    )
                  }
                >
                  {installed.includes(item.id)
                    ? en
                      ? "Installed"
                      : "已安装"
                    : en
                      ? "Install"
                      : "安装"}
                </Button>
              }
            />
          ))}
      </CardGrid>
      <Dialog
        open={!!opened}
        onOpenChange={(open) => {
          if (!open) setOpened("");
        }}
        title={opened}
      >
        {en
          ? "The parent controls detail content and actions."
          : "详情内容和操作由使用组件的页面决定。"}
      </Dialog>
    </div>
  );
}
