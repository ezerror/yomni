import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import type {
  AccountSession,
  CreateUserAccount,
  UserAccount,
} from "@anypal/contracts/user-accounts";
import { readJson, writeJson } from "./atomic-json";

const role = z.enum(["admin", "user"]);
const username = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[a-zA-Z0-9_.-]+$/, "用户名只能包含字母、数字、点、下划线和短横线")
  .transform((value) => value.toLowerCase());
const password = z.string().min(10, "密码至少需要 10 个字符").max(200);
const displayName = z.string().trim().min(1).max(80);
const createSchema = z
  .object({ username, password, displayName, role })
  .strict();
const storedUser = z
  .object({
    id: z.string().uuid(),
    username,
    displayName,
    role,
    disabled: z.boolean(),
    createdAt: z.string().datetime(),
    avatar: z
      .string()
      .max(350000)
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
      .optional(),
    passwordHash: z.string().regex(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/),
    failedAttempts: z.number().int().nonnegative(),
    lockedUntil: z.number().nonnegative(),
  })
  .strict();
const storeSchema = z
  .object({
    version: z.literal(1),
    users: z.array(storedUser),
    rememberedSession: z.string().optional(),
  })
  .strict();
type StoredUser = z.infer<typeof storedUser>;

function derive(value: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      value,
      salt,
      64,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });
}
async function hash(value: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  return `scrypt$${salt}$${(await derive(value, salt)).toString("hex")}`;
}
async function verify(value: string, encoded: string): Promise<boolean> {
  const [, salt, key] = encoded.split("$");
  return timingSafeEqual(await derive(value, salt!), Buffer.from(key!, "hex"));
}
function publicUser(user: StoredUser): UserAccount {
  const { id, username, displayName, role, disabled, createdAt } = user;
  return {
    id,
    username,
    displayName,
    role,
    disabled,
    createdAt,
    ...(user.avatar ? { avatar: user.avatar } : {}),
  };
}

/** A single local desktop session; project and conversation data remain shared. */
export class UserAccountService {
  authenticationEpoch = 0;
  private users: StoredUser[] = [];
  private currentId: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private dummyHash = "";
  private loginFailures = 0;
  private loginLockedUntil = 0;
  private rememberedSession: string | undefined;
  private closed = false;
  private closing: Promise<void> | undefined;

  constructor(
    private readonly path: string,
    private readonly changed: (session: AccountSession) => void = () => {},
    private readonly now: () => number = Date.now,
    private readonly sessionCodec?: {
      encrypt(value: string): string | Promise<string>;
      decrypt(value: string): string | Promise<string>;
    },
  ) {}

  async initialize(): Promise<void> {
    const snapshot = storeSchema.parse(
      await readJson(this.path, { version: 1, users: [] }),
    );
    if (
      new Set(snapshot.users.map((user) => user.username)).size !==
        snapshot.users.length ||
      new Set(snapshot.users.map((user) => user.id)).size !==
        snapshot.users.length
    )
      throw new Error("账户数据包含重复标识，无法加载");
    if (
      snapshot.users.length &&
      !snapshot.users.some((user) => user.role === "admin" && !user.disabled)
    )
      throw new Error("账户数据缺少可用管理员，无法加载");
    this.users = snapshot.users;
    if (snapshot.rememberedSession && this.sessionCodec) {
      try {
        const receipt = z
          .object({ userId: z.string().uuid(), credential: z.string() })
          .strict()
          .parse(
            JSON.parse(
              await this.sessionCodec.decrypt(snapshot.rememberedSession),
            ),
          );
        const user = this.users.find(
          (user) => user.id === receipt.userId && !user.disabled,
        );
        if (user && receipt.credential === this.credential(user)) {
          this.currentId = user.id;
          this.rememberedSession = snapshot.rememberedSession;
        }
      } catch {
        /* Invalid or unavailable OS credentials require a fresh sign-in. */
      }
    }
    this.dummyHash = await hash(randomBytes(32).toString("hex"));
  }

  session(): AccountSession {
    const user = this.users.find(
      (user) => user.id === this.currentId && !user.disabled,
    );
    return {
      setupRequired: this.users.length === 0,
      user: user ? publicUser(user) : null,
    };
  }

