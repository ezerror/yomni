import { useState } from "react";
import { Message, Composer } from "@modera/ui/agent";
export default function Example() {
  const [draft, setDraft] = useState(""),
    [sent, setSent] = useState("帮我整理一下搜索结果。");
  return (
    <div className="demo-stack">
      <Message role="user" label="你">
        {sent}
      </Message>
      <Message role="assistant" label="Assistant">
        <p>可以。重要结论放在前面，来源和过程按需展开。</p>
      </Message>
      <Composer
        label="消息"
        value={draft}
        onValueChange={setDraft}
        placeholder="写下你的想法…"
        onSubmit={(text) => {
          setSent(text);
          setDraft("");
        }}
      />
    </div>
  );
}
