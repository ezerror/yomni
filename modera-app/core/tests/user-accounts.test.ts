import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { UserAccountService } from "../apps/desktop/src/main/users/user-account-service";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "modera-users-"));
  roots.push(root);
  const path = join(root, "users.json");
  let now = Date.now();
  const service = new UserAccountService(path, undefined, () => now);
  await service.initialize();
  return {
    service,
    path,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
const admin = {
  username: "Owner",
  displayName: "管理员",
  password: "owner-password-123",
};
const member = {
  username: "member",
  displayName: "成员",
  password: "member-password-123",
  role: "user" as const,
};

it("bootstraps exactly one admin, hashes passwords and requires login after restart", async () => {
  const { service, path } = await fixture();
  expect(service.session()).toEqual({ setupRequired: true, user: null });
  expect(() => service.list()).toThrow("登录");
  const results = await Promise.allSettled([
    service.setup(admin),
    service.setup(admin),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect(service.requireUser()).toMatchObject({
    username: "owner",
    role: "admin",
  });
  const contents = await readFile(path, "utf8");
  expect(contents).not.toContain(admin.password);
  expect(contents).toContain("scrypt$");
  expect(service.list()[0]).not.toHaveProperty("passwordHash");
  const restarted = new UserAccountService(path);
  await restarted.initialize();
  expect(restarted.session()).toEqual({ setupRequired: false, user: null });
  expect((await restarted.login("OWNER", admin.password)).user?.role).toBe(
    "admin",
  );
});

it("enforces admin authorization for account creation, updates and resets", async () => {
  const { service } = await fixture();
  await service.setup(admin);
  const user = await service.create(member);
  await service.logout();
  await service.login(member.username, member.password);
  expect(() => service.list()).toThrow("管理员");
  await expect(
    service.create({ ...member, username: "other" }),
  ).rejects.toThrow("管理员");
  await expect(
    service.update(user.id, {
      displayName: "Changed",
      role: "admin",
      disabled: false,
    }),
  ).rejects.toThrow("管理员");
  await expect(
    service.resetPassword(user.id, "another-password-123"),
  ).rejects.toThrow("管理员");
});

it("preserves the last enabled admin and prevents self-disable", async () => {
  const { service } = await fixture();
  const session = await service.setup(admin);
  const id = session.user!.id;
  await expect(
    service.update(id, { displayName: "Owner", role: "user", disabled: false }),
  ).rejects.toThrow("至少一个");
  await expect(
    service.update(id, { displayName: "Owner", role: "admin", disabled: true }),
  ).rejects.toThrow("当前账户");
  await service.create({ ...member, role: "admin" });
  await service.update(id, {
    displayName: "Owner",
    role: "user",
    disabled: false,
  });
  expect(service.requireUser().role).toBe("user");
  expect(() => service.list()).toThrow("管理员");
});

it("rejects duplicate usernames, invalid roles and short passwords", async () => {
  const { service } = await fixture();
  await service.setup(admin);
  await expect(
    service.create({ ...member, username: "OWNER" }),
  ).rejects.toThrow("已存在");
  await expect(
    service.create({ ...member, password: "short" }),
  ).rejects.toThrow();
  await expect(
    service.create({ ...member, username: "../escape" }),
  ).rejects.toThrow();
  await expect(
    service.create({ ...member, role: "root" as "user" }),
  ).rejects.toThrow();
});

it("disabled accounts cannot sign in until re-enabled", async () => {
  const { service } = await fixture();
  await service.setup(admin);
  const user = await service.create(member);
  await service.update(user.id, {
    displayName: user.displayName,
    role: "user",
    disabled: true,
  });
  await service.logout();
  await expect(service.login(member.username, member.password)).rejects.toThrow(
    "用户名或密码",
  );
  await service.login(admin.username, admin.password);
  await service.update(user.id, {
    displayName: "新名称",
    role: "user",
    disabled: false,
  });
  await service.logout();
  expect(
    (await service.login(member.username, member.password)).user?.displayName,
  ).toBe("新名称");
});

it("locks failed logins persistently and permits login after the lock expires", async () => {
  const { service, path, advance } = await fixture();
  await service.setup(admin);
  await service.logout();
  for (let i = 0; i < 5; i++)
    await expect(service.login(admin.username, "wrong")).rejects.toThrow();
  await expect(service.login(admin.username, admin.password)).rejects.toThrow(
    "5 分钟",
  );
  const restarted = new UserAccountService(path);
  await restarted.initialize();
  await expect(
    restarted.login(admin.username, admin.password),
  ).rejects.toThrow();
  advance(300001);
  expect(
    (await service.login(admin.username, admin.password)).user,
  ).not.toBeNull();
});

it("changes passwords with current-password proof and revokes the desktop session", async () => {
  const { service } = await fixture();
  await service.setup(admin);
  await expect(
    service.changePassword("wrong", "new-password-123"),
  ).rejects.toThrow("当前密码");
  await service.changePassword(admin.password, "new-password-123");
  expect(service.session().user).toBeNull();
  await expect(service.login(admin.username, admin.password)).rejects.toThrow();
  await service.login(admin.username, "new-password-123");
});

it("admin password reset unlocks the target without enabling a disabled account", async () => {
  const { service } = await fixture();
  await service.setup(admin);
  const user = await service.create(member);
  await service.resetPassword(user.id, "reset-password-123");
  await service.logout();
  await expect(
    service.login(member.username, member.password),
  ).rejects.toThrow();
  await service.login(member.username, "reset-password-123");
  await service.logout();
  await service.login(admin.username, admin.password);
  await service.update(user.id, {
    displayName: user.displayName,
    role: "user",
    disabled: true,
  });
  await service.resetPassword(user.id, "reset-password-456");
  await service.logout();
  await expect(
    service.login(member.username, "reset-password-456"),
  ).rejects.toThrow();
});

it("fails closed on corrupt account files instead of offering admin setup", async () => {
  const { path } = await fixture();
  await writeFile(path, "{broken");
  await expect(new UserAccountService(path).initialize()).rejects.toThrow();
  await writeFile(
    path,
    JSON.stringify({ version: 1, users: [{ username: "broken" }] }),
  );
  await expect(new UserAccountService(path).initialize()).rejects.toThrow();
});

const receiptCodec = {
  encrypt: (value: string) => `sealed:${Buffer.from(value).toString("base64")}`,
  decrypt: (value: string) => {
    if (!value.startsWith("sealed:")) throw new Error("Invalid receipt");
    return Buffer.from(value.slice(7), "base64").toString();
  },
};
it("persists avatars per account and restores the default", async () => {
  const { service, path } = await fixture();
  await service.setup(admin);
  const memberAccount = await service.create(member);
  const avatar = "data:image/png;base64,aGVsbG8=";
  expect((await service.setAvatar(avatar)).avatar).toBe(avatar);
  expect(
    service.list().find((user) => user.id === memberAccount.id)?.avatar,
  ).toBeUndefined();
  const restart = new UserAccountService(path);
  await restart.initialize();
  await restart.login(admin.username, admin.password);
  expect(restart.requireUser().avatar).toBe(avatar);
  await expect(
    restart.setAvatar("data:image/svg+xml;base64,evil"),
  ).rejects.toThrow();
  expect((await restart.setAvatar(null)).avatar).toBeUndefined();
  await restart.logout();
  await expect(restart.setAvatar(avatar)).rejects.toThrow("登录");
});
it("restores a protected desktop session and persists explicit logout", async () => {
  const { path } = await fixture();
  const first = new UserAccountService(
    path,
    undefined,
    undefined,
    receiptCodec,
  );
  await first.initialize();
  await first.setup(admin);
  const restart = new UserAccountService(
    path,
    undefined,
    undefined,
    receiptCodec,
  );
  await restart.initialize();
  expect(restart.requireUser().username).toBe("owner");
  await restart.logout();
  const signedOut = new UserAccountService(
    path,
    undefined,
    undefined,
    receiptCodec,
  );
  await signedOut.initialize();
  expect(signedOut.session().user).toBeNull();
  await signedOut.login(admin.username, admin.password);
  const signedIn = new UserAccountService(
    path,
    undefined,
    undefined,
    receiptCodec,
  );
  await signedIn.initialize();
  expect(signedIn.requireUser().username).toBe("owner");
});
it("revokes remembered sessions on password changes and rejects stale receipts", async () => {
  const { path } = await fixture();
  const first = new UserAccountService(
    path,
    undefined,
    undefined,
    receiptCodec,
  );
  await first.initialize();
  await first.setup(admin);
  const old = JSON.parse(await readFile(path, "utf8"));
  await first.changePassword(admin.password, "changed-password-123");
  const changed = JSON.parse(await readFile(path, "utf8"));
  expect(changed.rememberedSession).toBeUndefined();
  await writeFile(
    path,
    JSON.stringify({ ...changed, rememberedSession: old.rememberedSession }),
  );
  const restart = new UserAccountService(
    path,
    undefined,
    undefined,
    receiptCodec,
  );
  await restart.initialize();
  expect(restart.session().user).toBeNull();
});
it("ignores corrupted or unavailable protected storage without losing accounts", async () => {
  const { path } = await fixture();
  const first = new UserAccountService(path, undefined, undefined, {
    encrypt: () => {
      throw Error("unavailable");
    },
    decrypt: receiptCodec.decrypt,
  });
  await first.initialize();
  await first.setup(admin);
  expect(first.session().user).not.toBeNull();
  const snapshot = JSON.parse(await readFile(path, "utf8"));
  expect(snapshot.rememberedSession).toBeUndefined();
  await writeFile(
    path,
    JSON.stringify({ ...snapshot, rememberedSession: "corrupted" }),
  );
  const restart = new UserAccountService(
    path,
    undefined,
    undefined,
    receiptCodec,
  );
  await restart.initialize();
  expect(restart.session().user).toBeNull();
  await restart.login(admin.username, admin.password);
});
it("does not restore a remembered account after it is disabled", async () => {
  const { path } = await fixture();
  const first = new UserAccountService(
    path,
    undefined,
    undefined,
    receiptCodec,
  );
  await first.initialize();
  await first.setup(admin);
  await first.create({ ...member, role: "admin" });
  const snapshot = JSON.parse(await readFile(path, "utf8"));
  snapshot.users = snapshot.users.map((user: { username: string }) =>
    user.username === "owner" ? { ...user, disabled: true } : user,
  );
  await writeFile(path, JSON.stringify(snapshot));
  const restart = new UserAccountService(
    path,
    undefined,
    undefined,
    receiptCodec,
  );
  await restart.initialize();
  expect(restart.session().user).toBeNull();
});