  requireUser(): UserAccount {
    const user = this.session().user;
    if (!user) throw new Error("请先登录 PAL 账户");
    return user;
  }
  setAvatar(avatar: string | null): Promise<UserAccount> {
    return this.serialized(async () => {
      const actor = this.requireUser();
      const value =
        avatar === null ? undefined : storedUser.shape.avatar.parse(avatar);
      const users = this.users.map((user) =>
        user.id === actor.id ? { ...user, avatar: value } : user,
      );
      await this.save(users);
      this.notify();
      return publicUser(users.find((user) => user.id === actor.id)!);
    });
  }
  private requireAdmin(): void {
    if (this.requireUser().role !== "admin")
      throw new Error("只有管理员可以管理账户");
  }
  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closed)
      return Promise.reject(
        new Error(
          "Account services are unavailable. Enable the account provider and try again.",
        ),
      );
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }
  private async save(
    users: StoredUser[],
    rememberedSession = this.rememberedSession,
  ): Promise<void> {
    await writeJson(this.path, {
      version: 1,
      users,
      ...(rememberedSession ? { rememberedSession } : {}),
    });
    this.users = users;
    this.rememberedSession = rememberedSession;
  }
  private credential(user: StoredUser): string {
    return createHash("sha256").update(user.passwordHash).digest("hex");
  }
  private async remember(user: StoredUser): Promise<string | undefined> {
    if (!this.sessionCodec) return undefined;
    try {
      return await this.sessionCodec.encrypt(
        JSON.stringify({ userId: user.id, credential: this.credential(user) }),
      );
    } catch {
      return undefined;
    }
  }
  private async newUser(input: CreateUserAccount): Promise<StoredUser> {
    const value = createSchema.parse(input);
    if (this.users.some((user) => user.username === value.username))
      throw new Error("用户名已存在");
    return {
      id: randomUUID(),
      username: value.username,
      displayName: value.displayName,
      role: value.role,
      disabled: false,
      createdAt: new Date(this.now()).toISOString(),
      passwordHash: await hash(value.password),
      failedAttempts: 0,
      lockedUntil: 0,
    };
  }
  setup(input: Omit<CreateUserAccount, "role">): Promise<AccountSession> {
    return this.serialized(async () => {
      if (this.users.length) throw new Error("管理员已设置，请登录");
      const user = await this.newUser({ ...input, role: "admin" });
      await this.save([user], await this.remember(user));
      this.currentId = user.id;
      this.notify();
      return this.session();
    });
  }
  login(rawUsername: string, rawPassword: string): Promise<AccountSession> {
    return this.serialized(async () => {
      if (this.session().user) throw new Error("请先退出当前账户");
      const name = z.string().max(64).parse(rawUsername).trim().toLowerCase();
      const value = z.string().max(200).parse(rawPassword);
      if (this.loginLockedUntil > this.now())
        throw new Error("登录失败次数过多，请 5 分钟后重试");
      const user = this.users.find((user) => user.username === name);
      const valid = await verify(value, user?.passwordHash ?? this.dummyHash);
      if (!user || user.disabled || user.lockedUntil > this.now() || !valid) {
        this.loginFailures++;
        if (this.loginFailures >= 5) {
          this.loginLockedUntil = this.now() + 300000;
          this.loginFailures = 0;
        }
        if (user && user.lockedUntil <= this.now()) {
          const attempts = user.failedAttempts + 1;
          await this.save(
            this.users.map((item) =>
              item.id === user.id
                ? {
                    ...item,
                    failedAttempts: attempts >= 5 ? 0 : attempts,
                    lockedUntil: attempts >= 5 ? this.now() + 300000 : 0,
                  }
                : item,
            ),
          );
        }
        throw new Error("用户名或密码错误，账户停用或暂时锁定时也无法登录");
      }
      await this.save(
        this.users.map((item) =>
          item.id === user.id
            ? { ...item, failedAttempts: 0, lockedUntil: 0 }
            : item,
        ),
        await this.remember(user),
      );
      this.loginFailures = 0;
      this.loginLockedUntil = 0;
      this.currentId = user.id;
      this.notify();
      return this.session();
    });
  }
  logout(): Promise<void> {
    return this.serialized(async () => {
      await this.save(this.users, "");
      this.currentId = null;
      this.notify();
    });
  }
  list(): readonly UserAccount[] {
    this.requireAdmin();
    return this.users.map(publicUser);
  }
  create(input: CreateUserAccount): Promise<UserAccount> {
    return this.serialized(async () => {
      this.requireAdmin();
      const user = await this.newUser(input);
      await this.save([...this.users, user]);
      return publicUser(user);
    });
  }
  update(
    id: string,
    raw: { displayName: string; role: "admin" | "user"; disabled: boolean },
  ): Promise<UserAccount> {
    return this.serialized(async () => {
      this.requireAdmin();
      const patch = z
        .object({ displayName, role, disabled: z.boolean() })
        .strict()
        .parse(raw);
      const target = this.users.find((user) => user.id === id);
      if (!target) throw new Error("账户不存在");
      if (id === this.currentId && patch.disabled)
        throw new Error("不能停用当前账户");
      const updated = { ...target, ...patch };
      const users = this.users.map((user) => (user.id === id ? updated : user));
      if (!users.some((user) => user.role === "admin" && !user.disabled))
        throw new Error("必须保留至少一个启用的管理员账户");
      await this.save(users);
      if (id === this.currentId) this.notify();
      return publicUser(updated);
    });
  }
  resetPassword(id: string, rawPassword: string): Promise<void> {
    return this.serialized(async () => {
      this.requireAdmin();
      if (!this.users.some((user) => user.id === id))
        throw new Error("账户不存在");
      await this.replacePassword(id, password.parse(rawPassword));
    });
  }
  changePassword(current: string, next: string): Promise<void> {
    return this.serialized(async () => {
      const actor = this.requireUser();
      const user = this.users.find((user) => user.id === actor.id)!;
      if (
        !(await verify(z.string().max(200).parse(current), user.passwordHash))
      )
        throw new Error("当前密码错误");
      await this.replacePassword(user.id, password.parse(next));
    });
  }
  private async replacePassword(id: string, value: string): Promise<void> {
    const passwordHash = await hash(value);
    await this.save(
      this.users.map((user) =>
        user.id === id
          ? { ...user, passwordHash, failedAttempts: 0, lockedUntil: 0 }
          : user,
      ),
      id === this.currentId ? "" : this.rememberedSession,
    );
    if (id === this.currentId) {
      this.currentId = null;
      this.notify();
    }
  }
  close(): Promise<void> {
    this.closed = true;
    return (this.closing ??= this.queue.then(() => {}));
  }
  private notify(): void {
    this.authenticationEpoch++;
    this.changed(this.session());
  }
}
