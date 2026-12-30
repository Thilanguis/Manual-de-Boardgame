import { findDocument, documentGame, primaryDocumentId, gameDocuments, documentName } from './documents.js';
import { fileErrorMessage } from './file-errors.js';
import { denseManual, loadPdf, loadRemotePdf, pdfLibrary } from './pdf.js';
import { pdfSearchText, pdfSearchMatches } from './pdf-search.js';
import { createReaderAudio } from './reader-audio.js';

export function createReader({ repository, getProgress, saveProgress, onAsk, onError }) {
  const el = (id) => document.getElementById(id);
  const reader = el('reader'),
    stage = el('reader-stage'),
    pages = el('reader-pages'),
    search = el('reader-search'),
    input = el('reader-search-input');
  let pdf = null,
    game = null,
    sourceGame = null,
    direction = 0,
    pageNumber = 1,
    zoom = 1;
  let generation = 0,
    sequence = 0,
    pumping = null,
    entries = [],
    returnFocus,
    controller,
    resizeTimer,
    frame,
    progressTimer;
  let searchSequence = 0,
    searchTimer,
    matches = [],
    matchIndex = -1,
    searchedQuery = '',
    textCache = new Map();
  const progressKey = (view = game) => (view.documentId && view.documentId !== 'main' ? `${view.id}:${view.documentId}` : view.id);
  function status(text) {
    el('reader-status').textContent = text;
    el('reader-status').hidden = !text;
  }
  let citation, preview, timing;
  function startTiming() {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return null;
    const start = performance.now(),
      values = { pedidos: 0 };
    const mark = (name) => {
      values[name] ??= Math.round(performance.now() - start);
    };
    return {
      mark,
      track(source) {
        return {
          ...source,
          onResponse(status) {
            values.pedidos++;
            values.status = status;
            mark('primeiraResposta');
          },
          onDownloaded: () => mark('downloadCompleto'),
        };
      },
      finish(reused) {
        mark('paginaVisivel');
        console.info('[Acervo PDF] Tempos desde a abertura (ms)', { ...values, imagemReutilizada: reused });
      },
    };
  }
  function clearPreview() {
    if (!preview) return;
    preview.remove();
    preview = null;
    pages.removeAttribute('data-preview');
  }
  async function previewCover(target, doc, opening) {
    if (doc.id !== 'main' || doc.id !== primaryDocumentId(target) || doc.documentType === 'expansao' || !/^Primeira página do (novo )?PDF$/i.test(target.sources?.cover?.source || '') || !repository.getCoverURL) return;
    try {
      const src = await repository.getCoverURL(target);
      if (!src || opening !== sequence) return;
      const image = new Image();
      image.alt = 'Prévia da primeira página';
      image.className = 'reader-preview';
      image.src = src;
      await image.decode();
      if (opening !== sequence || !repository.session.canRead || pageNumber !== 1 || entries[0]?.page.dataset.painted || entries[0]?.failed) return;
      timing?.mark('previa');
      preview = image;
      pages.dataset.preview = 'true';
      (entries[0]?.page || pages).prepend(image);
      if (entries.length) entries[0].label.textContent = 'Página 1 · Prévia enquanto o PDF carrega';
    } catch {
      // A leitura independe da disponibilidade da capa.
    }
  }
  const ask = el('reader-ask');
  let pressed, lastSavedPage;
  function updateSession(session) {
    if (!session.canRead || preparation?.uid !== session.user?.uid) cancelPreparation();
    if (!session.canRead) {
      audio.close();
      useSession(null);
    }
    ask.hidden = !onAsk || !session.canAskRules || !session.canRead;
  }
  const audio = createReaderAudio({ repository, context: () => ({ pdf, game, sourceGame, entries, pageNumber }), goToPage, selection: () => selectedPassage(Infinity) });
  function selectedPassage(limit = 600) {
    const range = window.getSelection();
    const shell = range?.anchorNode?.parentElement?.closest('.reader-page-shell');
    if (!shell || !pages.contains(shell) || !shell.contains(range.focusNode)) return null;
    const selection = range.toString().trim().slice(0, limit);
    return selection ? { selection, page: Number(shell.dataset.pageNumber) } : null;
  }
  ask.onpointerdown = () => {
    pressed = selectedPassage();
  };
  ask.onpointercancel = () => {
    pressed = null;
  };
  ask.onmousedown = (event) => event.preventDefault();
  ask.onclick = () => {
    if (!pdf || !onAsk || !repository.session.canAskRules) return;
    const ref = pressed || selectedPassage() || { selection: '', page: pageNumber };
    pressed = null;
    audio.close();
    onAsk(sourceGame, { documentId: game.documentId, sourceHash: game.manual.sha256, ...ref });
  };
  function controls() {
    el('reader-listen').disabled = !pdf || !entries.length;
    audio.change(pageNumber);
    ask.disabled = !pdf;
    const total = pdf?.numPages || 0;
    el('page-number').value = pageNumber;
    el('page-number').max = total || 1;
    el('page-number').disabled = !total;
    el('page-total').textContent = `/ ${total || '—'}`;
    el('page-prev').disabled = !total || pageNumber <= 1;
    el('page-next').disabled = !total || pageNumber >= total;
    el('reader-document').disabled = el('reader-search-toggle').disabled = !total;
    el('zoom-fit').textContent = `${Math.round(zoom * 100)}%`;
    stage.classList.toggle('can-pan', zoom > 1);
    el('zoom-fit').setAttribute('aria-pressed', String(zoom === 1));
    const name = game ? documentName(findDocument(sourceGame, game.documentId)) : 'Manual';
    el('reader-subtitle').textContent = total ? `Página ${pageNumber} de ${total} · ${name}` : `Carregando ${name}…`;
  }
  function remember() {
    clearTimeout(progressTimer);
    if (game && pdf && lastSavedPage !== pageNumber) {
      lastSavedPage = pageNumber;
      saveProgress(progressKey(), { page: pageNumber, total: pdf.numPages, lastRead: Date.now() });
    }
  }
  // Reutilize pixels já desenhados somente na mesma sessão, versão e escala.
  const painted = new Map();
  let preparation;
  const pendingPaint = new WeakMap();
  function cancelPreparation() {
    const job = preparation;
    if (!job) return;
    preparation = null;
    clearTimeout(job.expiry);
    job.control.abort();
    job.task?.cancel();
    void job.loaded?.then((doc) => doc?.destroy()).catch(() => {});
  }
  function paintSize(viewport, mobile) {
    const budget = navigator.deviceMemory <= 4 || mobile ? 3000000 : 6000000;
    const dpi = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(budget / (viewport.width * viewport.height)));
    return { width: Math.ceil(viewport.width * dpi), height: Math.ceil(viewport.height * dpi), dpi };
  }
  function draw(page, canvas, viewport, dpi) {
    return page.render({ canvasContext: canvas.getContext('2d'), viewport, transform: dpi === 1 ? null : [dpi, 0, 0, dpi, 0, 0], background: '#ffffff' });
  }
  function prepare(target, documentId = primaryDocumentId(target)) {
    if (!reader.hidden || !repository.session.canRead || !repository.getManualSource || document.hidden || window.innerWidth < 1160 || navigator.deviceMemory <= 4 || navigator.connection?.saveData || /2g|3g/.test(navigator.connection?.effectiveType))
      return;
    const doc = findDocument(target, documentId);
    if (!doc?.manual.sha256 || !denseManual(doc.manual)) return;
    const view = documentGame(target, doc);
    const number = getProgress(progressKey(view))?.page || 1;
    const key = JSON.stringify([view.id, doc.id, view.manual.sha256, number]);
    if (preparation?.key === key) return;
    cancelPreparation();
    for (const cached of painted.keys()) {
      const [id, document, hash, page] = JSON.parse(cached);
      if (id === view.id && document === doc.id && hash === view.manual.sha256 && page === number) return;
    }
    const job = (preparation = { key, view, uid: repository.session.user?.uid, control: new AbortController() });
    job.expiry = setTimeout(cancelPreparation, 30000);
    void pdfLibrary().catch(() => {});
    job.loaded = (async () => {
      const source = (job.source = await repository.getManualSource(view));
      job.control.signal.throwIfAborted();
      if (!source?.signal || source.signal.aborted || !denseManual(source)) return null;
      source.signal.addEventListener(
        'abort',
        () => {
          if (preparation === job) cancelPreparation();
        },
        { once: true, signal: job.control.signal },
      );
      return loadRemotePdf(source, { signal: job.control.signal, onProgress: (...args) => job.progress?.(...args) });
    })().catch(() => null);
    void job.loaded
      .then(async (pdfDoc) => {
        if (preparation !== job) return;
        if (!pdfDoc) return cancelPreparation();
        const page = await pdfDoc.getPage(number);
        if (preparation !== job) return;
        const viewport = page.getViewport({ scale: 1100 / page.getViewport({ scale: 1 }).width });
        const { width, height, dpi } = paintSize(viewport, false);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const task = (job.task = draw(page, canvas, viewport, dpi));
        pendingPaint.set(pdfDoc, { number, canvas, task });
        await task.promise;
      })
      .catch(() => {
        if (preparation === job) cancelPreparation();
      });
  }
  let sessionSignal;
  function dropPainted() {
    for (const canvas of painted.values()) canvas.width = canvas.height = 0;
    painted.clear();
  }
  function useSession(signal) {
    if (sessionSignal === signal) return;
    sessionSignal?.removeEventListener('abort', dropPainted);
    dropPainted();
    sessionSignal = signal;
    signal?.addEventListener('abort', dropPainted, { once: true });
  }
  function stash(entry) {
    if (!entry.paintKey || !entry.canvas.width || !sessionSignal || sessionSignal.aborted || !repository.session.canRead) return;
    const budget = stage.clientWidth < 600 || navigator.deviceMemory <= 4 ? 1500000 : 4000000;
    const canvas = entry.canvas;
    if (canvas.width * canvas.height > budget) return;
    entry.canvas = canvas.cloneNode(false);
    entry.canvas.width = entry.canvas.height = 0;
    canvas.replaceWith(entry.canvas);
    painted.set(entry.paintKey, canvas);
    let pixels = 0;
    for (const [key, item] of [...painted].reverse()) {
      pixels += item.width * item.height;
      if (pixels > budget) {
        item.width = item.height = 0;
        painted.delete(key);
      }
    }
  }
  function release(entry, keepImage = false) {
    entry.task?.cancel();
    entry.textTask?.cancel();
    if (!keepImage) {
      stash(entry);
      entry.paintKey = null;
      entry.canvas.width = entry.canvas.height = 0;
      entry.page.removeAttribute('data-painted');
    }
    entry.layer.replaceChildren();
    entry.textLayer = null;
    entry.ready = false;
    entry.page.removeAttribute('data-rendered');
    if (!entry.task && !entry.textTask) entry.pdfPage?.cleanup();
  }
  function clearHighlights() {
    globalThis.CSS?.highlights?.delete('pdf-search');
    globalThis.CSS?.highlights?.delete('pdf-search-current');
    pages.querySelectorAll('.pdf-search-hit').forEach((node) => node.classList.remove('pdf-search-hit'));
  }
  function highlight() {
    clearHighlights();
    if (search.hidden) return;
    const ranges = [],
      current = [];
    for (const [index, match] of matches.entries()) {
      const entry = entries[match.page - 1];
      if (!entry?.ready) continue;
      const first = entry.textLayer.textDivs[match.first.item],
        last = entry.textLayer.textDivs[match.last.item];
      if (!first?.firstChild || !last?.firstChild) continue;
      if (globalThis.CSS?.highlights && globalThis.Highlight) {
        const range = new Range();
        range.setStart(first.firstChild, match.first.offset);
        range.setEnd(last.firstChild, match.last.end);
        ranges.push(range);
        if (index === matchIndex) current.push(range);
      } else first.classList.add('pdf-search-hit');
    }
    if (globalThis.CSS?.highlights && globalThis.Highlight) {
      CSS.highlights.set('pdf-search', new Highlight(...ranges));
      CSS.highlights.set('pdf-search-current', new Highlight(...current));
    }
  }
  let layoutWidth;
  function availableWidth() {
    const padding = getComputedStyle(stage);
    return Math.max(1, Math.min(1100, stage.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight)));
  }
  function sizeEntry(entry) {
    entry.scale = (layoutWidth / entry.base.width) * zoom;
    entry.page.style.width = `${entry.base.width * entry.scale}px`;
    entry.page.style.height = `${entry.base.height * entry.scale}px`;
    entry.shell.style.width = `${entry.base.width * entry.scale}px`;
  }
  let pendingMatch = null;
  function positionMatch(entry) {
    if (search.hidden || !pendingMatch || matches[matchIndex] !== pendingMatch || pendingMatch.page !== entry.number) return;
    const span = entry.textLayer?.textDivs[pendingMatch.first.item];
    if (span) {
      const bounds = stage.getBoundingClientRect(),
        rect = span.getBoundingClientRect();
      if (rect.left < bounds.left || rect.right > bounds.right) stage.scrollLeft += rect.left - bounds.left - 20;
      stage.scrollTop += span.getBoundingClientRect().top - stage.getBoundingClientRect().top - 80;
      pendingMatch = null;
    }
  }
  async function pump() {
    const token = generation,
      source = pdf;
    if (!source || pumping !== null) return;
    pumping = token;
    try {
      while (token === generation && source === pdf) {
        const entry = entries
          .filter((item) => item.wanted && !item.ready && !item.failed)
          .sort((a, b) => Number(b.visible) - Number(a.visible) || Math.abs(a.number - pageNumber) - Math.abs(b.number - pageNumber) || direction * (b.number - a.number))[0];
        if (!entry) break;
        let buffer;
        try {
          const page = await source.getPage(entry.number);
          if (token !== generation) break;
          if (!entry.wanted) continue;
          entry.pdfPage = page;
          entry.base = page.getViewport({ scale: 1 });
          sizeEntry(entry);
          const viewport = page.getViewport({ scale: entry.scale });
          // Até ~24 MB por canvas; apenas páginas visíveis e vizinhas têm pixels alocados.
          const { width, height, dpi } = paintSize(viewport, stage.clientWidth < 600);
          // Preserve a imagem anterior até a nova resolução estar completa.
          const key = game.manual.sha256 && JSON.stringify([game.id, game.documentId, game.manual.sha256, entry.number, width, height]);
          buffer = painted.get(key);
          const warm = pendingPaint.get(source);
          if (warm) {
            pendingPaint.delete(source);
            if (!buffer && warm.number === entry.number && warm.canvas.width === width && warm.canvas.height === height) {
              entry.task = warm.task;
              await warm.task.promise;
              buffer = warm.canvas;
              if (entry.canvas.id) buffer.id = entry.canvas.id;
              buffer.setAttribute('aria-label', entry.canvas.getAttribute('aria-label'));
            } else warm.task.cancel();
          }
          const reused = !!buffer;
          if (reused) painted.delete(key);
          else {
            buffer = entry.canvas.cloneNode(false);
            buffer.width = width;
            buffer.height = height;
          }
          entry.page.style.setProperty('--scale-factor', entry.scale);
          entry.page.style.setProperty('--total-scale-factor', entry.scale);
          entry.page.style.setProperty('--user-unit', page.userUnit || 1);
          if (!reused) {
            entry.task = draw(page, buffer, viewport, dpi);
            await entry.task.promise;
          }
          if (token !== generation || !entry.wanted) continue;
          entry.canvas.replaceWith(buffer);
          entry.canvas.width = entry.canvas.height = 0;
          entry.paintKey = key;
          entry.canvas = buffer;
          entry.page.dataset.reused = String(reused);
          buffer = null;
          entry.page.dataset.painted = 'true';
          if (timing && entry.number === pageNumber) {
            timing.finish(reused);
            timing = null;
          }
          if (entry.number === 1 && preview) {
            clearPreview();
            entry.label.textContent = 'Página 1';
          }
          const pdfjs = await pdfLibrary();
          if (token !== generation || !entry.wanted) continue;
          entry.textTask = entry.textLayer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: entry.layer, viewport });
          await entry.textTask.render();
          if (token !== generation || !entry.wanted) continue;
          entry.ready = true;
          locateCitation(entry);
          entry.page.dataset.rendered = 'true';
          audio.highlight();
          highlight();
          positionMatch(entry);
        } catch (error) {
          if (!['RenderingCancelledException', 'AbortException', 'AbortError'].includes(error.name) && token === generation && entry.wanted) {
            if (entry.number === 1) clearPreview();
            entry.failed = true;
            entry.page.dataset.failed = 'true';
            entry.label.textContent = `Página ${entry.number} · não foi possível exibir. Reabra o manual para tentar novamente.`;
            onError(error);
          }
        } finally {
          if (buffer) buffer.width = buffer.height = 0;
          entry.task = entry.textTask = null;
          if (!entry.wanted) release(entry);
        }
      }
    } finally {
      if (pumping === token) {
        pumping = null;
        if (pdf && entries.some((entry) => entry.wanted && !entry.ready && !entry.failed)) void pump();
      }
    }
  }
  function refreshVisible() {
    if (!pdf || !entries.length) return;
    const bounds = stage.getBoundingClientRect(),
      visible = [],
      marker = bounds.top + Math.min(150, stage.clientHeight / 4);
    const previousPage = pageNumber;
    let current;
    for (const entry of entries) {
      const rect = entry.shell.getBoundingClientRect();
      entry.visible = rect.bottom > bounds.top && rect.top < bounds.bottom;
      if (entry.visible) visible.push(entry);
      if (rect.top <= marker && rect.bottom > marker) current = entry;
    }
    current ||= visible[0];
    if (current && current.number !== pageNumber) {
      pageNumber = current.number;
      controls();
      clearTimeout(progressTimer);
      progressTimer = setTimeout(remember, 200);
    }
    if (pageNumber !== 1 && preview) {
      clearPreview();
      entries[0].label.textContent = 'Página 1';
    }
    // Uma página pesada fora da tela não deve bloquear a página solicitada.
    const active = entries[pageNumber - 1];
    if (active?.visible && !active.ready) {
      for (const entry of entries) if (!entry.visible && entry.task) entry.task.cancel();
    }
    const needed = new Set(visible.flatMap((entry) => [entry.number - 1, entry.number, entry.number + 1]));
    if (!needed.size) needed.add(pageNumber);
    if (game.manual.size / pdf.numPages >= 4 * 1024 * 1024 && !entries[0].visible && !entries[0].ready) needed.delete(1);
    if (previousPage !== pageNumber) direction = Math.sign(pageNumber - previousPage);
    if (direction && visible.length && needed.size < 5 && zoom <= 1 && navigator.deviceMemory >= 8 && !navigator.connection?.saveData) needed.add(direction > 0 ? visible.at(-1).number + 2 : visible[0].number - 2);
    for (const entry of entries) {
      const wanted = needed.has(entry.number);
      if (!wanted && entry.wanted) release(entry);
      entry.wanted = wanted;
    }
    void pump();
  }
  function requestRender(anchor) {
    if (!pdf || !entries.length) return;
    const old = entries[pageNumber - 1],
      fraction = Math.max(0, (stage.scrollTop - old.shell.offsetTop) / old.shell.offsetHeight);
    ++generation;
    layoutWidth = availableWidth();
    for (const entry of entries) {
      release(entry, true);
      entry.failed = false;
      if (entry.page.dataset.failed) {
        delete entry.page.dataset.failed;
        entry.label.textContent = 'Página ' + entry.number;
      }
      sizeEntry(entry);
    }
    if (anchor) {
      const rect = anchor.page.getBoundingClientRect();
      stage.scrollLeft += rect.left + rect.width * anchor.u - anchor.x;
      stage.scrollTop += rect.top + rect.height * anchor.v - anchor.y;
    } else stage.scrollTop = old.shell.offsetTop + fraction * old.shell.offsetHeight;
    controls();
    refreshVisible();
  }
  function goToPage(next) {
    if (!pdf || !entries.length) return;
    const destination = Math.max(1, Math.min(pdf.numPages, Number.parseInt(next, 10) || 1));
    if (destination !== pageNumber) direction = Math.sign(destination - pageNumber);
    pageNumber = destination;
    stage.scrollTop = entries[pageNumber - 1].shell.offsetTop;
    controls();
    refreshVisible();
    remember();
  }
  function searchStatus(text) {
    el('reader-search-status').textContent = text;
    el('reader-search-prev').disabled = el('reader-search-next').disabled = !matches.length;
  }
  function locateCitation(entry) {
    if (!citation || !entry?.ready || entry.number !== citation.page) return;
    const query = citation.quote.trim().split(/\s+/).slice(0, 14).join(' ').slice(0, 160);
    citation = null;
    const text = pdfSearchText(entry.textLayer.textDivs.map((div) => ({ str: div.textContent })));
    const found = pdfSearchMatches(text, query);
    toggleSearch(false);
    input.value = query;
    toggleSearch(true);
    matches = found.map((match) => ({ ...match, page: entry.number }));
    if (matches.length) showMatch(0);
    else searchStatus('Página aberta. Trecho sem correspondência exata.');
  }
  function showMatch(next) {
    if (!matches.length) return;
    matchIndex = (next + matches.length) % matches.length;
    pendingMatch = matches[matchIndex];
    goToPage(pendingMatch.page);
    highlight();
    positionMatch(entries[pendingMatch.page - 1]);
    searchStatus(`${matchIndex + 1} de ${matches.length}`);
  }
  async function runSearch() {
    clearTimeout(searchTimer);
    const token = ++searchSequence,
      source = pdf,
      query = input.value.trim();
    searchedQuery = query;
    matches = [];
    matchIndex = -1;
    pendingMatch = null;
    highlight();
    if (!query || !source) {
      searchStatus('');
      return;
    }
    searchStatus('Buscando…');
    let hasText = false,
      failed = false;
    try {
      for (let number = 1; number <= source.numPages; number++) {
        if (token !== searchSequence || source !== pdf) return;
        let content = textCache.get(number);
        if (!content) {
          const page = await source.getPage(number),
            data = await page.getTextContent();
          content = pdfSearchText(data.items.filter((item) => typeof item.str === 'string'));
          if (token !== searchSequence || source !== pdf) return;
          if (textCache.size >= 40) textCache.delete(textCache.keys().next().value);
          textCache.set(number, content);
          if (!entries[number - 1]?.wanted) page.cleanup();
        }
        hasText ||= !!content.text.trim();
        matches.push(...pdfSearchMatches(content, query).map((match) => ({ ...match, page: number })));
        if (number % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } catch (error) {
      if (token !== searchSequence || source !== pdf) return;
      failed = true;
      onError(error);
    }
    if (token !== searchSequence || source !== pdf) return;
    if (failed) {
      matches = [];
      searchStatus('Busca indisponível. Reabra o PDF.');
    } else if (matches.length)
      showMatch(
        Math.max(
          0,
          matches.findIndex((match) => match.page >= pageNumber),
        ),
      );
    else searchStatus(hasText ? 'Nenhum resultado. Páginas em imagem podem precisar de OCR.' : 'PDF sem texto pesquisável. É necessário OCR.');
  }
  function toggleSearch(open) {
    search.hidden = !open;
    el('reader-search-toggle').setAttribute('aria-expanded', String(open));
    if (open) {
      input.focus();
      input.select();
    } else {
      ++searchSequence;
      clearTimeout(searchTimer);
      matches = [];
      searchedQuery = '';
      matchIndex = -1;
      pendingMatch = null;
      searchStatus('');
      clearHighlights();
      el('reader-search-toggle').focus();
    }
    refreshVisible();
  }
  async function close({ switching = false } = {}) {
    audio.close();
    cancelPreparation();
    remember();
    clearPreview();
    controller?.abort();
    ++sequence;
    ++generation;
    ++searchSequence;
    clearTimeout(searchTimer);
    clearTimeout(progressTimer);
    clearTimeout(resizeTimer);
    stopDrag();
    resetPinch();
    cancelAnimationFrame(frame);
    for (const entry of entries) {
      entry.wanted = false;
      release(entry);
    }
    clearHighlights();
    entries = [];
    matches = [];
    pendingMatch = null;
    textCache = new Map();
    search.hidden = true;
    input.value = '';
    searchedQuery = '';
    searchStatus('');
    el('reader-search-toggle').setAttribute('aria-expanded', 'false');
    if (!switching) {
      reader.close();
      reader.hidden = true;
      document.body.classList.remove('reader-open');
      if (returnFocus?.isConnected && returnFocus.getClientRects().length) returnFocus.focus({ preventScroll: true });
      else if (!document.querySelector('dialog[open]')) el('hero-main')?.focus({ preventScroll: true });
      returnFocus = null;
    }
    timing = null;
    const previous = pdf;
    pdf = null;
    // Outra abertura tem canvases próprios e não precisa aguardar uma tarefa
    // de uma página cujo worker acabou de ser destruído.
    pumping = null;
    game = sourceGame = citation = pressed = lastSavedPage = null;
    pages.replaceChildren();
    el('reader-document').replaceChildren();
    el('reader-document-picker').hidden = true;
    el('reader-title').textContent = el('reader-subtitle').textContent = '';
    void previous?.destroy().catch(() => {});
  }
  el('reader-close').onclick = () => void close();
  reader.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!search.hidden) toggleSearch(false);
    else void close();
  });
  el('reader-document').onchange = (event) => {
    if (sourceGame) void api.open(sourceGame, { documentId: event.target.value });
  };
  el('page-prev').onclick = () => goToPage(pageNumber - 1);
  el('page-next').onclick = () => goToPage(pageNumber + 1);
  el('page-number').onchange = (event) => goToPage(event.target.value);
  // Guarde o ponto no PDF, independentemente do tamanho das páginas anteriores.
  function anchorAt(x, y) {
    const page = entries.find((entry) => entry.page.getBoundingClientRect().bottom >= y)?.page || entries.at(-1).page;
    const rect = page.getBoundingClientRect();
    return { page, x, y, u: (x - rect.left) / rect.width, v: (y - rect.top) / rect.height };
  }
  const clampZoom = (value) => Math.min(3, Math.max(0.25, Math.round(value * 100) / 100));
  const setZoom = (next, anchor) => {
    if (!entries.length) return;
    const rect = stage.getBoundingClientRect();
    if (zoom === clampZoom(next)) return;
    zoom = clampZoom(next);
    requestRender(anchor || anchorAt(rect.left + stage.clientWidth / 2, rect.top + stage.clientHeight / 2));
  };
  let drag, pinch, remainingFinger;
  function stopDrag() {
    if (drag && stage.hasPointerCapture(drag.id)) stage.releasePointerCapture(drag.id);
    drag = null;
    stage.classList.remove('is-panning');
  }
  stage.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || event.button !== 0 || event.shiftKey || zoom <= 1 || !pages.contains(event.target)) return;
    event.preventDefault();
    stage.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX + stage.scrollLeft, y: event.clientY + stage.scrollTop };
    stage.classList.add('is-panning');
  });
  stage.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    stage.scrollLeft = drag.x - event.clientX;
    stage.scrollTop = drag.y - event.clientY;
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    stage.addEventListener(type, (event) => {
      if (drag?.id === event.pointerId) stopDrag();
    });
  }
  function resetPinch() {
    pinch = null;
    remainingFinger = null;
    pages.style.transform = '';
  }
  function fingers([a, b]) {
    return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) };
  }
  // Prévia leve durante a pinça. O PDF.js só redesenha ao soltar.
  stage.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length !== 2 || !entries.length || pinch) return;
      remainingFinger = null;
      if (event.cancelable) event.preventDefault();
      const start = fingers(event.touches);
      pinch = { start, anchor: anchorAt(start.x, start.y), rect: pages.getBoundingClientRect(), next: zoom };
    },
    { passive: false },
  );
  stage.addEventListener(
    'touchmove',
    (event) => {
      if (remainingFinger && event.touches.length === 1) {
        if (event.cancelable) event.preventDefault();
        stage.scrollLeft = remainingFinger.x - event.touches[0].clientX;
        stage.scrollTop = remainingFinger.y - event.touches[0].clientY;
        return;
      }
      if (!pinch || event.touches.length !== 2) return;
      if (event.cancelable) event.preventDefault();
      const { start, rect, anchor } = pinch;
      const { x, y, distance } = fingers(event.touches);
      pinch.next = clampZoom((zoom * distance) / start.distance);
      const ratio = pinch.next / zoom;
      anchor.x = x;
      anchor.y = y;
      const dx = x - rect.left - (start.x - rect.left) * ratio;
      const dy = y - rect.top - (start.y - rect.top) * ratio;
      pages.style.transform = `translate(${dx}px, ${dy}px) scale(${ratio})`;
    },
    { passive: false },
  );
  stage.addEventListener('touchend', (event) => {
    if (!event.touches.length) remainingFinger = null;
    if (!pinch || event.touches.length >= 2) return;
    const { next, anchor } = pinch;
    resetPinch();
    setZoom(next, anchor);
    // Após preventDefault na pinça, o navegador só retoma o pan nativo no próximo toque.
    const finger = event.touches[0];
    if (finger) remainingFinger = { x: finger.clientX + stage.scrollLeft, y: finger.clientY + stage.scrollTop };
  });
  stage.addEventListener('touchcancel', resetPinch);
  el('zoom-out').onclick = () => setZoom(zoom - 0.25);
  el('zoom-in').onclick = () => setZoom(zoom + 0.25);
  el('zoom-fit').onclick = () => setZoom(1);
  el('reader-search-toggle').onclick = () => toggleSearch(search.hidden);
  el('reader-search-close').onclick = () => toggleSearch(false);
  el('reader-search-prev').onclick = () => showMatch(matchIndex - 1);
  search.onsubmit = (event) => {
    event.preventDefault();
    if (input.value.trim() !== searchedQuery || !matches.length) void runSearch();
    else showMatch(matchIndex + 1);
  };
  input.oninput = () => {
    ++searchSequence;
    matches = [];
    matchIndex = -1;
    pendingMatch = null;
    clearHighlights();
    searchStatus(input.value.trim() ? 'Buscando…' : '');
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void runSearch(), 300);
  };
  document.addEventListener('keydown', (event) => {
    if (reader.hidden || el('guide-dialog')?.open) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      toggleSearch(true);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!search.hidden) toggleSearch(false);
      else void close();
      return;
    }
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goToPage(pageNumber - 1);
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      goToPage(pageNumber + 1);
    }
  });
  stage.addEventListener(
    'scroll',
    () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(refreshVisible);
    },
    { passive: true },
  );
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    if (!reader.hidden)
      resizeTimer = setTimeout(() => {
        if (layoutWidth === availableWidth()) refreshVisible();
        else requestRender();
      }, 180);
  });
  const api = {
    prepare,
    cancelPreparation,
    close,
    updateSession,
    revokeMissing(games) {
      const view = preparation?.view;
      if (
        view &&
        findDocument(
          games.find((item) => item.id === view.id),
          view.documentId,
        )?.manual.sha256 !== view.manual.sha256
      )
        cancelPreparation();
      for (const key of painted.keys()) {
        const [id, doc, hash] = JSON.parse(key);
        if (
          findDocument(
            games.find((item) => item.id === id),
            doc,
          )?.manual.sha256 !== hash
        ) {
          dropPainted();
          break;
        }
      }
      if (!game) return;
      const latest = findDocument(
        games.find((item) => item.id === game.id),
        game.documentId,
      );
      if (!latest || latest.manual.sha256 !== game.manual.sha256) {
        void close();
        onError(Object.assign(new Error('O PDF foi atualizado ou removido. Reabra o documento.'), { status: 409 }));
      }
    },
    async open(nextGame, { page, documentId = primaryDocumentId(nextGame), sourceHash, quote } = {}) {
      updateSession(repository.session);
      if (!repository.session.canRead) {
        onError(new Error('Entre com uma conta aprovada.'));
        return;
      }
      const doc = findDocument(nextGame, documentId);
      if (!doc || (sourceHash && doc.manual.sha256 !== sourceHash)) {
        onError(new Error('Esta referência pertence a outra versão do PDF.'));
        return;
      }
      if (pdf && game?.id === nextGame.id && game.documentId === doc.id && game.manual.sha256 === doc.manual.sha256 && page) {
        citation = quote ? { page, quote } : null;
        goToPage(page);
        locateCitation(entries[page - 1]);
        return;
      }
      if (!reader.hidden) {
        const switching = sequence + 1;
        await close({ switching: true });
        if (sequence !== switching || !repository.session.canRead) return;
      } else {
        returnFocus = document.activeElement;
        const destination = el('game-management-dialog')?.open ? 'ao gerenciamento do jogo' : el('detail-dialog')?.open ? 'ao jogo' : 'à biblioteca';
        el('reader-close').setAttribute('aria-label', 'Voltar ' + destination);
        document.body.classList.add('reader-open');
        reader.hidden = false;
        reader.showModal();
      }
      const opening = ++sequence;
      timing = startTiming();
      controller?.abort();
      game = documentGame(nextGame, doc);
      const requestedPage = (Number.isInteger(page) ? page : getProgress(progressKey())?.page) || 1;
      const job = preparation?.key === JSON.stringify([game.id, doc.id, game.manual.sha256, requestedPage]) ? preparation : null;
      if (job) {
        preparation = null;
        clearTimeout(job.expiry);
      } else cancelPreparation();
      const control = (controller = job?.control || new AbortController());
      sourceGame = nextGame;
      citation = quote ? { page, quote } : null;
      const selector = el('reader-document');
      selector.replaceChildren(
        ...gameDocuments(nextGame).map((document) => {
          const option = window.document.createElement('option');
          option.value = document.id;
          option.textContent = `${document.documentType === 'expansao' ? 'Expansão · ' : ''}${documentName(document)} · ${document.manual.pages} ${document.manual.pages === 1 ? 'página' : 'páginas'}`;
          return option;
        }),
      );
      selector.value = doc.id;
      el('reader-document-picker').hidden = gameDocuments(nextGame).length < 2;
      direction = 0;
      zoom = 1;
      pageNumber = 1;
      stage.scrollTop = stage.scrollLeft = 0;
      el('reader-title').textContent = game.title;
      status('Carregando o manual…');
      controls();
      el('reader-close').focus();
      if (requestedPage === 1) void previewCover(nextGame, doc, opening);
      try {
        // Carregue o motor em paralelo à autenticação e ao download.
        void pdfLibrary().catch(() => {});
        let lastUpdate = 0;
        const onProgress = (received, total) => {
          if (opening !== sequence || performance.now() - lastUpdate < 250) return;
          lastUpdate = performance.now();
          const amount = total > 0 ? Math.min(100, Math.floor((received * 100) / total)) + '%' : (received / 1048576).toFixed(1).replace('.', ',') + ' MB';
          status('Baixando o manual… ' + amount);
        };
        if (job) job.progress = onProgress;
        const prepared = job && (await job.loaded);
        if (opening !== sequence) return void prepared?.destroy().catch(() => {});
        const view = game,
          source = prepared ? job.source : repository.getManualSource ? await repository.getManualSource(view) : null;
        if (opening !== sequence) return;
        timing?.mark('preparacao');
        useSession(source?.signal);
        const loaded =
          prepared ||
          (source
            ? await loadRemotePdf(timing?.track(source) || source, {
                signal: control.signal,
                onProgress,
                progressive: true,
                onFailure(error) {
                  if (opening !== sequence || control.signal.aborted) return;
                  status('A leitura foi interrompida. Reabra o manual para continuar.');
                  onError(error);
                },
              })
            : await loadPdf(await repository.getManual(view, { signal: control.signal }), { signal: control.signal }));
        if (opening !== sequence) {
          await loaded.destroy();
          return;
        }
        timing?.mark('pdfAberto');
        pdf = loaded;
        const destination = Math.min(pdf.numPages, Math.max(1, requestedPage));
        status('Preparando a página ' + destination + '…');
        const first = await pdf.getPage(destination);
        if (opening !== sequence) return;
        timing?.mark('inicioDaPagina');
        const base = first.getViewport({ scale: 1 });
        const fragment = document.createDocumentFragment();
        layoutWidth = availableWidth();
        entries = Array.from({ length: pdf.numPages }, (_, index) => {
          const shell = document.createElement('section'),
            label = document.createElement('p'),
            container = document.createElement('div'),
            canvas = document.createElement('canvas'),
            layer = document.createElement('div');
          shell.className = 'reader-page-shell';
          shell.dataset.pageNumber = index + 1;
          label.className = 'reader-page-label';
          label.textContent = `Página ${index + 1}`;
          container.className = 'pdf-page';
          layer.className = 'textLayer';
          canvas.width = canvas.height = 0;
          canvas.setAttribute('aria-label', `Página ${index + 1} do manual`);
          if (index === 0) {
            container.id = 'pdf-page';
            canvas.id = 'pdf-canvas';
            layer.id = 'pdf-text';
          }
          container.append(canvas, layer);
          shell.append(label, container);
          fragment.append(shell);
          const entry = { number: index + 1, shell, label, page: container, canvas, layer, base, wanted: false, ready: false };
          sizeEntry(entry);
          return entry;
        });
        if (preview) {
          entries[0].page.prepend(preview);
          entries[0].label.textContent = 'Página 1 · Prévia enquanto o PDF carrega';
        }
        pages.append(fragment);
        status('');
        goToPage(destination);
        if (!search.hidden && input.value.trim()) void runSearch();
      } catch (error) {
        if (opening === sequence) {
          clearPreview();
          ++sequence;
          timing = null;
          status(fileErrorMessage(error));
          onError(error);
        }
      }
    },
  };
  return api;
}
