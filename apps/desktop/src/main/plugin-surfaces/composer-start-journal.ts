import { z } from "zod";
import { readJson, writeJson } from "../infrastructure/atomic-json";

const scopeSchema = z
  .object({
    owner: z.string().min(1).max(200),
    projectId: z.string().min(1).max(200),
    workbenchId: z.string().min(1).max(200),
    workspaceKey: z.string().min(1).max(200),
    draftId: z.string().uuid(),
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
const receiptSchema = z
  .object({
    sessionId: z.string().uuid(),
    runId: z.string().uuid(),
    messageId: z.string().min(1).max(200),
  })
  .strict();
const recordSchema = z
  .object({ scope: scopeSchema, receipt: receiptSchema.optional() })
  .strict();
const identity = (scope: z.infer<typeof scopeSchema>) =>
  JSON.stringify([
    scope.owner,
    scope.projectId,
    scope.workbenchId,
    scope.workspaceKey,
    scope.draftId,
  ]);
const recordsSchema = z
  .array(recordSchema)
  .max(5000)
  .refine(
    (records) =>
      new Set(records.map((record) => identity(record.scope))).size ===
      records.length,
    "Duplicate composer startup identity",
  );
export type ComposerStartScope = z.infer<typeof scopeSchema>;
export type ComposerStartReceipt = z.infer<typeof receiptSchema>;
export type ComposerDraftStartGuard = (
  event: Electron.IpcMainInvokeEvent,
  binding: unknown,
  projectId: string,
  workbenchId: string | undefined,
  execute: () => Promise<{ sessionId: string; runId: string }>,
) => Promise<ComposerStartReceipt>;

/** Claims survive errors/restarts. A missing receipt never authorizes another paid execution. */
export class ComposerStartJournal {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly path: string) {}
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => {});
    return result;
  }
  async lookup(
    input: ComposerStartScope,
  ): Promise<{ revision: number; receipt?: ComposerStartReceipt } | undefined> {
    const scope = scopeSchema.parse(input);
    return this.serial(async () => {
      const records = recordsSchema.parse(await readJson(this.path, []));
      const record = records.find(
        (record) => identity(record.scope) === identity(scope),
      );
      return record
        ? {
            revision: record.scope.revision,
            ...(record.receipt ? { receipt: record.receipt } : {}),
          }
        : undefined;
    });
  }
  async start(
    input: ComposerStartScope,
    validate: () => Promise<void>,
    execute: () => Promise<ComposerStartReceipt>,
  ): Promise<ComposerStartReceipt> {
    const scope = scopeSchema.parse(input);
    await validate();
    await this.serial(async () => {
      const records = recordsSchema.parse(await readJson(this.path, []));
      if (records.some((record) => identity(record.scope) === identity(scope)))
        throw new Error(
          "Draft startup already claimed; recover the existing result without resending",
        );
      await writeJson(this.path, recordsSchema.parse([...records, { scope }]));
    });
    await validate();
    const receipt = receiptSchema.parse(await execute());
    await this.serial(async () => {
      const records = recordsSchema.parse(await readJson(this.path, []));
      const record = records.find(
        (record) => identity(record.scope) === identity(scope),
      );
      if (!record || record.scope.revision !== scope.revision || record.receipt)
        throw new Error("Draft startup record changed; do not resend");
      record.receipt = receipt;
      await writeJson(this.path, records);
    });
    return receipt;
  }
}
