import type {
  ServiceCallContext,
  ServiceCallerAuthority,
} from "@anypal/contracts/plugin";

/** Check the host-issued invocation, including restrictions inherited from its actual operation. */
export function assertServiceCallPermissions(
  context: ServiceCallContext,
  permissions: readonly string[],
  options: { readonly readOnly?: boolean } = {},
): asserts context is ServiceCallContext & {
  readonly callerAuthority: ServiceCallerAuthority;
} {
  context.signal.throwIfAborted();
  const caller = context.callerAuthority;
  if (
    !caller ||
    caller.signal.aborted ||
    !caller.available() ||
    (caller.readOnly && !options.readOnly) ||
    permissions.some(
      (permission) =>
        !caller.grantedPermissions.includes(permission) ||
        (caller.permissionBudget &&
          !caller.permissionBudget.includes(permission)),
    )
  )
    throw Object.assign(
      new Error(
        "The current operation is not authorized to use this service capability",
      ),
      { code: "PERMISSION" },
    );
}
