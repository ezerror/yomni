import { expect, it } from "vitest";
import { StdioRpc } from "../apps/desktop/src/main/connections/transport/stdio-rpc";

const fixture =
  'process.stdout.write(JSON.stringify({method:"item/completed",params:{item:{type:"imageGeneration",result:"a".repeat(9000000)}}})+"\\n");setTimeout(()=>{},10000);';
it("accepts bounded large Codex image notifications while preserving the default CLI limit", async () => {
  for (const maxResponseChars of [undefined, 36_000_000]) {
    const rpc = new StdioRpc(
      process.execPath,
      ["-e", fixture],
      false,
      maxResponseChars ? { maxResponseChars } : {},
    );
    try {
      const message = await new Promise<{
        method?: string;
        params?: Record<string, any>;
      }>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Fixture CLI did not respond")),
          5000,
        );
        rpc.subscribe((event) => {
          clearTimeout(timer);
          resolve(event);
        });
      });
      if (maxResponseChars) {
        expect(message.method).toBe("item/completed");
        expect(message.params?.item.result).toHaveLength(9_000_000);
      } else {
        expect(message.method).toBe("connection/closed");
        expect(message.params?.message).toContain("exceeds limit");
      }
    } finally {
      rpc.close();
      await rpc.waitForExit();
    }
  }
}, 15000);
