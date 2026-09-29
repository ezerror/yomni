import type { ProjectSnapshot } from "@modera/contracts";
import type { ProjectRepository } from "../projects/project-service";
import { readJson, writeJson } from "./atomic-json";

/** Atomic JSON adapter for the project catalog. */
export class JsonProjectRepository implements ProjectRepository {
  constructor(private readonly file: string) {}

  load(initial: ProjectSnapshot): Promise<ProjectSnapshot> {
    return readJson(this.file, initial);
  }

  save(snapshot: ProjectSnapshot): Promise<void> {
    return writeJson(this.file, snapshot);
  }
}
