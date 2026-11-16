import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginServiceMethod,
  PluginPermissionDefinition,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  USER_ACCOUNTS_SESSION_CONTRACT,
  USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
  type UserAccountSessionSnapshot,
} from "@yomni/contracts/user-accounts";
import type {
  SecureStorageCiphertext,
  SecureStoragePlaintext,
} from "@yomni/contracts/secure-storage";
import type { ImageCodecTransformResult } from "@yomni/contracts/image-codec";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { UserAccountService, accountFailure } from "./account-service";
import { authConfiguration } from "./auth-configuration";
import manifest from "../yomni-manifest.json";

const OWNER = "yomni.user-accounts";
const READ = `${OWNER}.read`;
const AUTHENTICATE = `${OWNER}.authenticate`;
const empty = z.object({}).strict();

/** Identity and sessions belong to this plugin; Electron only supplies generic OS capabilities. */
export const activate: PluginModule["activate"] = async (host) => {
  const listeners = new Set<(event: UserAccountSessionSnapshot) => void>();
  const pending = new Set<Promise<unknown>>();
  const configuration = authConfiguration(
    (await host.config?.read())?.values ??
      Object.fromEntries(
        Object.entries(manifest.config).map(([key, field]) => [
          key,
          field.default,
        ]),
      ),
  );
  const secureStorage = () => {
    const handle = host.services?.secureStorage;
    if (!handle) throw new Error("account.secureStorageUnavailable");
    return handle;
  };
  const service = new UserAccountService({
    configuration,
    directory: host.storagePath,
    codec: {
      async encrypt(value) {
        const result = (await secureStorage().call(
          "encrypt",
          { value },
          { signal: host.signal },
        )) as SecureStorageCiphertext;
        return result.ciphertext;
      },
      async decrypt(ciphertext) {
        const result = (await secureStorage().call(
          "decrypt",
          { ciphertext },
          { signal: host.signal },
        )) as SecureStoragePlaintext;
        return result.value;
      },
    },
    async ensureSecureStorage() {
      const status = (await secureStorage().call(
        "status",
        {},
        { signal: host.signal },
      )) as { available: boolean };
      if (!status.available)
        throw new Error("account.secureStorageUnavailable");
    },
    async openExternal(url, signal) {
      const shell = host.services?.shell;
      if (!shell) throw new Error("account.browserUnavailable");
      await shell.call("openExternal", { url }, { signal });
    },
    signal: host.signal,
    changed() {
      const event = snapshot();
      for (const emit of listeners) emit(event);
    },
  });
  const snapshot = (): UserAccountSessionSnapshot => ({
    revision: service.authenticationEpoch,
    session: service.session(),
  });
  host.lifetime.finalize(async () => {
    await service.close();
    await Promise.allSettled([...pending]);
  });
  host.lifetime.defer(() => {
    listeners.clear();
  });
  await service.initialize();
  host.signal.throwIfAborted();

  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
    readOnly = false,
    timeoutMs = 35_000,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    timeoutMs,
    async call(input, context) {
      assertServiceCallPermissions(context, [permission], { readOnly });
      host.signal.throwIfAborted();
      const operation = Promise.resolve().then(() => call(input, context));
      pending.add(operation);
      try {
        return await operation;
      } catch (error) {
        throw accountFailure(error);
      } finally {
        pending.delete(operation);
      }
    },
  });
  const scope = (context: ServiceCallContext) =>
    AbortSignal.any([
      host.signal,
      context.signal,
      ...(context.ownerSignal ? [context.ownerSignal] : []),
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
    ]);
  return {
    slots: manifest.declarations.provides.slots,
    slotContributions: manifest.declarations.consumes
      .slots as import("@yomni/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${OWNER}.session`]: {
        ...USER_ACCOUNTS_SESSION_CONTRACT,
        methods: {
          session: method(
            READ,
            async (input) => {
              empty.parse(input);
              await service.refreshProviders(true);
              return service.session();
            },
            true,
          ),
          snapshot: method(
            READ,
            async (input) => {
              empty.parse(input);
              // Local snapshots must not wait for optional OAuth discovery.
              void service.refreshProviders();
              return snapshot();
            },
            true,
          ),
        },
        events: {
          changed: {
            requiredPermissions: [READ],
            subscribe(
              emit: (event: UserAccountSessionSnapshot) => void,
              context: ServiceCallContext,
            ) {
              assertServiceCallPermissions(context, [READ], { readOnly: true });
              listeners.add(emit);
              return () => {
                listeners.delete(emit);
              };
            },
          },
        },
      },
      [`${OWNER}.authentication`]: {
        ...USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
        methods: {
          register: method(AUTHENTICATE, async (input, context) =>
            service.register(
              z
                .object({
                  email: z.string(),
                  displayName: z.string(),
                  password: z.string(),
                })
                .strict()
                .parse(input),
              scope(context),
            ),
          ),
          login: method(AUTHENTICATE, async (input, context) => {
            const value = z
              .object({ email: z.string(), password: z.string() })
              .strict()
              .parse(input);
            return service.login(value.email, value.password, scope(context));
          }),
          loginOAuth: method(
            AUTHENTICATE,
            async (input, context) =>
              service.loginOAuth(
                z
                  .object({ provider: z.enum(["google", "github"]) })
                  .strict()
                  .parse(input).provider,
                scope(context),
              ),
            false,
            150_000,
          ),
          verifyEmail: method(AUTHENTICATE, async (input, context) => {
            const value = z
              .object({ email: z.string(), token: z.string() })
              .strict()
              .parse(input);
            return service.verifyEmail(
              value.email,
              value.token,
              scope(context),
            );
          }),
          resendVerification: method(AUTHENTICATE, async (input, context) =>
            service.resendVerification(
              z.object({ email: z.string() }).strict().parse(input).email,
              scope(context),
            ),
          ),
          requestPasswordReset: method(AUTHENTICATE, async (input, context) =>
            service.requestPasswordReset(
              z.object({ email: z.string() }).strict().parse(input).email,
              scope(context),
            ),
          ),
          completePasswordReset: method(
            AUTHENTICATE,
            async (input, context) => {
              const value = z
                .object({
                  email: z.string(),
                  token: z.string(),
                  password: z.string(),
                })
                .strict()
                .parse(input);
              return service.completePasswordReset(
                value.email,
                value.token,
                value.password,
                scope(context),
              );
            },
          ),
          logout: method(AUTHENTICATE, async (input, context) => {
            empty.parse(input);
            await service.logout(scope(context));
          }),
          updateProfile: method(AUTHENTICATE, async (input, context) =>
            service.updateProfile(
              z.object({ displayName: z.string() }).strict().parse(input)
                .displayName,
              scope(context),
            ),
          ),
          changePassword: method(AUTHENTICATE, async (input, context) => {
            const value = z
              .object({ currentPassword: z.string(), newPassword: z.string() })
              .strict()
              .parse(input);
            await service.changePassword(
              value.currentPassword,
              value.newPassword,
              scope(context),
            );
          }),
          setAvatar: method(AUTHENTICATE, async (input, context) => {
            const value = z
              .object({ bytes: z.instanceof(Uint8Array).nullable() })
              .strict()
              .parse(input);
            const actor = service.requireUser();
            const epoch = service.authenticationEpoch;
            const signal = scope(context);
            if (value.bytes === null) return service.setAvatar(null, signal);
            if (value.bytes.byteLength > 5 * 1024 * 1024)
              throw new Error("account.avatarTooLarge");
            const images = host.services?.images;
            if (!images) throw new Error("account.imageUnavailable");
            const converted = (await images.call(
              "transform",
              {
                bytes: value.bytes,
                width: 256,
                height: 256,
                fit: "cover",
                format: "png",
              },
              { signal },
            )) as ImageCodecTransformResult;
            signal.throwIfAborted();
            if (
              epoch !== service.authenticationEpoch ||
              actor.id !== service.requireUser().id
            )
              throw new Error("account.signInAgain");
            if (converted.mime !== "image/png")
              throw new Error("account.imageUnavailable");
            return service.setAvatar(
              `data:image/png;base64,${Buffer.from(converted.bytes).toString("base64")}`,
              signal,
            );
          }),
        },
      },
    },
  };
};
