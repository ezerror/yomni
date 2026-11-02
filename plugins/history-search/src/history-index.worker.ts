import { parentPort, workerData } from "node:worker_threads";
import { HistoryIndexRepository } from "./history-index-repository";
const repository = new HistoryIndexRepository(workerData.databasePath);
parentPort!.on(
  "message",
  ({ id, method, args }: { id: number; method: string; args: unknown[] }) => {
    try {
      if (!["update", "remove", "prune", "search", "close"].includes(method))
        throw new Error("Unknown history index operation");
      const result = (
        repository as unknown as Record<string, (...args: unknown[]) => unknown>
      )[method]!.apply(repository, args);
      parentPort!.postMessage({ id, result });
      if (method === "close") parentPort!.close();
    } catch (error) {
      parentPort!.postMessage({
        id,
        error: error instanceof Error ? error.message : "History index failed",
      });
    }
  },
);
