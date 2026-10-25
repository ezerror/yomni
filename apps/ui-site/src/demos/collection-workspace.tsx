import { useState } from "react";
import {
  Button,
  Checkbox,
  CollectionPagination,
  CollectionState,
  CollectionTable,
  CollectionToolbar,
  CollectionWorkspace,
  Input,
  UiProvider,
} from "@anypal/ui";

export default function CollectionWorkspaceDemo() {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const items = [
    { id: "1", name: "工作资料", detail: "产品与开发参考" },
    { id: "2", name: "阅读清单", detail: "待整理的文档" },
  ].filter((item) => item.name.includes(query));
  return (
    <UiProvider density="compact">
      <CollectionWorkspace
        label="资料管理"
        toolbar={
          <CollectionToolbar
            layout="inline"
            search={
              <Input
                label="搜索资料"
                hideLabel
                value={query}
                onChange={setQuery}
                placeholder="搜索资料"
              />
            }
          />
        }
        selection={
          selected.length ? (
            <>
              <span>已选择 {selected.length} 项</span>
              <Button
                size="small"
                variant="quiet"
                onClick={() => setSelected([])}
              >
                取消选择
              </Button>
            </>
          ) : undefined
        }
        footer={
          <CollectionPagination
            page={0}
            pageSize={50}
            total={items.length}
            onPageChange={() => {}}
          />
        }
      >
        {items.length ? (
          <CollectionTable
            label="资料"
            items={items}
            rowKey={(item) => item.id}
            columns={[
              {
                key: "select",
                header: "选择",
                width: 50,
                render: (item) => (
                  <Checkbox
                    label={`选择${item.name}`}
                    checked={selected.includes(item.id)}
                    onCheckedChange={(checked) =>
                      setSelected((current) =>
                        checked
                          ? [...current, item.id]
                          : current.filter((id) => id !== item.id),
                      )
                    }
                  />
                ),
              },
              {
                key: "name",
                header: "名称",
                render: (item) => (
                  <>
                    <strong>{item.name}</strong>
                    <small>{item.detail}</small>
                  </>
                ),
              },
            ]}
          />
        ) : (
          <CollectionState
            title="没有匹配记录"
            action={
              <Button size="small" onClick={() => setQuery("")}>
                清除搜索
              </Button>
            }
          />
        )}
      </CollectionWorkspace>
    </UiProvider>
  );
}
