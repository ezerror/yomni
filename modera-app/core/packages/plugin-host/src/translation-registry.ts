import type { TranslationContribution } from "@modera/contracts";

export interface RegisteredTranslations {
  readonly ownerPluginId: string;
  readonly contribution: TranslationContribution;
}

export class TranslationRegistry {
  readonly #entries = new Map<string, RegisteredTranslations>();

  register(
    ownerPluginId: string,
    contribution: TranslationContribution,
  ): () => void {
    if (
      contribution.namespace !== ownerPluginId &&
      !contribution.namespace.startsWith(`${ownerPluginId}.`)
    ) {
      throw new Error(
        `Translation namespace must be owned by plugin ${ownerPluginId}`,
      );
    }
    if (this.#entries.has(contribution.namespace)) {
      throw new Error(
        `Translation namespace already registered: ${contribution.namespace}`,
      );
    }
    this.validateResources(contribution);
    this.#entries.set(contribution.namespace, {
      ownerPluginId,
      contribution,
    });

    return () => {
      const current = this.#entries.get(contribution.namespace);
      if (current?.contribution === contribution) {
        this.#entries.delete(contribution.namespace);
      }
    };
  }

  list(): readonly RegisteredTranslations[] {
    return [...this.#entries.values()].sort((left, right) =>
      left.contribution.namespace.localeCompare(right.contribution.namespace),
    );
  }

  private validateResources(contribution: TranslationContribution): void {
    const locales = Object.entries(contribution.resources);
    if (locales.length === 0) {
      throw new Error("Translation contribution must declare a locale");
    }
    for (const [locale, messages] of locales) {
      if (!locale.trim() || Object.keys(messages).length === 0) {
        throw new Error("Translation locales and message maps cannot be empty");
      }
      for (const [key, value] of Object.entries(messages)) {
        if (!key.trim() || !value.trim()) {
          throw new Error("Translation keys and values cannot be empty");
        }
      }
    }
  }
}
