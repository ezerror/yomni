/** An IME may report its commit both in the textarea and as a native input event. */
export function bindTerminalComposition(
  host: HTMLElement,
  textarea: HTMLTextAreaElement,
) {
  let composing = false;
  let pending = false;
  let start = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onStart = () => {
    clearTimeout(timer);
    composing = true;
    pending = false;
    start = textarea.value.length;
  };
  const onEnd = () => {
    if (!composing) return;
    composing = false;
    pending = true;
    // The terminal schedules finalization on the textarea before this listener runs.
    timer = setTimeout(() => {
      pending = false;
    }, 0);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== textarea || event.isComposing || event.keyCode === 229)
      return;
    // A regular key lets xterm finalize any previous composition immediately.
    if (
      !composing &&
      !["Shift", "Control", "Alt", "CapsLock"].includes(event.key)
    )
      pending = false;
  };
  const onInput = (event: Event) => {
    if (
      !(event instanceof InputEvent) ||
      event.target !== textarea ||
      event.inputType !== "insertText" ||
      !event.data ||
      (!composing && !pending)
    )
      return;
    // The textarea is already updated. Keep xterm's composition finalizer as the
    // single reader for those bytes and leave standalone insertText events alone.
    if (textarea.value.slice(start).includes(event.data))
      event.stopPropagation();
  };
  textarea.addEventListener("compositionstart", onStart);
  textarea.addEventListener("compositionend", onEnd);
  host.addEventListener("keydown", onKeyDown, true);
  host.addEventListener("input", onInput, true);
  return () => {
    clearTimeout(timer);
    textarea.removeEventListener("compositionstart", onStart);
    textarea.removeEventListener("compositionend", onEnd);
    host.removeEventListener("keydown", onKeyDown, true);
    host.removeEventListener("input", onInput, true);
  };
}
