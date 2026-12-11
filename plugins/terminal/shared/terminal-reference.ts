const tabUuid = "[\\da-f]{8}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{12}";
const referenceSource = `term_(${tabUuid})`;
const fullReference = new RegExp(`^${referenceSource}$`, "i");
const referenceInText = new RegExp(
  String.raw`(?<![\w/\\-])${referenceSource}(?![\w/\\-]|\.[\w-])`,
  "gi",
);

export const terminalReferenceFocusCommand = "yomni.terminal.reference.focus";

export function terminalReference(tabId: string): string {
  return `term_${tabId}`;
}

export function terminalReferenceTabId(reference: string): string | undefined {
  const match = fullReference.exec(reference);
  return match?.[0] === reference ? match[1]?.toLowerCase() : undefined;
}

export function* terminalReferences(text: string) {
  for (const match of text.matchAll(referenceInText)) {
    const reference = match[0];
    yield { reference, start: match.index, end: match.index + reference.length };
  }
}
