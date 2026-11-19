import { ServiceModelRow } from "./ServiceModelRow";
import { ModelListEditor } from "./ModelListEditor";
import { useModelCatalog } from "./useModelCatalog";
import {
  selectedModelIds,
  type useServiceProfileForm,
} from "./useServiceProfileForm";
export { preserveModelInputEscape } from "./ModelListEditor";

export function ServiceModelsEditor({
  editor,
  onConfigure,
}: {
  editor: ReturnType<typeof useServiceProfileForm>;
  onConfigure?(id: string): void;
}) {
  const { form, update } = editor;
  const { catalog } = useModelCatalog(form.purpose === "chat");
  const models = selectedModelIds(form.models);
  const known =
    catalog?.models.filter(
      (m) =>
        m.providerId === form.providerId &&
        (form.purpose === "embedding"
          ? m.output.includes("embedding")
          : m.output.includes("text")),
    ) ?? [];
  const byId = new Map(known.map((model) => [model.id, model]));
  return (
    <ModelListEditor
      models={models}
      available={form.availableModels}
      embedding={form.purpose === "embedding"}
      busy={editor.busy}
      searchName={(id) =>
        [byId.get(id)?.name, form.modelConfigurations[id]?.alias]
          .filter(Boolean)
          .join(" ")
      }
      onChange={(ids) => update("models", ids.join("\n"))}
      onFetch={
        form.purpose === "chat" ? () => void editor.fetchModels() : undefined
      }
      onAdd={(id) => {
        update("manualModels", [...new Set([...form.manualModels, id])]);
        update("availableModels", [...new Set([...form.availableModels, id])]);
      }}
      row={(id, controls) => (
        <ServiceModelRow
          key={id}
          id={id}
          {...controls}
          onConfigure={onConfigure ? () => onConfigure(id) : undefined}
          editor={editor}
          catalogModel={byId.get(id)}
          catalogSupportsImages={byId.get(id)?.input.includes("image")}
          onRemove={() => {
            update(
              "availableModels",
              form.availableModels.filter((m) => m !== id),
            );
            update("models", models.filter((m) => m !== id).join("\n"));
            update(
              "manualModels",
              form.manualModels.filter((m) => m !== id),
            );
          }}
        />
      )}
    />
  );
}
