import { findDocument, documentGame, documentName, primaryDocumentId, gameDocuments } from './documents.js';
import { normalizeText } from './model.js';
import { analyzePdf, indexMatches } from './pdf-index.js';
import { lessonParts, lessonChapters, missingParts, lessonDocuments } from './lesson-model.js';
import { createNarration } from './narration.js';
import { observeKnowledge } from './knowledge-observer.js';
import { confirmAction } from './confirmation.js';
import { guideIdentity } from './rules-maintenance.js';

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
export function createLesson(repository, reader, onEditionChange) {
  const $ = (id) => document.getElementById('lesson' + id);
  const dialog = $(''),
    list = $('-chapters'),
    bar = $('-player'),
    modes = $('-modes'),
    status = $('-status'),
    options = $('-expansions'),
    regenerate = $('-update'),
    manual = $('-manual');
  let game,
    doc,
    observer,
    controller,
    mode,
    chapters = [],
    parts = [],
    current = 0,
    sequence = 0,
    expansion = false,
    warning = '',
    sources = [];
  const player = createNarration(bar, {
    start: () => play(current),
    finish() {
      if (mode !== 'steps' && current + 1 < chapters.length) play(current + 1);
      else if (current + 1 < chapters.length) player.reset('Quando estiver pronto, avance para a próxima etapa.');
      else player.reset('Fim da explicação');
    },
  });
  function clear() {
    sequence++;
    controller?.abort();
    observer?.close();
    observer = null;
    player.reset();
    bar.hidden = true;
    list.replaceChildren();
    options.replaceChildren();
    regenerate.onclick = null;
    regenerate.hidden = true;
    warning = '';
    sources = [];
    status.textContent = $('-title').textContent = '';
    game = doc = null;
    parts = [];
    chapters = [];
  }
  function close() {
    clear();
    if (dialog.open) dialog.close();
  }
  dialog.addEventListener('close', () => {
    if (!dialog.open) clear();
  });
  function openPage(page, source = doc) {
    if (!source || !doc || !repository.session.canRead) return;
    const target = game,
      options = { documentId: source.id, sourceHash: source.manual.sha256, page };
    close();
    void reader.open(target, options);
  }
  manual.onclick = () => openPage();
  function select(i) {
    current = i;
    for (const [n, section] of [...list.children].entries()) {
      section.open = i === n;
    }
    const section = list.children[i];
    if (section) section.querySelector('summary').scrollIntoView({ block: 'nearest' });
    if (!player.active) player.reset((mode === 'steps' ? 'Etapa ' : 'Capítulo ') + (i + 1) + ' de ' + chapters.length);
  }
  function play(i) {
    if (!chapters[i] || !repository.session.canRead || !dialog.open) return;
    select(i);
    const { items, intro } = chapters[i];
    const first = i === 0 ? (expansion ? 'Vamos conhecer ' + documentName(doc) + '. ' : 'Vamos aprender a jogar ' + game.title + '. ') : '';
    const lines = items
      .map((item, n) => {
        if (items[n - 1]?.documentId === item.documentId || expansion) return item.text;
        if (item.helper) return 'Segundo o guia ' + item.sourceName + '. ' + item.text;
        return item.text;
      })
      .join('\n\n');
    player.play(first + (i === 0 && warning ? warning.trim() + ' ' : '') + intro + ' ' + lines, (mode === 'steps' ? 'Etapa ' : 'Capítulo ') + (i + 1) + ' de ' + chapters.length);
  }
  function render() {
    player.reset();
    current = 0;
    list.replaceChildren();
    chapters = lessonChapters(parts, mode, expansion);
    bar.hidden = !chapters.length;
    for (const b of modes.children) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    if (!chapters.length) {
      status.textContent = 'Ainda não há conteúdo para este modo. Tente a explicação completa ou abra o manual.';
      return;
    }
    const missing = missingParts(
      parts.filter((p) => !p.extra && !p.helper),
      expansion,
    );
    const words = chapters.flatMap((c) => c.items).reduce((total, item) => total + item.text.split(/\s+/).length, 0);
    status.textContent =
      (mode === 'steps' ? 'A narração pausa ao fim de cada etapa. Avance quando a mesa estiver pronta.' : 'Cerca de ' + Math.max(1, Math.round(words / 140)) + ' min de áudio.') +
      (missing.length ? ' Guia parcial. Faltam ' + missing.join(', ') + '.' : '');
    status.textContent += warning;
    for (const [i, chapter] of chapters.entries()) {
      const section = el('details', ''),
        summary = el('summary', '');
      summary.append(el('span', String(i + 1).padStart(2, '0')), el('strong', chapter.title));
      section.append(summary);
      for (const [n, item] of chapter.items.entries()) {
        if (item.helper && item.documentId !== chapter.items[n - 1]?.documentId) section.append(el('div', 'Apoio · ' + item.sourceName, 'lesson-source'));
        if (chapter.items.length > 1 && item.title && normalizeTitle(item.title) !== normalizeTitle(chapter.title)) section.append(el('h3', item.title));
        section.append(el('p', item.text));
        const link = el('button', item.origin + ' · Ver pág. ' + item.page, 'text-button');
        link.onclick = () => openPage(item.page, findDocument(game, item.documentId));
        section.append(link);
      }
      const actions = el('div', '', 'lesson-actions');
      if (i + 1 < chapters.length && mode === 'steps') {
        const next = el('button', 'Próxima etapa →', 'button secondary small');
        next.onclick = () => {
          player.reset();
          select(i + 1);
        };
        actions.append(next);
      }
      if (actions.childElementCount) section.append(actions);
      section.ontoggle = () => {
        if (section.isConnected && section.open && i !== current) {
          player.reset();
          select(i);
        }
      };
      list.append(section);
    }
    select(0);
    dialog.scrollTop = 0;
  }
  const normalizeTitle = (s) => s.trim().toLowerCase();
  for (const b of modes.children)
    b.onclick = () => {
      mode = b.dataset.mode;
      render();
    };
  function open(target, documentId) {
    if (!repository.session.canRead) return;
    clear();
    game = target;
    doc = findDocument(game, documentId || primaryDocumentId(game));
    if (!doc) return clear();
    const primary = findDocument(target);
    const choices = gameDocuments(target).filter((d) => d.documentType === 'expansao');
    if (primary && primary.documentType !== 'expansao') choices.unshift(primary);
    if (!choices.length) return clear();
    $('-scope').hidden = choices.length < 2;
    mode = 'full';
    dialog.showModal();
    controller = new AbortController();
    const { signal } = controller;
    const token = sequence;
    const active = () => token === sequence && dialog.open && repository.session.canRead;
    const indexes = new Map();
    let guide,
      record,
      failed = false,
      revision = 0,
      submitting = false;
    const canGenerate = () => {
      const health = repository.session.storageStatus;
      return (
        repository.session.canEdit &&
        repository.generateKnowledge &&
        health?.rulesGuideProtocol >= 2 &&
        health.manualKnowledgeProtocol >= 1 &&
        health.manualAiEnabled === true &&
        !['pending_configuration', 'pending_authorization', 'waiting_index'].includes(record?.status)
      );
    };
    regenerate.onclick = async () => {
      const id = revision;
      if (!canGenerate() || submitting || regenerate.hidden || !active()) return;
      const accepted = await confirmAction({ title: 'Atualizar o guia de regras?', message: 'O Gemini vai analisar os PDFs deste jogo e das expansões. A análise usa a cota de IA e mantém as correções salvas.', accept: 'Atualizar guia' });
      if (!accepted || !active() || id !== revision || !canGenerate()) return;
      submitting = regenerate.disabled = true;
      player.reset();
      status.textContent = 'Atualizando as explicações com o Gemini…';
      try {
        const saved = await repository.generateKnowledge(target, { rulesOnly: true, force: true, expectedIdentity: guideIdentity(target) });
        if (active()) observer.update(saved);
      } catch (error) {
        if (!active()) return;
        if (error.record) observer.update(error.record);
        else if (id === revision) status.textContent = 'Não foi possível atualizar o guia. As explicações anteriores continuam disponíveis.';
      } finally {
        submitting = false;
        if (active()) regenerate.disabled = false;
      }
    };
    const optional = async (fn) => {
      try {
        return await fn();
      } catch {
        failed = true;
      }
    };
    async function collect(source, valid) {
      let index = indexes.get(source.id);
      let next = lessonParts(target, source, { knowledge: record?.knowledge, guide, index });
      const extra = source.documentType === 'expansao';
      const main = source.id === primaryDocumentId(target);
      const needIndex = extra ? !next.some((p) => ['acoes', 'turnos'].includes(p.topic)) || !next.some((p) => p.topic === 'preparacao') : main ? missingParts(next, false).length : !next.length && ['faq', 'errata'].includes(source.documentType);
      if (!index && needIndex) {
        index = await optional(() => repository.getTechnicalIndex?.(target, source));
        if (!valid()) return [];
        const view = documentGame(target, source);
        if ((main || extra) && !failed && !next.length && !indexMatches(index, view) && record?.status !== 'running' && repository.getDocumentManual && /^[a-f0-9]{64}$/i.test(source.manual.sha256)) {
          status.textContent = 'Organizando as páginas do manual…';
          index = await optional(async () => {
            const file = await repository.getDocumentManual(target, source, { signal });
            signal.throwIfAborted();
            return analyzePdf(file, view, { signal });
          });
          if (!valid()) return [];
        }
        if (indexMatches(index, view)) indexes.set(source.id, index);
        next = lessonParts(target, source, { knowledge: record?.knowledge, guide, index });
      }
      return next;
    }
    async function prepare(id) {
      const valid = () => active() && id === revision;
      const next = [],
        missing = [],
        literal = [],
        seen = new Set();
      for (const source of sources) {
        const items = await collect(source, valid);
        if (!valid()) return;
        if (source.documentType === 'expansao') {
          const rules = items.filter((p) => !['componentes', 'preparacao', 'objetivo'].includes(p.topic));
          if (!rules.length) missing.push(documentName(source));
          else if (rules.every((p) => p.origin.includes('PDF'))) literal.push(documentName(source));
        }
        for (const item of items) {
          const key = normalizeText(item.text);
          if (item.helper && seen.has(key)) continue;
          seen.add(key);
          next.push(item);
        }
      }
      if (!valid() || player.active) return;
      warning = missing.length ? ' Regras de partida incompletas para ' + missing.join(', ') + '. Confira o manual.' : '';
      if (literal.length) warning += ' Para ' + literal.join(', ') + ', usamos trechos do PDF.';
      const quota = record?.status === 'quota' && record.retryAt > Date.now();
      const running = record?.status === 'running';
      regenerate.hidden = !(missing.length || literal.length) || !canGenerate() || running || quota;
      regenerate.disabled = submitting;
      const notices = { waiting_index: 'Os PDFs ainda estão sendo preparados.', running: 'O Gemini está preparando as explicações.', attention: 'A última análise não foi concluída.' };
      const notice = quota ? 'A cota do Gemini está esgotada. Tente atualizar mais tarde.' : notices[record?.status];
      if (notice) warning += ' ' + notice;
      if (!next.length) {
        list.replaceChildren();
        parts = [];
        chapters = [];
        modes.hidden = bar.hidden = true;
        status.textContent = notice
          ? notice
          : failed
            ? 'Não foi possível carregar o roteiro. Tente novamente ou abra o manual.'
            : 'Ainda não há explicações em português com páginas confirmadas para este manual. Abra o PDF para ouvir o texto disponível.';
        return;
      }
      parts = next;
      modes.hidden = false;
      render();
    }
    let ready = false;
    async function update() {
      if (!ready || !active() || player.active || !sources.length) return;
      const id = ++revision;
      try {
        await prepare(id);
      } catch {
        if (active() && id === revision) status.textContent = 'Não foi possível atualizar a explicação.';
      }
    }
    function change(source) {
      revision++;
      regenerate.hidden = true;
      warning = '';
      player.reset();
      parts = [];
      chapters = [];
      list.replaceChildren();
      bar.hidden = modes.hidden = true;
      doc = source;
      expansion = doc.documentType === 'expansao';
      for (const button of options.children) button.setAttribute('aria-pressed', String(button.value === doc.id));
      sources = lessonDocuments(target, doc.id);
      $('-kind').textContent = expansion ? 'COMO JOGAR · EXPANSÃO' : 'COMO JOGAR';
      $('-title').textContent = expansion ? documentName(doc) : target.title;
      status.textContent = 'Organizando os capítulos…';
      void update();
    }
    for (const source of choices) {
      const button = el('button', source.documentType === 'expansao' ? documentName(source) : 'Jogo base');
      button.type = 'button';
      button.value = source.id;
      button.onclick = () => {
        if (!active() || doc.id === source.id) return;
        change(source);
        onEditionChange?.(target, expansion ? source.id : '');
      };
      options.append(button);
    }
    change(choices.find((source) => source.id === doc.id) || choices[0]);
    observer = observeKnowledge(repository, target, {
      onRecord(value) {
        record = value;
        if (ready && active() && !player.active) void update();
      },
      onError() {
        failed = true;
      },
    });
    void Promise.all([observer.refresh(), optional(() => repository.getGuide?.(target))])
      .then(([, saved]) => {
        if (!active()) return;
        guide = saved;
        ready = true;
        return update();
      })
      .catch(() => {
        if (active()) status.textContent = 'Não foi possível organizar este manual. Tente novamente.';
      });
  }
  return {
    open,
    close,
    refresh() {
      if (dialog.open && !parts.length && modes.hidden && !player.active) void observer?.refresh();
    },
    reconcile(games) {
      if (!game) return;
      const latest = games.find((g) => g.id === game.id);
      const next = findDocument(latest, doc.id);
      const signature = (g) => JSON.stringify([primaryDocumentId(g), gameDocuments(g).map((d) => [d.id, d.name, d.edition, d.documentType, d.manual.sha256])]);
      if (!next || latest.title !== game.title || latest.edition !== game.edition || signature(latest) !== signature(game)) close();
    },
  };
}
