import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginServiceMethod,
  PluginPermissionDefinition,
  ServiceCallContext,
} from "@anypal/contracts/plugin";
import {
  USER_ACCOUNTS_SESSION_CONTRACT,
  USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
  USER_ACCOUNTS_MANAGEMENT_CONTRACT,
  type UserAccountSessionSnapshot,
} from "@anypal/contracts/user-accounts";
import type {
  SecureStorageCiphertext,
  SecureStoragePlaintext,
} from "@anypal/contracts/secure-storage";
import type {
  ImageCodecTransformInput,
  ImageCodecTransformResult,
} from "@anypal/contracts/image-codec";
import { assertServiceCallPermissions } from "@anypal/plugin-sdk";
import { UserAccountService } from "./account-service";
import manifest from "../pal-manifest.json";

const OWNER = "pal.user-accounts";
const READ = `${OWNER}.read`;
const AUTHENTICATE = `${OWNER}.authenticate`;
const MANAGE = `${OWNER}.manage`;
const empty = z.object({}).strict();
const userInput = z
  .object({
    username: z.string(),
    displayName: z.string(),
    password: z.string(),
  })
  .strict();

/** The activation constructs its store and session. Electron contributes only generic byte/codec operations. */
export const activate: PluginModule["activate"] = async (host) => {
  const sessionListeners = new Set<
    (event: UserAccountSessionSnapshot) => void
  >();
  const catalogListeners = new Set<(event: { revision: number }) => void>();
  let catalogRevision = 0;
  const service = new UserAccountService(
    join(host.storagePath, "users.json"),
    () => {
      const event = snapshot();
      for (const emit of sessionListeners) emit(event);
    },
    Date.now,
    {
      async encrypt(value) {
        const handle = host.services?.secureStorage;
        if (!handle) throw new Error("Secure storage is unavailable");
        const result = (await handle.call(
          "encrypt",
          { value },
          { signal: host.signal },
        )) as SecureStorageCiphertext;
        return result.ciphertext;
      },
      async decrypt(ciphertext) {
        const handle = host.services?.secureStorage;
        if (!handle) throw new Error("Secure storage is unavailable");
        const result = (await handle.call(
          "decrypt",
          { ciphertext },
          { signal: host.signal },
        )) as SecureStoragePlaintext;
        return result.value;
      },
    },
  );
  const snapshot = (): UserAccountSessionSnapshot => ({
    revision: service.authenticationEpoch,
    session: service.session(),
  });
  host.lifetime.finalize(() => service.close());
  host.lifetime.defer(() => {
    sessionListeners.clear();
    catalogListeners.clear();
  });
  await service.initialize();
  host.signal.throwIfAborted();

  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
    readOnly = false,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    timeoutMs: 35000,
    async call(input, context) {
      assertServiceCallPermissions(context, [permission], { readOnly });
      host.signal.throwIfAborted();
      const result = await call(input, context);
      if (!readOnly) {
        const event = { revision: ++catalogRevision };
        for (const emit of catalogListeners) emit(event);
      }
      return result;
    },
  });
  const subscribe = <T>(
    permission: string,
    listeners: Set<(event: T) => void>,
  ) => ({
    requiredPermissions: [permission],
    subscribe(emit: (event: T) => void, context: ServiceCallContext) {
      assertServiceCallPermissions(context, [permission], { readOnly: true });
      listeners.add(emit);
      return () => {
        listeners.delete(emit);
      };
    },
  });
  return {
    slots: manifest.declarations.provides.slots,
    slotContributions: manifest.declarations.consumes.slots as import("@anypal/contracts").PluginSlotContribution[],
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
              return service.session();
            },
            true,
          ),
          snapshot: method(
            READ,
            async (input) => {
              empty.parse(input);
              return snapshot();
            },
            true,
          ),
        },
        events: { changed: subscribe(READ, sessionListeners) },
      },
      [`${OWNER}.authentication`]: {
        ...USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
        methods: {
          setup: method(AUTHENTICATE, async (input) =>
            service.setup(userInput.parse(input)),
          ),
          login: method(AUTHENTICATE, async (input) => {
            const value = z
              .object({ username: z.string(), password: z.string() })
              .strict()
              .parse(input);
            return service.login(value.username, value.password);
          }),
          logout: method(AUTHENTICATE, async (input) => {
            empty.parse(input);
            await service.logout();
          }),
          changePassword: method(AUTHENTICATE, async (input) => {
            const value = z
              .object({ currentPassword: z.string(), newPassword: z.string() })
              .strict()
              .parse(input);
            await service.changePassword(
              value.currentPassword,
              value.newPassword,
            );
          }),
          setAvatar: method(AUTHENTICATE, async (input, context) => {
            const value = z
              .object({ bytes: z.instanceof(Uint8Array).nullable() })
              .strict()
              .parse(input);
            const actor = service.requireUser();
            const epoch = service.authenticationEpoch;
            if (value.bytes === null) return service.setAvatar(null);
            if (value.bytes.byteLength > 5 * 1024 * 1024)
              throw new Error("Choose an avatar image smaller than 5 MB");
            const images = host.services?.images;
            if (!images)
              throw new Error(
                "Enable an image conversion provider before choosing an avatar",
              );
            const request: ImageCodecTransformInput = {
              bytes: value.bytes,
              width: 256,
              height: 256,
              fit: "cover",
              format: "png",
            };
            const converted = (await images.call("transform", request, {
              signal: context.signal,
            })) as ImageCodecTransformResult;
            context.signal.throwIfAborted();
            if (
              epoch !== service.authenticationEpoch ||
              actor.id !== service.requireUser().id
            )
              throw new Error("The account changed. Choose the avatar again.");
            if (converted.mime !== "image/png")
              throw new Error(
                "The image provider could not convert this avatar to PNG",
              );
            return service.setAvatar(
              `data:image/png;base64,${Buffer.from(converted.bytes).toString("base64")}`,
            );
          }),
        },
      },
      [`${OWNER}.management`]: {
        ...USER_ACCOUNTS_MANAGEMENT_CONTRACT,
        methods: {
          list: method(
            MANAGE,
            async (input) => {
              empty.parse(input);
              return service.list();
            },
            true,
          ),
          create: method(MANAGE, async (input) =>
            service.create(
              userInput
                .extend({ role: z.enum(["admin", "user"]) })
                .parse(input),
            ),
          ),
          update: method(MANAGE, async (input) => {
            const value = z
              .object({
                id: z.string().uuid(),
                patch: z
                  .object({
                    displayName: z.string(),
                    role: z.enum(["admin", "user"]),
                    disabled: z.boolean(),
                  })
                  .strict(),
              })
              .strict()
              .parse(input);
            return service.update(value.id, value.patch);
          }),
          resetPassword: method(MANAGE, async (input) => {
            const value = z
              .object({ id: z.string().uuid(), password: z.string() })
              .strict()
              .parse(input);
            await service.resetPassword(value.id, value.password);
          }),
        },
        events: { changed: subscribe(MANAGE, catalogListeners) },
      },
    },
  };
};
