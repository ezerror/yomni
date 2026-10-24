"use client";

export function AgentDataResult({ value }: { value: unknown; zh: boolean }) {
  return (
    <pre className="mu-result-text-block mu-result-json">
      {JSON.stringify(value ?? null, null, 2)}
    </pre>
  );
}
