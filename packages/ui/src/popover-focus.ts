/** Put initial focus on the surface, leaving its actions unselected. */
export function focusPopoverSurface(event: Event) {
  event.preventDefault();
  (event.currentTarget as HTMLElement).focus({ preventScroll: true });
}
