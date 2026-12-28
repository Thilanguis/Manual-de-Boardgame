import { documentGame, documentName, findDocument } from './documents.js';
import { loadPdf, loadRemotePdf } from './pdf.js';

async function thumbnail(repository, game, doc, signal) {
  const source = await repository.getManualSource?.(documentGame(game, doc));
  const pdf = source ? await loadRemotePdf(source, {signal, progressive:true}) : await loadPdf(await repository.getManual(game, { documentId: doc.id, signal }), { signal });
  try {
    const page = await pdf.getPage(1);
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 840 / Math.max(size.width, size.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    signal.throwIfAborted();
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return canvas.toDataURL('image/jpeg', 0.86);
  } finally {
    await pdf.destroy();
  }
}

export function createCoverPicker(repository, select, cover, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'cover-switch';
  button.setAttribute('aria-label', label);
  button.hidden = true;
  const menu = document.createElement('div');
  menu.className = 'cover-options';
  menu.popover = 'auto';
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', label);
  button.popoverTargetElement = menu;
  select.hidden = true;
  select.after(button, menu);
  let game, key, controller;
  const previews = new Map();
  let queue = Promise.resolve();

  async function paint(image, id) {
    const current = controller;
    image.hidden = true;
    image.removeAttribute('src');
    image.dataset.document = id;
    if (!previews.has(id)) {
      if (id) {
        const doc = findDocument(game, id);
        const task = queue.then(() => {
          current.signal.throwIfAborted();
          return thumbnail(repository, game, doc, current.signal);
        });
        queue = task.catch(() => {});
        previews.set(id, task);
      } else previews.set(id, repository.getCoverURL?.(game));
    }
    let url;
    try {
      url = await previews.get(id);
    } catch {
      if (current === controller) previews.delete(id);
    }
    if (current.signal.aborted || image.dataset.document !== id || !repository.session.canRead) return;
    if (!url && id) url = await repository.getCoverURL?.(game).catch(() => '');
    if (current.signal.aborted || image.dataset.document !== id || !url || !repository.session.canRead) return;
    image.src = url;
    image.hidden = false;
  }

  function reset() {
    controller?.abort();
    previews.clear();
    queue = Promise.resolve();
    key = game = null;
    menu.hidePopover();
    window.removeEventListener('resize', position);
    menu.replaceChildren();
    cover.removeAttribute('src');
    cover.hidden = button.hidden = true;
  }

  function update(next) {
    const signature = JSON.stringify([next.id, next.cover, Array.from(select.options, o => [o.value, o.text, findDocument(next, o.value || undefined)?.manual.sha256])]);
    if (signature !== key) {
      reset();
      key = signature;
      controller = new AbortController();
    }
    game = next;
    button.hidden = select.options.length < 2;
    button.title = label + ' · ' + (select.selectedOptions[0]?.text || next.title);
    if (cover.dataset.document !== select.value || cover.hidden) void paint(cover, select.value);
  }

  function position() {
    const rect = button.getBoundingClientRect();
    const x = Math.min(innerWidth - menu.offsetWidth - 10, Math.max(10, (rect.left + rect.right - menu.offsetWidth) / 2));
    const y = rect.bottom + 6 + menu.offsetHeight <= innerHeight - 10 ? rect.bottom + 6 : Math.max(10, rect.top - menu.offsetHeight - 6);
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
  }

  menu.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    menu.replaceChildren();
    for (const option of select.options) {
      const item = document.createElement('button');
      item.type = 'button';
      item.setAttribute('aria-pressed', String(option.selected));
      const image = document.createElement('img');
      image.alt = '';
      const name = document.createElement('span');
      const kind = document.createElement('small');
      kind.textContent = option.value ? 'Expansão' : 'Jogo base';
      name.append(kind, option.value ? documentName(findDocument(game, option.value)) : game.title);
      item.append(image, name);
      item.onclick = () => {
        menu.hidePopover();
        button.focus({ preventScroll: true });
        if (select.value === option.value && !select.dataset.combined) return;
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      };
      menu.append(item);
      void paint(image, option.value);
    }
    requestAnimationFrame(position);
  });
  menu.addEventListener('toggle', () => {
    if (menu.matches(':popover-open')) {
      position();
      window.addEventListener('resize', position);
    } else window.removeEventListener('resize', position);
  });
  return { update, reset, button };
}
