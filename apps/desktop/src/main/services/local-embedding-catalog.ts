import catalog from "../../../resources/models/local-embedding-catalog.json";

/** Generated from the same pinned runtime as the worker, so first use needs no network. */
export const LOCAL_EMBEDDING_RUNTIME_VERSION = catalog.version;
const recommended = [
  "BAAI/bge-small-zh-v1.5",
  "jinaai/jina-embeddings-v2-base-zh",
  "intfloat/multilingual-e5-large",
];

export const LOCAL_EMBEDDING_MODELS = catalog.models
  .map((model) => ({
    id: model.model,
    label: model.model,
    dimension: model.dim,
    sizeBytes: Math.round(model.size_in_GB * 1_000_000_000),
    size:
      model.size_in_GB >= 1
        ? `${model.size_in_GB} GB`
        : `${Math.round(model.size_in_GB * 1000)} MB`,
  }))
  .sort((left, right) => {
    const rank = (id: string) => {
      const index = recommended.indexOf(id);
      return index < 0 ? recommended.length : index;
    };
    return rank(left.id) - rank(right.id) || left.id.localeCompare(right.id);
  });
