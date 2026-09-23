import { useState } from "react";
import { Button, IconButton, Menu, Tooltip } from "@modera/ui";
import { Info } from "lucide-react";
export default function Example() {
  const [result, setResult] = useState("尚未操作");
  return (
    <div className="demo-row">
      <Menu
        label="连接操作"
        trigger={<Button>更多操作</Button>}
        items={[
          {
            id: "rename",
            label: "重命名",
            onSelect: () => setResult("已选择重命名"),
          },
          {
            id: "duplicate",
            label: "复制连接",
            onSelect: () => setResult("已复制演示连接"),
          },
          {
            id: "unavailable",
            label: "导出（不可用）",
            disabled: true,
            onSelect: () => {},
          },
          {
            id: "delete",
            label: "移除连接",
            danger: true,
            onSelect: () => setResult("已移除演示连接"),
          },
        ]}
      />
      <Tooltip label="这里只操作演示数据。">
        <IconButton variant="ghost" aria-label="说明">
          <Info size={16} />
        </IconButton>
      </Tooltip>
      <span role="status" className="mu-hint">
        {result}
      </span>
    </div>
  );
}
