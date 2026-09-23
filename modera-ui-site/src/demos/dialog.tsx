import { useState } from "react";
import { Button, Dialog, TextField } from "@modera/ui";
export default function Example() {
  const [open, setOpen] = useState(false),
    [name, setName] = useState("工作连接");
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="重命名连接"
      description="只更改显示名称，不影响服务配置。"
      trigger={<Button>打开弹窗</Button>}
      footer={
        <>
          <Button onClick={() => setOpen(false)}>取消</Button>
          <Button
            variant="primary"
            disabled={!name.trim()}
            onClick={() => setOpen(false)}
          >
            完成
          </Button>
        </>
      }
    >
      <TextField
        autoFocus
        label="连接名称"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
    </Dialog>
  );
}
