import type {
  ProjectCatalogState,
  ProjectRepository,
} from "../projects/project-service";
import { readJson, writeJson } from "./atomic-json";

/** Atomic JSON adapter for the project catalog. */
export class JsonProjectRepository implements ProjectRepository {
  constructor(private readonly file: string) {}

  load(initial: ProjectCatalogState): Promise<ProjectCatalogState> {
    return readJson(this.file, initial);
  }

  save(snapshot: ProjectCatalogState): Promise<void> {
    return writeJson(this.file, snapshot);
  }
}
