export function confirmAction({ title, message, accept, files }) {
  if (document.getElementById('action-confirmation')) return Promise.resolve(false);
  const dialog = document.createElement('dialog');
  dialog.id = 'action-confirmation';
  dialog.className = 'small-dialog';
  dialog.setAttribute('aria-labelledby', 'confirmation-title');
  dialog.setAttribute('aria-describedby', 'confirmation-body');
  function add(parent, tag, text, className) {
    const item = document.createElement(tag);
    if (className) item.className = className;
    item.textContent = text;
    parent.append(item);
    return item;
  }
  const header = add(dialog, 'div', '', 'dialog-header');
  add(header, 'h2', title).id = 'confirmation-title';
  const close = add(header, 'button', '×', 'icon-button');
  close.setAttribute('aria-label', 'Fechar');
  const body = add(dialog, 'div', '', 'dialog-body');
  body.id = 'confirmation-body';
  if (files) {
    const list = add(body, 'dl', '');
    for (const [label, name] of Object.entries(files)) {
      add(list, 'dt', label);
      add(list, 'dd', name);
    }
  }
  add(body, 'p', message);
  const actions = add(body, 'div', '', 'form-actions');
  const cancel = add(actions, 'button', 'Cancelar', 'button secondary');
  cancel.autofocus = true;
  close.onclick = cancel.onclick = () => dialog.close();
  add(actions, 'button', accept, 'button primary').onclick = () => dialog.close('accepted');
  document.body.append(dialog);
  const parent = document.getElementById('game-management-dialog');
  if (parent?.open) parent.addEventListener('close', closeChild);
  function closeChild() {
    dialog.close();
  }
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.onclose = () => {
      parent?.removeEventListener('close', closeChild);
      dialog.remove();
      resolve(dialog.returnValue === 'accepted');
    };
  });
}
