export function ignoresShortcut(event: KeyboardEvent) {
  const target = event.target;
  return event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
    Boolean(document.querySelector('dialog[open]')) ||
    (target instanceof HTMLElement &&
      (target.isContentEditable || Boolean(target.closest('input, textarea, select, [role="textbox"]'))));
}
