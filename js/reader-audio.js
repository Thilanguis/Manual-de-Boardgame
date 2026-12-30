import { createNarration } from './narration.js';
import { columnLayout } from './rule-layout.js';
import { cleanRuleText } from './rule-passages.js';
import { pdfSearchText, pdfSearchMatches } from './pdf-search.js';
import { indexMatches } from './pdf-index.js';
import { findDocument } from './documents.js';
import { textQuality } from './text-quality.js';

export function createReaderAudio({ repository, context, goToPage, selection }) {
  const button = document.getElementById('reader-listen'),
    root = document.getElementById('reader-player');
  let sequence = 0,
    number,
    selected,
    captured,
    content,
    phrase,
    index;
  const player = createNarration(root, {
    start: () => read(context().pageNumber),
    finish() {
      const { pdf } = context();
      if (!selected && pdf && number < pdf.numPages) {
        number++;
        goToPage(number);
        void read(number);
      }
    },
    mark(line) {
      phrase = line;
      highlight();
    },
    dismiss: close,
  });
  function highlight() {
    const registry = globalThis.CSS?.highlights;
    registry?.delete('audio-line');
    if (!phrase || !registry || !globalThis.Highlight) return;
    const entry = context().entries[number - 1];
    if (!entry?.ready) return;
    const spans = entry.textLayer.textDivs;
    const source = content || pdfSearchText(spans.map((span) => ({ str: span.textContent })));
    const hit = pdfSearchMatches(source, phrase)[0];
    if (!hit) return;
    const a = spans[hit.first.item]?.firstChild,
      b = spans[hit.last.item]?.firstChild;
    if (a?.nodeType !== 3 || b?.nodeType !== 3 || a.length < hit.first.offset || b.length < hit.last.end) return;
    const range = new Range();
    range.setStart(a, hit.first.offset);
    range.setEnd(b, hit.last.end);
    registry.set('audio-line', new Highlight(range));
  }
  function close() {
    sequence++;
    player.reset();
    selected = captured = content = index = null;
    root.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  }
  async function read(pageNumber) {
    const { pdf, game, sourceGame } = context();
    if (!pdf || !repository.session.canRead) return;
    const token = ++sequence;
    number = pageNumber;
    content = null;
    const language = { en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', it: 'it-IT' }[game.language] || 'pt-BR';
    if (selected) return player.play(selected.selection, 'Seleção · pág. ' + selected.page, language);
    player.loading('Preparando página ' + number + '…');
    try {
      const page = await pdf.getPage(pageNumber);
      if (token !== sequence) return;
      const { items } = await page.getTextContent();
      if (token !== sequence) return;
      content = pdfSearchText(items.filter((item) => typeof item.str === 'string'));
      const layout = columnLayout(items, page.getViewport({ scale: 1 }).width);
      let text = cleanRuleText(layout.text || items.map((i) => i.str).join(' '));
      let note = layout.needsPdf ? ' · Confira as figuras' : '';
      if (!/\p{L}{2}/u.test(text) || textQuality(text).corrupt) {
        const saved = index || (await repository.getTechnicalIndex?.(sourceGame, findDocument(sourceGame, game.documentId)));
        if (token !== sequence) return;
        if (indexMatches(saved, game)) {
          index = saved;
          text = cleanRuleText(saved.pages[number - 1].text);
          note = ' · Texto extraído';
        }
      }
      if (token !== sequence || !repository.session.canRead) return;
      if (!/\p{L}{2}/u.test(text) || textQuality(text).corrupt) return player.reset('Página ' + number + ' sem texto legível. Avance para continuar.');
      player.play(text, 'Página ' + number + ' de ' + pdf.numPages + note, language);
    } catch {
      if (token === sequence) player.reset('Não foi possível ler esta página. Tente novamente.');
    }
  }
  button.onpointerdown = () => {
    captured = selection();
  };
  button.onpointercancel = () => {
    captured = null;
  };
  button.onmousedown = (event) => event.preventDefault();
  button.onclick = () => {
    if (!root.hidden) return close();
    selected = captured || selection();
    captured = null;
    root.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    if (player.supported) void read(context().pageNumber);
  };
  return {
    close,
    highlight,
    change(page) {
      if (root.hidden || number === page) return;
      sequence++;
      selected = content = null;
      number = page;
      player.reset('Página ' + page);
    },
  };
}
