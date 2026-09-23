import { Disclosure, TextField } from "@modera/ui";
export default function Example() {
  return (
    <Disclosure title="高级设置">
      <TextField
        label="超时时间（秒）"
        type="number"
        defaultValue={30}
        min={5}
        max={60}
        hint="详情按需展开，主设置保持简洁。"
      />
    </Disclosure>
  );
}
