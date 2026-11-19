import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  importPet,
  readBounded,
  type ImportOptions,
  type ImportedPet,
  animationStates,
  type AnimationState,
} from "./import.ts";

export type PetMetadata = Omit<ImportedPet, "bytes" | "animations" | "stills" | "lookFrames" | "lookStills" | "lookReturns"> & {
  id: string;
  createdAt: string;
  animationStates?: AnimationState[];
  stillStates?: AnimationState[];
  lookFrameCount?: number;
  lookStillCount?: number;
  lookReturnCount?: number;
  builtin?: boolean;
  builtinDigest?: string;
};
export type PetSelection = { selectedId: string | null; enabled: boolean };

export class PetStore {
  readonly root: string;
  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private directory(id: string): string {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        id,
      )
    )
      throw new Error("无效的宠物 ID");
    return path.join(this.root, id);
  }

  async list(): Promise<PetMetadata[]> {
    await mkdir(this.root, { recursive: true });
    const result: PetMetadata[] = [];
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      try {
        result.push(await this.metadata(entry.name));
      } catch {
        /* Ignore incomplete or externally damaged entries. */
      }
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async metadata(id: string): Promise<PetMetadata> {
    const data = JSON.parse(
      await readFile(path.join(this.directory(id), "metadata.json"), "utf8"),
    );
    if (
      data.id !== id ||
      typeof data.name !== "string" ||
      !(data.description === null || typeof data.description === "string") ||
      ![1, 2, 3].includes(data.version) ||
      !["image/png", "image/webp"].includes(data.mimeType) ||
      typeof data.createdAt !== "string"
    )
      throw new Error("宠物记录损坏");
    if (data.version === 3 && (!Array.isArray(data.animationStates) ||
        !data.animationStates.includes("idle") ||
        data.animationStates.some((state: string) => !animationStates.includes(state as AnimationState))))
      throw new Error("宠物状态动画记录损坏");
    if (data.lookFrameCount !== undefined && data.lookFrameCount !== 16) throw new Error("追视动画记录损坏");
    if (data.lookStillCount !== undefined && (data.lookStillCount !== 16 || data.lookFrameCount !== 16)) throw new Error("追视静帧记录损坏");
    if (data.lookReturnCount !== undefined && (data.lookReturnCount !== 16 || data.lookFrameCount !== 16)) throw new Error("追视回正记录损坏");
    return data;
  }

  async import(input: string, options?: ImportOptions, builtinDigest?: string): Promise<PetMetadata> {
    const pet = await importPet(input, options),
      id = randomUUID();
    options?.signal?.throwIfAborted();
    const metadata: PetMetadata = {
      id,
      name: pet.name,
      description: pet.description,
      version: pet.version,
      mimeType: pet.mimeType,
      ...(pet.version === 3 ? {
        animationStates: Object.keys(pet.animations ?? {}) as AnimationState[],
        stillStates: Object.keys(pet.stills ?? {}) as AnimationState[],
        ...(pet.lookFrames ? { lookFrameCount: pet.lookFrames.length } : {}),
        ...(pet.lookStills ? { lookStillCount: pet.lookStills.length } : {}),
        ...(pet.lookReturns ? { lookReturnCount: pet.lookReturns.length } : {}),
        ...(pet.tracking ? { tracking: pet.tracking } : {}),
      } : {}),
      createdAt: new Date().toISOString(),
      ...(builtinDigest ? { builtin: true, builtinDigest } : {}),
    };
    await mkdir(this.root, { recursive: true });
    const staging = path.join(this.root, `.${id}`);
    await mkdir(staging);
    try {
      await writeFile(path.join(staging, "sprite"), pet.bytes);
      for (const [state, bytes] of Object.entries(pet.animations ?? {}))
        await writeFile(path.join(staging, `animation-${state}`), bytes);
      for (const [state, bytes] of Object.entries(pet.stills ?? {}))
        await writeFile(path.join(staging, `still-${state}`), bytes);
      for (const [index, bytes] of (pet.lookFrames ?? []).entries())
        await writeFile(path.join(staging, `look-${index}`), bytes);
      for (const [index, bytes] of (pet.lookStills ?? []).entries())
        await writeFile(path.join(staging, `look-still-${index}`), bytes);
      for (const [index, bytes] of (pet.lookReturns ?? []).entries())
        await writeFile(path.join(staging, `look-return-${index}`), bytes);
      await writeFile(
        path.join(staging, "metadata.json"),
        JSON.stringify(metadata, null, 2),
      );
      await rename(staging, this.directory(id));
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
    return metadata;
  }

  async ensureBuiltin(archive: string, name: string, legacyNames: readonly string[] = []): Promise<PetMetadata> {
    const digest = createHash("sha256").update(await readBounded(archive, 40 * 1024 * 1024)).digest("hex");
    const pets = await this.list();
    const existing = pets.find((pet) => pet.name === name && pet.builtin)
      ?? pets.find((pet) => pet.name === name)
      ?? pets.find((pet) => pet.builtin && legacyNames.includes(pet.name));
    const finish = async (current: PetMetadata): Promise<PetMetadata> => {
      for (const legacy of pets) {
        if (legacy.id === current.id || !legacy.builtin || !legacyNames.includes(legacy.name)) continue;
        if ((await this.readSelection()).selectedId === legacy.id) await this.select(current.id);
        await rm(this.directory(legacy.id), { recursive: true, force: true });
      }
      await this.removeBuiltinDuplicates(current, pets);
      return current;
    };
    if (existing?.builtinDigest === digest && existing.name === name) {
      return finish(existing);
    }
    if (existing && !existing.builtinDigest && existing.name === name) {
      if (!existing.builtin) {
        existing.builtin = true;
      }
      existing.builtinDigest = digest;
      await writeFile(path.join(this.directory(existing.id), "metadata.json"), JSON.stringify(existing, null, 2));
      return finish(existing);
    }
    const installed = await this.import(archive, undefined, digest);
    if (existing) {
      if ((await this.readSelection()).selectedId === existing.id) await this.select(installed.id);
      await rm(this.directory(existing.id), { recursive: true, force: true });
    }
    return finish(installed);
  }

  private async removeBuiltinDuplicates(builtin: PetMetadata, pets: PetMetadata[]): Promise<void> {
    const original = await readBounded(path.join(this.directory(builtin.id), "sprite"), 20 * 1024 * 1024);
    for (const pet of pets) {
      if (pet.id === builtin.id || pet.builtin || pet.name !== builtin.name || pet.version !== builtin.version) continue;
      try {
        const candidate = await readBounded(path.join(this.directory(pet.id), "sprite"), 20 * 1024 * 1024);
        if (!candidate.equals(original)) continue;
        if ((await this.readSelection()).selectedId === pet.id) await this.select(builtin.id);
        await rm(this.directory(pet.id), { recursive: true, force: true });
      } catch {
        /* Preserve an incomplete user pet instead of deleting it. */
      }
    }
  }

  async preview(id: string, offset = 0, animated = false): Promise<{ kind: "image" | "spritesheet"; mimeType: string; chunk: string; nextOffset: number | null }> {
    const pet = await this.metadata(id);
    const base = this.directory(id);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("无效的预览位置");
    const file = path.join(base, pet.version === 3 && !animated && pet.stillStates?.includes("idle") ? "still-idle" : "sprite");
    const handle = await open(file, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 20 * 1024 * 1024 || offset >= info.size)
        throw new Error("宠物预览资源无效");
      const buffer = Buffer.alloc(Math.min(60_000, info.size - offset));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (bytesRead !== buffer.length) throw new Error("宠物预览读取失败");
      const next = offset + bytesRead;
      return {
        kind: pet.version === 3 ? "image" : "spritesheet",
        mimeType: pet.mimeType,
        chunk: buffer.toString("base64"),
        nextOffset: next < info.size ? next : null,
      };
    } finally {
      await handle.close();
    }
  }

  async get(id: string): Promise<PetMetadata & ImportedPet> {
    const metadata = await this.metadata(id);
    const animations: Partial<Record<AnimationState, Buffer>> = {};
    const stills: Partial<Record<AnimationState, Buffer>> = {};
    for (const state of metadata.animationStates ?? [])
      animations[state] = await readBounded(path.join(this.directory(id), `animation-${state}`), 20 * 1024 * 1024);
    for (const state of metadata.stillStates ?? [])
      stills[state] = await readBounded(path.join(this.directory(id), `still-${state}`), 20 * 1024 * 1024);
    const lookFrames = metadata.lookFrameCount === 16 ? await Promise.all(Array.from({ length: 16 }, (_, index) => readBounded(path.join(this.directory(id), `look-${index}`), 20 * 1024 * 1024))) : undefined;
    const lookStills = metadata.lookStillCount === 16 ? await Promise.all(Array.from({ length: 16 }, (_, index) => readBounded(path.join(this.directory(id), `look-still-${index}`), 20 * 1024 * 1024))) : undefined;
    const lookReturns = metadata.lookReturnCount === 16 ? await Promise.all(Array.from({ length: 16 }, (_, index) => readBounded(path.join(this.directory(id), `look-return-${index}`), 20 * 1024 * 1024))) : undefined;
    return {
      ...metadata,
      ...(metadata.version === 3 ? { animations, stills, lookFrames, lookStills, lookReturns } : {}),
      bytes: await readBounded(
        path.join(this.directory(id), "sprite"),
        20 * 1024 * 1024,
      ),
    };
  }

  async remove(id: string): Promise<void> {
    if ((await this.metadata(id)).builtin) throw new Error("内置宠物不能移除");
    const directory = this.directory(id);
    if ((await this.readSelection()).selectedId === id) await this.select(null);
    await rm(directory, { recursive: true, force: true });
  }

  async readSelection(): Promise<PetSelection> {
    try {
      const data = JSON.parse(
        await readFile(path.join(this.root, "selection.json"), "utf8"),
      );
      if (data.selectedId !== null) await this.metadata(data.selectedId);
      return {
        selectedId: data.selectedId,
        enabled: data.enabled === true && data.selectedId !== null,
      };
    } catch {
      return { selectedId: null, enabled: false };
    }
  }

  async select(id: string | null): Promise<PetSelection> {
    if (id !== null) await this.metadata(id);
    return this.writeSelection({ selectedId: id, enabled: id !== null });
  }

  async setEnabled(enabled: boolean): Promise<PetSelection> {
    const previous = await this.readSelection();
    return this.writeSelection({ selectedId: previous.selectedId, enabled: enabled && previous.selectedId !== null });
  }

  private async writeSelection(selection: PetSelection): Promise<PetSelection> {
    await mkdir(this.root, { recursive: true });
    const temp = path.join(this.root, `.selection-${randomUUID()}.json`);
    try {
      await writeFile(temp, JSON.stringify(selection));
      await rename(temp, path.join(this.root, "selection.json"));
    } finally {
      await rm(temp, { force: true });
    }
    return selection;
  }
}
