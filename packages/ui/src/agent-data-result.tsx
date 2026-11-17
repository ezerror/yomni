"use client";

export function AgentDataResult({ value }: { value: unknown; zh: boolean }) {
  return (
    <pre className="yomni-result-text-block yomni-result-json">
      {JSON.stringify(value ?? null, null, 2)}
    </pre>
  );
}
