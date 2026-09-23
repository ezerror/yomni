import { useState } from "react";
import { TextField, TextArea } from "@modera/ui";
export default function Example() {
  const [value, setValue] = useState("");
  return (
    <div className="demo-stack">
      <TextField
        label="连接名称"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="例如：我的工作模型"
        hint="只用于辨认这条连接。"
      />
      <TextField
        label="服务地址"
        defaultValue="not-a-url"
        error="请输入完整的 HTTPS 地址。"
      />
      <TextArea
        label="附加说明"
        placeholder="可选，保留有用的上下文。"
        rows={3}
      />
    </div>
  );
}
