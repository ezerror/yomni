import type {
  PluginContext,
  PluginService,
  PluginServiceMethod,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type {
  SkillMetadata,
  SkillResourcePage,
  SkillResourceTree,
  SkillSourceRequest,
  SkillExecutionContext,
} from "@yomni/contracts/skills";
import {
  SKILL_SOURCE_CONTRACT,
  SKILL_VALIDATION_CONTRACT,
} from "@yomni/contracts/skills";
import { isDeepStrictEqual } from "node:util";
import { assertServiceCallPermissions } from "./service-authority";

export interface SkillSourceEntry extends SkillMetadata {
  read(
    context: ServiceCallContext,
    execution?: SkillExecutionContext,
  ): Promise<string>;
  validate?(
    context: ServiceCallContext,
    execution?: SkillExecutionContext,
  ): Promise<boolean>;
  resources?(
    context: ServiceCallContext,
    execution?: SkillExecutionContext,
  ): Promise<SkillResourceTree>;
  resource?(
    path: string,
    offset: number,
    context: ServiceCallContext,
    execution?: SkillExecutionContext,
  ): Promise<SkillResourcePage>;
}
/** Creates a normal clone service. Only this provider retains the lazy callbacks. */
export function createSkillSource(
  host: PluginContext,
  entries: readonly SkillSourceEntry[],
  revision: string,
): PluginService {
  if (!revision || revision.length > 200)
    throw new Error("Publish a nonempty skill source revision");
  const skills = new Map<string, SkillSourceEntry>();
  for (const entry of entries) {
    if (
      !entry.id.startsWith(`${host.pluginId}.`) ||
      skills.has(entry.id) ||
      !entry.invocationId ||
      !entry.name ||
      !entry.description
    )
      throw new Error("Publish unique plugin-owned skill metadata");
    skills.set(entry.id, entry);
  }
  const metadata = structuredClone(
    entries.map(
      ({
        read: _read,
        validate: _validate,
        resources: _resources,
        resource: _resource,
        ...value
      }) => value,
    ),
  );
  const declared = host.catalog
    ?.list()
    .find((row) => row.manifest.id === host.pluginId)?.manifest.skills;
  if (
    declared &&
    !isDeepStrictEqual(
      metadata,
      declared.map(
        ({
          rootPath: _root,
          sourceValidation: _validation,
          invocationId,
          ...value
        }) => ({ ...value, invocationId: invocationId ?? value.id }),
      ),
    )
  )
    throw new Error(
      "Activated skill metadata differs from its public declarations",
    );
  function assert(context: ServiceCallContext) {
    host.signal.throwIfAborted();
    context.signal.throwIfAborted();
    if (!context.callerAuthority?.available())
      throw new Error("The calling plugin is no longer available");
  }
  function current(raw: unknown, context: ServiceCallContext) {
    assert(context);
    const input = raw as SkillSourceRequest;
    const entry =
      input && input.revision === revision ? skills.get(input.id) : undefined;
    if (!entry)
      throw new Error(
        "Skill source changed; refresh the skills catalog and try again",
      );
    return entry;
  }
  function execution(raw: unknown): SkillExecutionContext | undefined {
    const value = (raw as SkillSourceRequest)?.execution;
    if (value === undefined) return;
    if (
      !value ||
      typeof value !== "object" ||
      Object.keys(value).some((key) => key !== "runId") ||
      typeof value.runId !== "string" ||
      !/^[a-zA-Z0-9._:-]{1,200}$/.test(value.runId) ||
      value.runId.includes("..")
    )
      throw new Error(
        "Choose the current execution before reading its skill artifacts",
      );
    return { runId: value.runId };
  }
  const method = (call: PluginServiceMethod["call"]): PluginServiceMethod => ({
    requiredPermissions: ["yomni.storage.read"],

    call: async (input, context) => {
      assertServiceCallPermissions(context, ["yomni.storage.read"], {
        readOnly: true,
      });
      assert(context);
      const authority = context.callerAuthority!;
      return host.withCallPolicy
        ? host.withCallPolicy(
            {
              ...(authority.permissionBudget
                ? { permissionBudget: authority.permissionBudget }
                : {}),
              ...(authority.readOnly ? { readOnly: true } : {}),
            },
            () => call(input, context),
          )
        : call(input, context);
    },
  });
  async function checked<T>(
    entry: SkillSourceEntry,
    context: ServiceCallContext,
    action: () => Promise<T>,
    invoked?: SkillExecutionContext,
  ): Promise<T> {
    if (entry.validate && !(await entry.validate(context, invoked)))
      throw new Error("Skill source unavailable or stale; refresh the catalog");
    const authority = context.callerAuthority!;
    const value = await (host.withCallPolicy
      ? host.withCallPolicy(
          {
            ...(authority.permissionBudget
              ? { permissionBudget: authority.permissionBudget }
              : {}),
            ...(authority.readOnly ? { readOnly: true } : {}),
          },
          action,
        )
      : action());
    assert(context);
    if (entry.validate && !(await entry.validate(context, invoked)))
      throw new Error(
        "Skill source changed during this read; refresh the catalog",
      );
    return value;
  }
  return {
    ...SKILL_SOURCE_CONTRACT,
    methods: {
      catalog: method(async (_input, context) => {
        assert(context);
        return { revision, skills: metadata };
      }),
      validate: method(async (input, context) => {
        const entry = current(input, context);
        const valid =
          !entry.validate || (await entry.validate(context, execution(input)));
        assert(context);
        return valid;
      }),
      read: method(async (input, context) => {
        const entry = current(input, context);
        const invoked = execution(input);
        return checked(
          entry,
          context,
          () => entry.read(context, invoked),
          invoked,
        );
      }),
      resources: method(async (input, context) => {
        const entry = current(input, context);
        const invoked = execution(input);
        return checked(
          entry,
          context,
          async () =>
            entry.resources
              ? entry.resources(context, invoked)
              : { entries: [] },
          invoked,
        );
      }),
      resource: method(async (raw, context) => {
        const entry = current(raw, context),
          input = raw as SkillSourceRequest & {
            path?: unknown;
            offset?: unknown;
          };
        if (
          typeof input.path !== "string" ||
          !input.path ||
          !Number.isSafeInteger(input.offset) ||
          (input.offset as number) < 0 ||
          !entry.resource
        )
          throw new Error(
            "Choose a readable resource and a valid byte offset from this skill",
          );
        const invoked = execution(raw);
        return checked(
          entry,
          context,
          () =>
            entry.resource!(
              input.path as string,
              input.offset as number,
              context,
              invoked,
            ),
          invoked,
        );
      }),
    },
  };
}

/** Optional live validation for a local document carrying a source-validation reference. */
export function createSkillValidator(
  host: PluginContext,
  validate: (
    reference: string,
    context: ServiceCallContext,
  ) => Promise<boolean>,
): PluginService {
  return {
    ...SKILL_VALIDATION_CONTRACT,
    methods: {
      validate: {
        requiredPermissions: ["yomni.storage.read"],

        call: async (raw, context) => {
          host.signal.throwIfAborted();
          assertServiceCallPermissions(context, ["yomni.storage.read"], {
            readOnly: true,
          });
          const input = raw as { reference?: unknown };
          if (
            !input ||
            typeof input.reference !== "string" ||
            !input.reference ||
            input.reference.length > 2000
          )
            throw new Error("Choose a current skill validation reference");
          const result = await (host.withCallPolicy
            ? host.withCallPolicy(
                {
                  ...(context.callerAuthority.permissionBudget
                    ? {
                        permissionBudget:
                          context.callerAuthority.permissionBudget,
                      }
                    : {}),
                  ...(context.callerAuthority.readOnly
                    ? { readOnly: true }
                    : {}),
                },
                () => validate(input.reference as string, context),
              )
            : validate(input.reference, context));
          context.signal.throwIfAborted();
          host.signal.throwIfAborted();
          return result === true;
        },
      },
    },
  };
}

export { createDirectorySkillResources } from "./skill-source-resources";
