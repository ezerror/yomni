import { useState, useRef } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { ConnectionRow } from "./connection-rows";

type ApiRow = Extract<ConnectionRow, { kind: "api" }>;
type Result = "testing" | "error" | number;

function eligible(row: ConnectionRow): row is ApiRow {
  return (
    row.kind === "api" && row.purpose === "chat" && row.enabled && row.count > 0
  );
}

export function useConnectionProbes(rows: readonly ConnectionRow[]) {
  const { models } = useApplicationServices();
  const running = useRef(new Set<string>());
  const [results, setResults] = useState<Record<string, Result>>({});
  const candidates = rows.filter(eligible);

  async function test(row: ConnectionRow, selected?: string) {
    if (!eligible(row) || running.current.has(row.key)) return;
    const { profile, key } = row;
    const model =
      selected ??
      (profile.models.includes(profile.defaultModel)
        ? profile.defaultModel
        : profile.models[0]!);
    const record = (result: Result) =>
      setResults((prev) => ({ ...prev, [key]: result }));
    running.current.add(key);
    record("testing");
    try {
      const result = await models.test({
        profileId: profile.id,
        baseUrl: profile.baseUrl,
        protocol: profile.protocol,
        purpose: "chat",
        seedModels: [],
        ...(profile.headers ? { headers: profile.headers } : {}),
        model,
      });
      record(result.elapsedMs);
    } catch {
      record("error");
    } finally {
      running.current.delete(key);
    }
  }
  return {
    results,
    busy: Object.values(results).includes("testing"),
    available: candidates.length > 0,
    eligible,
    test,
    all: () => Promise.all(candidates.map((row) => test(row))),
  };
}
