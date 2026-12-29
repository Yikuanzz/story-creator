let dialogId = 0;

// Both the editor and model tools use the browser's modal top layer.
export function openDialog(html, className = '') {
  const dialog = document.createElement('dialog');
  dialog.className = className;
  dialog.innerHTML = html;
  const heading = dialog.querySelector('h2');
  if (heading) {
    heading.id = `workbench-dialog-${++dialogId}`;
    dialog.setAttribute('aria-labelledby', heading.id);
  }
  const root = dialog.querySelector(':scope > form') ?? dialog;
  const body = document.createElement('div');
  body.className = 'dialog-body';
  const footer = root.querySelector(':scope > .dialog-actions, :scope > .ai-actions:last-child');
  footer?.classList.add('dialog-actions');
  if (footer && root.matches('form') && !footer.querySelector('button[type="button"]')) {
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ai-btn ai-quiet';
    cancel.textContent = '取消';
    cancel.onclick = () => dialog.close();
    footer.prepend(cancel);
  }
  for (const child of [...root.children]) {
    if (child !== footer && !child.matches('.dialog-head')) body.append(child);
  }
  root.insertBefore(body, footer);
  const feedback = document.createElement('div');
  feedback.className = 'dialog-feedback';
  feedback.setAttribute('role', 'alert');
  body.after(feedback);
  dialog.querySelector('[data-dialog-dismiss]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === 'Enter' && event.target.matches('input:not([type])')) {
      const save = dialog.querySelector('[data-dialog-action="save"]');
      if (save) {
        event.preventDefault();
        save.click();
      }
    }
  });
  const field = body.querySelector('input:not([type="checkbox"],[type="hidden"],:disabled), textarea:enabled, select:enabled');
  if (field) field.autofocus = true;
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
