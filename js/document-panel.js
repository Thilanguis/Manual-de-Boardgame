import { confirmAction } from './confirmation.js';
import { MAX_PDF_BYTES } from './pdf-limits.js';
import { DOCUMENT_TYPES, gameDocuments, primaryDocumentId, documentName, expansionLabel, fillGameScope } from './documents.js';
import { inspectPdf } from './pdf.js';
import { PREPARATION_LABELS } from './preparation-queue.js';
import { createDocumentOrder } from './document-order.js';
const el = (tag, text) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
};
function searchNotice(job, blocked) {
  if (['attention', 'quota', 'waiting_index'].includes(job.knowledgeStatus)) return ' · Confira o guia na aba Regras';
  if (job.state === 'partial') return ' · Busca parcial';
  if (job.state === 'ready') return '';
  if (blocked || job.state === 'paused') return ' · Preparo pausado';
  return job.state === 'attention' ? ' · Falha na preparação' : '';
}
export function createDocumentPanel({ root, readRoot, repository, queue, openManual, onNotice, onSaved, onScope }) {
  let game,
    sequence = 0,
    busy = false,
    pendingRemovals = [],
    pendingLinks = [],
    pendingLoad = 0,
    deferredRender = false,
    controller;
  const ordering = createDocumentOrder({
    root: readRoot,
    permitted: () => !!game && repository.session.canRead && repository.session.isOwner && !busy,
    onEnd: () => {
      if (deferredRender)
        queueMicrotask(() => {
          if (deferredRender && !busy) render();
        });
    },
    commit: async (ids, initial) => {
      const target = game;
      if (
        !target ||
        initial.join() !==
          gameDocuments(target)
            .map((doc) => doc.id)
            .join()
      )
        return;
      await run(async () => {
        const next = await repository.reorderDocuments(target, ids);
        if (game?.id === target.id) game = next;
        onSaved(next);
        onNotice('Ordem dos PDFs salva para todos os usuários.');
      });
    },
  });
  const button = (text, action) => {
    const b = el('button', text);
    b.type = 'button';
    b.className = 'button secondary small';
    b.disabled = busy;
    b.onclick = () => void run(action);
    return b;
  };
  async function run(action) {
    if (busy) return;
    busy = true;
    controller = new AbortController();
    const token = sequence;
    render();
    try {
      await action();
    } catch (error) {
      if (token === sequence) onNotice(error.message);
    } finally {
      busy = false;
      controller = null;
      if (token === sequence) render();
    }
  }
  async function saved(next, uploaded = false) {
    game = next;
    await queue.update([...(repository.games || []).filter((g) => g.id !== next.id), next], { newManuals: uploaded ? [next] : [] });
    onSaved(next);
    if (repository.fileWarning) {
      onNotice(repository.fileWarning);
      repository.fileWarning = '';
    }
  }
  async function addFiles(target, files, { types = {} } = {}) {
    let latest = target;
    const failures = [];
    for (const [i, file] of [...files].entries()) {
      if (!repository.session.canEdit) throw new Error('Sua conta não pode adicionar documentos.');
      try {
        const info = await inspectPdf(file, { maxBytes: MAX_PDF_BYTES, signal: controller?.signal });
        if (gameDocuments(latest).some((doc) => doc.manual.sha256 === info.manual.sha256)) throw new Error('Este PDF já está vinculado ao jogo.');
        const doc = { id: crypto.randomUUID(), name: file.name.replace(/\.pdf$/i, '').slice(0, 160), documentType: types[i] || 'complemento', language: info.language, edition: info.edition || '', manual: info.manual };
        latest = await repository.saveDocument(latest, doc, file);
      } catch (error) {
        failures.push(`${file.name}: ${error.message}`);
      }
    }
    if (latest !== target) await saved(latest, true);
    if (failures.length) onNotice(`Jogo preservado. Não foi possível adicionar: ${failures.join(' · ')}`);
    return { game: latest, failures };
  }
  async function finishLinks() {
    ++pendingLoad;
    const result = await repository.finishPendingDocumentLinks(game);
    ++pendingLoad;
    pendingLinks = await repository.pendingDocumentLinks(result.game);
    await saved(result.game, gameDocuments(result.game).length > gameDocuments(game).length);
    if (result.failures.length) onNotice(result.failures.join(' · '));
  }
  function render() {
    if (ordering.active() && repository.session.canRead && repository.session.isOwner && !busy) {
      deferredRender = true;
      return;
    }
    deferredRender = false;
    ordering.reset();
    root.replaceChildren();
    readRoot?.replaceChildren();
    if (!game || !repository.session.canRead) return;
    root.className = 'document-list';
    const documents = gameDocuments(game),
      blocked = queue.blockedReason?.() || '';
    const expansionCount = expansionLabel(game);
    const picker = document.getElementById('detail-document');
    if (picker) {
      fillGameScope(picker, game, picker.dataset.gameId === game.id ? picker.value : '');
      picker.dataset.gameId = game.id;
      onScope?.(game);
    }
    const badge = document.getElementById('detail-expansions');
    if (badge) {
      badge.hidden = !expansionCount;
      badge.textContent = expansionCount;
    }
    if (repository.session.isOwner && documents.length > 1) ordering.mount();
    for (const doc of documents) {
      const principal = doc.id === primaryDocumentId(game);
      const name = documentName(doc);
      const row = el('div');
      row.className = 'document-reading-row';
      row.dataset.readDocumentId = doc.id;
      row.dataset.kind = doc.documentType;
      const info = el('div');
      info.className = 'document-reading-info';
      const title = el('strong', name);
      title.title = doc.manual.name || name;
      info.append(
        title,
        el(
          'p',
          `${principal ? 'Manual principal' : DOCUMENT_TYPES[doc.documentType] || 'Complemento'} · ${{ 'pt-BR': 'Português', pt: 'Português', en: 'Inglês', fr: 'Francês' }[doc.language] || 'Idioma não identificado'} · ${doc.manual.pages} ${doc.manual.pages === 1 ? 'página' : 'páginas'}`,
        ),
      );
      if (repository.session.isOwner && documents.length > 1) {
        row.append(ordering.handle(row, { id: doc.id, name }, busy));
      }
      row.append(info);
      if (documents.length > 1) {
        const read = button('Ler documento', () => openManual(game, { documentId: doc.id }));
        read.setAttribute('aria-label', `Ler documento: ${name}`);
        row.append(read);
      }
      readRoot?.append(row);
    }
    if (!repository.session.canEdit && !repository.session.canDelete) return;
    const heading = el('h3', documents.length === 1 ? '1 arquivo' : `${documents.length} arquivos`);
    root.append(heading);
    if (repository.session.canEdit && pendingLinks.length) {
      const pending = el('article');
      pending.className = 'document-link-pending';
      pending.append(el('strong', `${pendingLinks.length} ${pendingLinks.length === 1 ? 'PDF aguarda' : 'PDFs aguardam'} concluir o cadastro`));
      for (const entry of pendingLinks) pending.append(el('p', entry.document.name));
      pending.append(button('Concluir cadastro dos PDFs', finishLinks));
      root.append(pending);
      const notice = el('div');
      notice.className = 'document-link-pending';
      notice.append(el('p', 'Há PDFs enviados com cadastro pendente.'), button('Concluir cadastro dos PDFs', finishLinks));
      readRoot?.append(notice);
    }
    if (blocked) {
      root.append(el('p', blocked));
      const diagnostic = el('details');
      diagnostic.append(el('summary', 'Detalhes da conexão'), el('p', repository.session.cacheError || repository.session.storageStatus?.error || 'A conexão dos documentos precisa ser atualizada.'));
      root.append(
        diagnostic,
        button('Tentar novamente', async () => {
          await repository.retryPreparation?.();
          await queue.update(repository.games || [game]);
        }),
      );
    }
    for (const doc of documents) {
      const row = el('article');
      row.className = 'document-row';
      row.dataset.documentId = doc.id;
      const job = queue.entries().find((j) => j.gameId === game.id && j.documentId === doc.id && j.sourceHash === doc.manual.sha256);
      const info = el('div');
      info.className = 'document-file-info';
      const kind = el('small', DOCUMENT_TYPES[doc.documentType] || 'Complemento');
      if (doc.id === primaryDocumentId(game)) kind.append(el('span', ' · Principal'));
      const languageName = { 'pt-BR': 'Português', pt: 'Português', en: 'Inglês', fr: 'Francês' }[doc.language];
      const pages = `${doc.manual.pages} ${doc.manual.pages === 1 ? 'página' : 'páginas'}`;
      const metadata = el('small', [pages, languageName, doc.edition].filter(Boolean).join(' · '));
      info.append(kind, el('strong', documentName(doc)), metadata);
      row.append(info);
      const preparation = el('div');
      preparation.className = 'document-preparation';
      const paused = blocked && job && !['ready', 'partial'].includes(job.state);
      if (job) {
        const badge = el('small', `${PREPARATION_LABELS[paused ? 'paused' : job.state]}${!paused && job.total && ['analyzing', 'ocr'].includes(job.state) && repository.session.canEdit ? ` · ${job.current} de ${job.total} páginas` : ''}`);
        badge.dataset.preparationStatus = doc.id;
        preparation.append(badge);
        if (!paused && ['analyzing', 'ocr', 'translating'].includes(job.state) && repository.session.canEdit) {
          const progress = el('progress');
          progress.max = job.total || 1;
          progress.value = job.current || 0;
          preparation.append(progress);
        }
        const reason = el('p', repository.session.canEdit && !paused ? job.error || (job.state === 'paused' ? 'Pausado por você.' : '') : '');
        reason.dataset.preparationReason = doc.id;
        reason.hidden = !reason.textContent;
        preparation.append(reason);
        if (job.translationPending) preparation.append(el('p', doc.language === 'other' ? 'Confirme o idioma para preparar a tradução.' : 'Tradução pendente. O original continua disponível.'));
        const warning = el('span', searchNotice(job, blocked));
        warning.className = 'document-warning';
        metadata.append(warning);
      }
      const actions = el('div');
      actions.className = 'document-actions';
      if (repository.session.canEdit) {
        const settings = el('details');
        const summary = el('summary', 'Opções do PDF');
        summary.setAttribute('aria-label', `Opções do PDF: ${documentName(doc)}`);
        settings.append(summary);
        const name = el('input');
        name.value = doc.name;
        name.maxLength = 160;
        name.setAttribute('aria-label', 'Nome do documento');
        const type = el('select');
        type.setAttribute('aria-label', 'Tipo de documento');
        for (const [value, label] of Object.entries(DOCUMENT_TYPES)) {
          const option = el('option', label);
          option.value = value;
          option.selected = value === doc.documentType;
          type.append(option);
        }
        const edition = el('input');
        edition.value = doc.edition || '';
        edition.maxLength = 100;
        edition.setAttribute('aria-label', 'Edição do documento');
        const language = el('select');
        language.setAttribute('aria-label', 'Idioma do documento');
        for (const value of ['pt-BR', 'en', 'fr', 'other']) {
          const option = el('option', { 'pt-BR': 'Português', en: 'Inglês', fr: 'Francês', other: 'Não identificado' }[value]);
          option.value = value;
          option.selected = value === (languageName ? (doc.language === 'pt' ? 'pt-BR' : doc.language) : 'other');
          language.append(option);
        }
        const fields = el('div');
        fields.className = 'document-fields';
        for (const [caption, control] of [
          ['Nome do PDF', name],
          ['Tipo', type],
          ['Edição', edition],
          ['Idioma', language],
        ]) {
          const label = el('label', caption);
          label.append(control);
          fields.append(label);
        }
        const save = button('Salvar alterações', async () => saved(await repository.saveDocument(game, { ...doc, name: name.value.trim(), documentType: type.value, edition: edition.value.trim(), language: language.value })));
        save.className = 'button primary small';
        const replace = el('input');
        replace.type = 'file';
        replace.accept = 'application/pdf';
        replace.setAttribute('aria-label', `Substituir ${doc.name}`);
        replace.onchange = async () => {
          const file = replace.files[0];
          replace.value = '';
          if (!file || busy) return;
          const token = sequence;
          const accepted = await confirmAction({
            title: 'Substituir PDF?',
            files: { 'PDF atual': doc.manual.name || doc.name, 'Novo PDF': file.name },
            message: 'O Acervo vai preparar a busca e o guia de regras para o novo arquivo. Os demais PDFs serão mantidos.',
            accept: 'Substituir PDF',
          });
          if (!accepted || token !== sequence || !repository.session.canEdit) return;
          await run(async () => {
            const info = await inspectPdf(file, { maxBytes: MAX_PDF_BYTES, signal: controller.signal });
            if (token !== sequence || !repository.session.canEdit) return;
            await saved(await repository.saveDocument(game, { ...doc, expectedSourceHash: doc.manual.sha256, manual: info.manual, language: info.language }, file), true);
          });
        };
        replace.hidden = true;
        const replaceButton = el('button', 'Substituir PDF');
        replaceButton.type = 'button';
        replaceButton.className = 'button secondary small';
        replaceButton.disabled = busy;
        replaceButton.onclick = () => replace.click();
        actions.append(replaceButton, replace);
        settings.append(actions, fields, save);
        row.append(settings);
        if (repository.session.isOwner && doc.id !== primaryDocumentId(game)) actions.append(button('Tornar principal', async () => saved(await repository.setPrimaryDocument(game, doc.id))));
        const pause = button('Pausar', () => queue.pause(game, doc)),
          resume = button(job?.state === 'partial' ? 'Tentar novamente' : 'Retomar', () => queue.resume(game, doc, { retryFailed: job?.state === 'partial' }));
        pause.dataset.preparationAction = 'pause';
        resume.dataset.preparationAction = 'resume';
        pause.hidden = !!blocked || !job || !['analyzing', 'ocr', 'translating'].includes(job.state);
        resume.hidden = !!blocked || !job || !['paused', 'attention', 'partial'].includes(job.state);
        preparation.append(pause, resume);
        if (job) settings.append(preparation);
        if (repository.session.canDelete && gameDocuments(game).length > 1 && doc.id !== primaryDocumentId(game)) {
          const remove = el('button', 'Remover PDF');
          remove.type = 'button';
          remove.className = 'button secondary small';
          remove.disabled = busy;
          remove.onclick = async () => {
            const token = sequence;
            const accepted = await confirmAction({
              title: 'Remover PDF?',
              message: 'O arquivo “' + doc.name + '” será removido deste jogo. Os demais PDFs serão mantidos.',
              accept: 'Remover PDF',
            });
            if (!accepted || token !== sequence || !repository.session.canDelete) return;
            await run(async () => {
              const current = gameDocuments(game).find((item) => item.id === doc.id);
              if (!current || current.manual.sha256 !== doc.manual.sha256 || doc.id === primaryDocumentId(game)) throw new Error('A lista de PDFs mudou. Confira os arquivos antes de remover.');
              await saved(await repository.removeDocument(game, doc.id));
            });
          };
          actions.append(remove);
        }
      } else if (job) row.append(preparation);
      root.append(row);
    }
    if (repository.session.canEdit && gameDocuments(game).length < 12) {
      const label = el('button', 'Adicionar PDFs');
      label.type = 'button';
      label.disabled = busy;
      label.className = 'button primary small add-documents';
      label.setAttribute('aria-label', 'Adicionar PDFs');
      const input = el('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = 'application/pdf';
      input.disabled = busy;
      input.onchange = () => void run(() => addFiles(game, input.files));
      input.hidden = true;
      input.setAttribute('aria-label', 'Adicionar PDFs');
      label.onclick = () => input.click();
      const actions = el('div');
      actions.className = 'add-documents';
      const expansion = el('button', 'Adicionar expansão');
      expansion.type = 'button';
      expansion.className = 'button secondary small';
      expansion.disabled = busy;
      expansion.onclick = () => {
        const picker = el('input');
        picker.type = 'file';
        picker.accept = input.accept;
        picker.multiple = true;
        const target = game;
        const token = sequence;
        picker.onchange = () => {
          if (token !== sequence || !repository.session.canEdit) return;
          const files = Array.from(picker.files);
          void run(() => addFiles(target, files, { types: files.map(() => 'expansao') }));
        };
        picker.click();
      };
      actions.append(label, input, expansion);
      const help = el('small', 'Use “Adicionar PDFs” para guias, cartas e traduções. Cada PDF adicionado como expansão terá uma consulta separada.');
      help.className = 'document-type-help';
      heading.after(actions, help);
    }
    if (repository.session.canDelete && pendingRemovals.length) {
      const pending = el('details');
      pending.className = 'document-management';
      pending.open = true;
      pending.append(
        el('summary', 'Remoções pendentes'),
        el('p', 'Os documentos já foram retirados do jogo. Falta concluir a limpeza dos arquivos.'),
        button('Concluir remoções', async () => {
          await saved(await repository.retryDocumentRemovals(game));
          pendingRemovals = await repository.pendingDocumentRemovals(game);
        }),
      );
      root.append(pending);
    }
  }
  return {
    addFiles,
    refresh() {
      if (busy || ordering.active()) return;
      if (root.querySelector('details[open]') || (root.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName))) {
        const blocked = queue.blockedReason?.() || '';
        for (const row of root.querySelectorAll('[data-document-id]')) {
          const job = queue.entries().find((j) => j.gameId === game?.id && j.documentId === row.dataset.documentId);
          const badge = row.querySelector('[data-preparation-status]');
          const warning = row.querySelector('.document-warning');
          if (warning && job) warning.textContent = searchNotice(job, blocked);
          if (badge && job)
            badge.textContent =
              PREPARATION_LABELS[blocked && !['ready', 'partial'].includes(job.state) ? 'paused' : job.state] +
              (!blocked && job.total && ['analyzing', 'ocr'].includes(job.state) && repository.session.canEdit ? ` · ${job.current} de ${job.total} páginas` : '');
          const reason = row.querySelector('[data-preparation-reason]');
          if (reason && job) {
            reason.textContent = repository.session.canEdit ? (blocked && !['ready', 'partial'].includes(job.state) ? '' : job.error || (job.state === 'paused' ? 'Pausado por você.' : '')) : '';
            reason.hidden = !reason.textContent;
          }
          const progress = row.querySelector('progress');
          if (progress && job) {
            progress.hidden = !!blocked || !['analyzing', 'ocr', 'translating'].includes(job.state);
            progress.max = job.total || 1;
            progress.value = job.current || 0;
          }
          const pause = row.querySelector('[data-preparation-action=pause]'),
            resume = row.querySelector('[data-preparation-action=resume]');
          if (pause) pause.hidden = !!blocked || !job || !['analyzing', 'ocr', 'translating'].includes(job.state);
          if (resume) {
            resume.hidden = !!blocked || !job || !['paused', 'attention', 'partial'].includes(job.state);
            resume.textContent = job?.state === 'partial' ? 'Tentar novamente' : 'Retomar';
          }
        }
        return;
      }
      render();
    },
    open(next) {
      if (ordering.active()) {
        const signature = (record) => JSON.stringify([primaryDocumentId(record), gameDocuments(record).map((doc) => [doc.id, doc.name, doc.documentType, doc.language, doc.manual.sha256, doc.manual.pages])]);
        if (game?.id === next.id && signature(game) === signature(next)) {
          game = next;
          deferredRender = true;
          return;
        }
        ordering.reset();
        if (game?.id === next.id) onNotice('A lista de PDFs mudou em outra sessão. Confira a nova lista antes de ordenar.');
      }
      if (game?.id !== next.id) {
        ++sequence;
        pendingLinks = [];
      }
      game = next;
      queue.observeGame?.(next);
      render();
      const token = sequence;
      const load = ++pendingLoad;
      if (repository.session.canEdit && repository.pendingDocumentLinks)
        void repository
          .pendingDocumentLinks(next)
          .then((entries) => {
            if (token !== sequence || load !== pendingLoad || game?.id !== next.id) return;
            pendingLinks = entries;
            if (!busy) render();
          })
          .catch((error) => onNotice(error.message));
      if (repository.session.canDelete && (repository.mode !== 'firebase' || repository.session.storageStatus?.documentRemovalProtocol >= 2))
        void repository
          .pendingDocumentRemovals?.(next)
          .then((items) => {
            if (token === sequence && game?.id === next.id) {
              pendingRemovals = items;
              if (!busy) render();
            }
          })
          .catch((error) => onNotice(error.message));
    },
    close() {
      deferredRender = false;
      ordering.reset();
      ++sequence;
      controller?.abort();
      game = null;
      queue.observeGame?.(null);
      pendingRemovals = [];
      pendingLinks = [];
      root.replaceChildren();
      readRoot?.replaceChildren();
    },
    isBusy: () => busy,
  };
}
