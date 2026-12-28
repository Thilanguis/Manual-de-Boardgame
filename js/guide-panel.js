import { createCoverPicker } from './cover-picker.js';
import { fillGameScope, gameDocuments, documentGame, documentName, findDocument, DOCUMENT_TYPES } from './documents.js';
import { staleSection } from './guide-model.js';
import { indexMatches } from './pdf-index.js';
import { fileErrorMessage } from './file-errors.js';
import { usableKnowledge } from './knowledge-model.js';
import { ruleTopics } from './rule-topics.js';
import { searchKnowledge, queryWords } from './rule-relevance.js';
import { contextualExcerpt } from './rule-passages.js';
import { readableIndex } from './rule-layout.js';
import { observeKnowledge } from './knowledge-observer.js';
import { explicitInventory, renderRuleReading } from './rule-reading.js';
import { createRuleAssistantPanel } from './rule-assistant-panel.js';
import { assistantIdentity } from './rule-assistant-contract.js';

const el = (tag, text = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
};
const button = (text, action) => {
  const node = el('button', text, 'button secondary small');
  node.type = 'button';
  node.onclick = action;
  return node;
};
export function formattedText(target, text, headings = []) {
  renderRuleReading(target, text, { headings });
}

// A consulta e a recuperação do assistente são independentes da geração de fichas.
export function createGuidePanel({ repository, openManual, getPreparation = () => null, scope = 'local' }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('guide-dialog'),
    view = $('guide-content'),
    status = $('guide-status'),
    input = $('guide-search'),
    ask = $('guide-ask'),
    queryForm = $('guide-query-form'),
    back = $('guide-back');
  const selector = el('select');
  selector.setAttribute('aria-label', 'Consultar regras de');
  selector.hidden = true;
  const card = $('guide-cover').parentElement;
  card.append(selector);
  const picker = createCoverPicker(repository, selector, $('guide-cover'), 'Consultar regras de');
  const caption = el('span');
  picker.button.append($('guide-cover'), caption);
  const combined = new Set();
  let fromReader = false;
  const mix = el('details', '', 'guide-combine');
  card.after(mix);
  function combinations() {
    const options = gameDocuments(game).filter((doc) => doc.documentType === 'expansao' && (!doc.edition || !game.edition || doc.edition === game.edition));
    mix.hidden = mode === 'chat' || !options.length;
    mix.replaceChildren(el('summary', 'Combinar jogo base e expansões'));
    for (const doc of options) {
      const label = el('label'),
        check = el('input');
      check.type = 'checkbox';
      check.checked = combined.has(doc.id);
      check.onchange = () => {
        selector.value = '';
        if (check.checked) combined.add(doc.id);
        else combined.delete(doc.id);
        refreshScope();
      };
      label.append(check, documentName(doc));
      mix.append(label);
    }
  }
  function inScope(doc) {
    if (combined.size) return (!doc.edition || !game.edition || game.edition === doc.edition) && (doc.documentType !== 'expansao' || combined.has(doc.id));
    return selector.value ? doc.id === selector.value : doc.documentType !== 'expansao';
  }
  function showEdition() {
    selector.dataset.combined = combined.size ? 'true' : '';
    picker.update(game);
    $('guide-title').textContent = game.title;
    caption.textContent = combined.size ? 'Jogo base + ' + combined.size + (combined.size === 1 ? ' expansão' : ' expansões') : selector.value ? documentName(findDocument(game, selector.value)) : 'Jogo base e complementos';
    picker.button.setAttribute('aria-label', 'Consultar regras de ' + caption.textContent);
  }
  const worker = new Worker(new URL('./rule-search-worker.js', import.meta.url), { type: 'module' });
  let game,
    published,
    knowledge,
    indexes = [],
    sequence = 0,
    searchSequence = 0,
    timer,
    observation,
    returnFocus,
    layoutController,
    loading = false,
    selectedTopic = null,
    mode = 'pdf';
  let searchResults = [],
    resultsQuery = '';
  let errors = new Map(),
    sessionUid = repository.session.user?.uid;
  const urls = new Map();
  function displayMode(next) {
    mode = next;
    dialog.dataset.ruleView = next;
    queryForm.hidden = next === 'chat';
    card.hidden = next === 'chat' || selector.options.length < 2;
    mix.hidden = next === 'chat' || mix.childElementCount < 2;
    view.hidden = next === 'chat';
    back.textContent = fromReader ? '← Voltar ao PDF' : next === 'chat' ? '← Voltar à busca' : '← Voltar aos assuntos';
    back.hidden = next === 'pdf' && !input.value.trim();
    $('guide-mode').textContent = next === 'chat' ? 'CONVERSA COM GEMINI' : 'CONSULTAR REGRAS';
    if (next === 'chat') {
      clearTimeout(timer);
      ++searchSequence;
      status.hidden = true;
    } else message();
    view.parentElement.scrollTop = 0;
  }
  const assistant = createRuleAssistantPanel({
    repository,
    container: view.parentElement,
    getGame: () => game,
    getExpansionIds: () => [...combined].sort(),
    pageButton,
    getQuestion: () => {
      const query = input.value.trim();
      return !selectedTopic && (query.includes('?') || query.split(/\s+/).length >= 4) ? query : '';
    },
    onOpen: () => displayMode('chat'),
    onClose: () => displayMode('pdf'),
  });
  function questionControls() {
    const permitted = repository.session.canRead && repository.session.canAskRules && !!repository.session.user?.uid;
    if (selectedTopic && view.nextElementSibling !== queryForm) view.after(queryForm);
    if (!selectedTopic && view.previousElementSibling !== queryForm) view.before(queryForm);
    queryForm.classList.toggle('topic-selected', !!selectedTopic);
    input.hidden = !!selectedTopic;
    queryForm.querySelector('label').hidden = !!selectedTopic;
    ask.hidden = !permitted;
    ask.disabled = !input.value.trim() || (!!selectedTopic && resultsQuery !== input.value.trim());
    ask.textContent = selectedTopic ? 'Aprofundar com Gemini' : 'Perguntar ao Gemini';
    input.placeholder = permitted ? 'Ex.: O que acontece quando acaba o baralho?' : 'Pesquise uma regra nos PDFs…';
    $('guide-query-help').textContent = selectedTopic ? '' : permitted ? 'Busca automática nos PDFs e resumos. A IA só responde ao enviar.' : 'Busca automática nos PDFs e resumos.';
  }
  const message = () => {
    status.textContent = [...errors.values()].join(' ');
    status.hidden = !status.textContent;
  };
  function configureScope(previous = selector.value) {
    combined.clear();
    mix.open = false;
    combinations();
    fillGameScope(selector, game, previous);
    showEdition();
    card.hidden = mode === 'chat' || selector.options.length < 2;
  }
  function scopedContext() {
    const documents = gameDocuments(game).filter(inScope);
    const ids = new Set(documents.map((doc) => doc.id));
    const guide = published && { ...published, sections: published.sections.filter((section) => ids.has(section.documentId || 'main')) };
    const sections = knowledge?.sections.filter((section) => {
      const source = knowledge.sources.find((item) => item.id === section.sourceId);
      return source?.pages ? ids.has(section.documentId || source.documentId || 'main') : !selector.value;
    });
    return {
      documents,
      indexes: indexes.filter((entry) => ids.has(entry.document.id)),
      guide,
      knowledge: knowledge && { ...knowledge, sections },
      currentHash: selector.value ? documents[0]?.manual.sha256 : game?.manual.sha256,
    };
  }
  function context() {
    const data = scopedContext();
    worker.postMessage({ type: 'context', ...data });
  }
  selector.onchange = () => {
    combined.clear();
    combinations();
    refreshScope();
  };
  function refreshScope() {
    assistant.close();
    showEdition();
    clearTimeout(timer);
    if (selectedTopic) input.value = '';
    view.dataset.query = '';
    selectedTopic = null;
    searchResults = [];
    resultsQuery = '';
    errors.delete('assistant');
    context();
    renderSearch();
  }
  function pageButton(page, hash, documentId, quote) {
    const document = findDocument(game, documentId || 'main');
    if (!document || document.manual.sha256 !== hash || page < 1 || page > document.manual.pages) return null;
    return button(`Ver no manual · p. ${page}`, () => {
      const selected = game;
      close();
      void openManual(selected, { page, documentId: document.id, sourceHash: hash, quote });
    });
  }
  async function image(id, target, caption) {
    const token = sequence;
    try {
      // O cartão ainda está sendo construído; aguarda sua inserção também quando
      // o blob já está em cache, sem baixar novamente a imagem.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (token !== sequence || !target.isConnected) return;
      if (!published?.assets?.[id]) return;
      if (!urls.has(id)) {
        const blob = await repository.getGuideAsset(game, id);
        if (token !== sequence || !target.isConnected) return;
        urls.set(id, URL.createObjectURL(blob));
      }
      if (token !== sequence || !target.isConnected) return;
      const picture = el('img');
      picture.src = urls.get(id);
      picture.alt = caption || 'Ilustração revisada';
      picture.loading = 'lazy';
      target.append(picture);
      if (caption) target.append(el('small', caption));
    } catch {
      if (token === sequence) target.append(el('small', 'Imagem indisponível.'));
    }
  }
  function resultCard(result) {
    const card = el('article', '', 'rule-result');
    card.dataset.match = result.matchType || 'direct';
    card.dataset.page = result.page || '';
    card.dataset.document = result.documentId || 'main';
    const focused = selectedTopic && result === searchResults[0];
    const origin = result.generated && !result.corrected && result.page ? 'Resumo por IA' : result.source;
    card.append(el('h3', result.title));
    if (!focused || !result.page) card.append(el('small', origin));
    const illustrated = result.needsPdf && /componentes?|conte[uú]do|material|components?/i.test(result.title);
    const items = illustrated && !result.needsTranslation && !result.translated ? explicitInventory(result.readingText || result.text) : [];
    if (items.length) {
      const list = el('ul', '', 'rule-inventory');
      list.setAttribute('aria-label', 'Lista parcial de componentes');
      for (const { quantity, name } of items) {
        const item = el('li');
        item.append(el('strong', quantity + ' ×'), el('span', name));
        list.append(item);
      }
      card.append(list, el('p', 'Lista parcial. Confira os demais itens na página ilustrada.', 'rule-notice'));
    } else if (result.needsPdf) card.append(el('p', illustrated ? 'Confira as peças e quantidades na página ilustrada. A extração de texto pode misturar as colunas.' : 'Confira ilustrações e tabelas na página original do PDF.', 'rule-notice'));
    if (result.editionUnconfirmed) card.append(el('small', 'Informação geral da obra · edição não confirmada'));
    if (result.needsTranslation)
      card.append(
        el('p', ['other', 'unknown', 'und'].includes(result.language) ? 'O idioma deste trecho ainda não foi identificado. Consulte o texto original ou a página do manual.' : 'Tradução pendente. Consulte o texto original ou a página do manual.'),
      );
    else {
      const excerpt = contextualExcerpt(result.text, queryWords(input.value), 480);
      if (result.readingText && result.readingText.length <= 600) {
        excerpt.preview = result.readingText;
        excerpt.hasMore = false;
      }
      if (result.literalRows) {
        const rows = (result.readingText || result.text)
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        const previewRows = [];
        let length = 0;
        for (const row of rows) {
          if (length + row.length > 600) break;
          previewRows.push(row);
          length += row.length;
        }
        excerpt.preview = previewRows.join('\n\n') || 'Confira a disposição dos componentes na página original.';
        excerpt.hasMore = true;
      }
      const preview = el('div', '', 'rule-preview');
      formattedText(preview, excerpt.preview, result.readingHeadings);
      if (!illustrated) card.append(preview);
      if (focused && !illustrated && excerpt.hasMore) {
        preview.replaceChildren();
        formattedText(preview, result.readingText || excerpt.text, result.readingHeadings);
      } else if (excerpt.hasMore || illustrated) {
        const full = el('details', '', 'rule-full');
        full.append(el('summary', illustrated ? 'Ver texto extraído' : result.generated || result.sectionId ? 'Ler explicação completa' : 'Ler trecho completo'));
        formattedText(full, result.readingText || excerpt.text, result.readingHeadings);
        card.append(full);
      }
    }
    if (result.readingSideNotes?.length) {
      const notes = el('details');
      notes.append(el('summary', 'Texto lateral do PDF'));
      for (const text of result.readingSideNotes) notes.append(el('p', text));
      card.append(notes);
    }
    if (result.needsTranslation || result.translated || result.layoutRebuilt) {
      const original = el('details');
      original.append(el('summary', result.originalPage ? 'Texto original da página' : 'Texto original'));
      formattedText(original, result.originalText || '');
      card.append(original);
    }
    const document = findDocument(game, result.documentId || 'main');
    if (document?.edition && game.edition && document.edition !== game.edition) card.append(el('p', `Documento de outra edição (${document.edition}). Confira a aplicabilidade antes de usar esta regra.`, 'rule-notice'));
    if (document?.documentType === 'expansao') card.append(el('p', 'Regra de expansão: aplica-se somente ao conteúdo desta expansão.', 'rule-notice'));
    if (result.page) {
      const referenceRow = el('div', '', 'rule-reference');
      if (document) {
        const name = el('small', focused ? `${origin} · ${documentName(document)}` : documentName(document));
        name.title = [name.textContent, DOCUMENT_TYPES[document.documentType], document.edition].filter(Boolean).join(' · ');
        referenceRow.append(name);
      }
      const reference = pageButton(result.page, result.sourceHash, result.documentId);
      if (reference) referenceRow.append(reference);
      if (illustrated) card.querySelector('.rule-notice').after(referenceRow);
      else card.append(referenceRow);
    }
    if (/^https:\/\//.test(result.sourceUrl || '')) {
      const source = el('a', `Fonte · ${result.sourceLicense || 'consultar origem'} ↗`);
      source.href = result.sourceUrl;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
      card.append(source);
      if (/^https:\/\//.test(result.sourceAuthors || '') || /^https:\/\//.test(result.sourceLicenseUrl || '')) {
        const attribution = el('details');
        attribution.append(el('summary', 'Autores e licença'));
        for (const [url, label] of [
          [result.sourceAuthors, 'Autores e histórico ↗'],
          [result.sourceLicenseUrl, 'Condições da licença ↗'],
        ]) {
          if (!/^https:\/\//.test(url || '')) continue;
          const link = el('a', label);
          link.href = url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          const row = el('p');
          row.append(link);
          attribution.append(row);
        }
        attribution.append(el('p', result.sourceLicense || ''));
        card.append(attribution);
      }
    }
    if (result.imageId) void image(result.imageId, card, result.caption);
    const contextual = assistant.action(result);
    if (contextual && (!selectedTopic || result !== searchResults[0])) {
      contextual.textContent = 'Perguntar sobre este trecho';
      (card.querySelector('.rule-reference') || card).append(contextual);
    }
    return card;
  }
  const hasContent = () => {
    const data = scopedContext();
    return data.indexes.length || data.knowledge?.sections.length || data.guide?.sections.length;
  };
  function emptyMessage() {
    if (loading) return 'Carregando conteúdo…';
    if (errors.size) return 'O conteúdo não pôde ser carregado por completo. O manual continua disponível.';
    const preparing = scopedContext().documents.some((document) => ['waiting', 'analyzing', 'ocr', 'translating'].includes(getPreparation(game, document.id)?.state));
    return preparing ? 'Os documentos estão sendo preparados. Você já pode ler os PDFs.' : 'Ainda não há conteúdo preparado para consulta. Você pode ler o manual.';
  }
  function overview() {
    questionControls();
    back.hidden = true;
    view.dataset.query = '';
    view.replaceChildren();
    const data = scopedContext();
    const { knowledge, guide: published } = data;
    const summary = el('details', '', 'rules-overview');
    summary.append(el('summary', selector.value ? 'Visão geral da expansão' : 'Visão geral do jogo'));
    const section = knowledge?.sections.find((section) => section.topic === 'visao-geral');
    if (section) {
      const result = searchKnowledge({ ...knowledge, sections: [section] }, section.title)[0];
      if (result) summary.append(resultCard(result));
    } else {
      const section = published?.sections.find((section) => /visão geral|visao geral|objetivo/i.test(section.title));
      if (section) summary.append(resultCard({ ...section, source: 'Informação revisada', sourceHash: section.sourceHash || published.sourceHash, sectionId: section.id }));
    }
    const topics = ruleTopics(data);
    // Prioriza regras transversais e mudanças das expansões escolhidas.
    if (combined.size) {
      const relevance = (topic) => {
        const ids = new Set(topic.targets.map((t) => t.document?.id || t.documentId || 'main'));
        return Number([...ids].some((id) => combined.has(id))) * 3 + Number(ids.size > 1) + Number(/excecao|alteracao|novas regras/.test(topic.id));
      };
      topics.sort((a, b) => relevance(b) - relevance(a));
    }
    if (topics.length) {
      const group = el('details', '', 'rules-topic-group');
      group.open = true;
      group.append(el('summary', 'Explorar por assunto'));
      function navigation(items) {
        const nav = el('nav', '', 'rules-topics');
        nav.setAttribute('aria-label', 'Assuntos das regras');
        for (const topic of items) {
          const item = button(topic.title, () => {
            assistant.close();
            selectedTopic = topic.id;
            resultsQuery = '';
            input.value = topic.title;
            renderSearch();
            view.parentElement.scrollTop = 0;
            back.focus({ preventScroll: true });
          });
          item.classList.add('rule-topic');
          item.title = topic.sources.join(' · ');
          nav.append(item);
        }
        return nav;
      }
      group.append(navigation(topics.slice(0, 6)));
      if (topics.length > 6) {
        const more = el('details', '', 'rules-more');
        more.append(el('summary', `Mais assuntos (${topics.length - 6})`), navigation(topics.slice(6)));
        group.append(more);
      }
      view.append(group);
    }
    if (summary.childElementCount > 1) view.append(summary);
    if (!hasContent()) {
      view.append(
        el('p', emptyMessage()),
        button('Abrir manual', () => {
          const selected = game;
          const doc = data.documents.find((item) => item.id === findDocument(game)?.id) || data.documents[0];
          close();
          void openManual(selected, { documentId: doc?.id });
        }),
      );
    }
  }
  function renderResults(results) {
    view.dataset.query = input.value.trim();
    view.replaceChildren();
    if (!results.length) {
      view.append(el('p', hasContent() ? 'Não encontramos essa informação. Tente outro termo ou consulte o manual.' : emptyMessage()));
      return;
    }
    const direct = results.filter((r) => r.matchType !== 'related'),
      related = results.filter((r) => r.matchType === 'related');
    function more(label, items) {
      if (!items.length) return;
      const details = el('details', '', 'rules-more');
      details.append(el('summary', label + ' (' + items.length + ')'));
      details.addEventListener('toggle', () => {
        if (!details.open || details.dataset.loaded) return;
        details.dataset.loaded = 'true';
        for (const result of items) details.append(resultCard(result));
      });
      view.append(details);
    }
    if (selectedTopic) {
      view.append(resultCard(results[0]));
      more('Outras fontes e trechos', results.slice(1));
    } else if (direct.length) {
      view.append(resultCard(direct[0]));
      more('Mais resultados', direct.slice(1));
      more('Trechos relacionados', related);
    } else {
      view.append(el('p', 'Não encontramos uma resposta direta. Este trecho pode ajudar.', 'rules-related-notice'), resultCard(related[0]));
      more('Mais trechos relacionados', related.slice(1));
    }
  }
  function renderSearch() {
    if (!game || !dialog.open || mode === 'chat') return;
    questionControls();
    ++searchSequence;
    message();
    if (!input.value.trim()) return overview();
    back.hidden = false;
    view.replaceChildren(el('p', 'Pesquisando…'));
    worker.postMessage({ type: 'query', id: searchSequence, query: input.value, topicId: selectedTopic });
  }
  worker.onmessage = ({ data }) => {
    if (data.id !== searchSequence || data.query !== input.value.trim() || !dialog.open || mode === 'chat') return;
    if (data.error) {
      errors.set('search', data.error);
      message();
    } else {
      searchResults = data.results;
      resultsQuery = data.query;
      questionControls();
      renderResults(data.results);
    }
  };
  worker.onerror = () => {
    errors.set('search', 'Não foi possível iniciar a consulta. Feche e tente novamente.');
    message();
  };
  async function loadIndexes(token) {
    layoutController?.abort();
    layoutController = new AbortController();
    const control = layoutController;
    const target = game;
    const entries = await Promise.all(
      gameDocuments(game).map(async (document) => {
        try {
          return { document, index: await repository.getTechnicalIndex(target, document) };
        } catch (error) {
          return { document, error };
        }
      }),
    );
    if (token !== sequence || !game) return;
    errors.delete('layout');
    // Um PDF por vez: documentos múltiplos não multiplicam memória e workers.
    for (const entry of entries) {
      if (token !== sequence || !game || control.signal.aborted) return;
      if (!indexMatches(entry.index, documentGame(target, entry.document))) continue;
      try {
        entry.index = await readableIndex(repository, target, entry.document, entry.index, { scope, signal: control.signal, permitted: () => token === sequence && !!game });
      } catch (error) {
        if (control.signal.aborted) return;
        errors.set('layout', `Não foi possível organizar um documento. ${fileErrorMessage(error)}`);
      }
    }
    if (token !== sequence || !game) return;
    indexes = entries.filter((entry) => indexMatches(entry.index, documentGame(game, entry.document)));
    const failed = entries.filter((entry) => entry.error);
    if (failed.length) errors.set('index', `Um documento não pôde ser pesquisado. ${fileErrorMessage(failed[0].error)}`);
    else errors.delete('index');
    context();
    renderSearch();
  }
  async function loadKnowledge(token) {
    if (!game || !dialog.open || token !== sequence) return;
    if (!observation) {
      observation = observeKnowledge(repository, game, {
        onRecord(record) {
          if (token !== sequence || !game || !dialog.open) return;
          knowledge = usableKnowledge(record?.knowledge, game);
          errors.delete('knowledge');
          context();
          renderSearch();
        },
        onError(error) {
          if (token !== sequence || !game || !dialog.open) return;
          errors.set('knowledge', `As explicações estão indisponíveis. ${error.status === 401 || error.status === 403 ? fileErrorMessage(error) : 'A consulta dos PDFs continua disponível.'}`);
          message();
        },
      });
    }
    await observation.refresh();
  }
  function close() {
    assistant.close();
    ++sequence;
    layoutController?.abort();
    ++searchSequence;
    clearTimeout(timer);
    observation?.close();
    observation = null;
    worker.postMessage({ type: 'context', indexes: [], documents: [], guide: null, knowledge: null, currentHash: '' });
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
    if (dialog.open) dialog.close();
    if (!document.querySelector('dialog[open]:not(#reader)')) document.body.classList.remove('modal-open');
    combined.clear();
    mix.replaceChildren();
    selector.replaceChildren();
    picker.reset();
    game = published = knowledge = null;
    indexes = [];
    errors.clear();
    loading = false;
    selectedTopic = null;
    back.hidden = true;
    input.value = '';
    searchResults = [];
    resultsQuery = '';
    view.replaceChildren();
    status.textContent = '';
    fromReader = false;
    returnFocus?.focus({ preventScroll: true });
    returnFocus = null;
    return true;
  }
  $('guide-close').onclick = close;
  back.onclick = () => {
    if (fromReader) return close();
    if (mode === 'chat') {
      assistant.hide();
      renderSearch();
      (selectedTopic ? back : input).focus({ preventScroll: true });
      return;
    }
    ++searchSequence;
    clearTimeout(timer);
    assistant.close();
    selectedTopic = null;
    errors.delete('assistant');
    message();
    input.value = '';
    overview();
    view.parentElement.scrollTop = 0;
    input.focus({ preventScroll: true });
  };
  dialog.addEventListener('close', () => {
    // Um evento enfileirado do fechamento anterior não fecha uma consulta reaberta.
    if (!dialog.open && game) close();
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  input.oninput = () => {
    selectedTopic = null;
    errors.delete('assistant');
    questionControls();
    back.hidden = !input.value.trim();
    ++searchSequence; // Descarta respostas antigas antes do próximo debounce.
    view.dataset.query = '';
    view.replaceChildren(el('p', 'Pesquisando…'));
    clearTimeout(timer);
    timer = setTimeout(renderSearch, 150);
  };
  input.onkeydown = (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing && !ask.hidden) {
      event.preventDefault();
      ask.click();
    }
  };
  queryForm.onsubmit = (event) => {
    event.preventDefault();
    clearTimeout(timer);
    renderSearch();
  };
  ask.onclick = () => {
    questionControls();
    if (ask.hidden || ask.disabled || !game) return;
    const query = input.value.trim();
    const compatible = (doc) => doc && (!game.edition || !doc.edition || game.edition === doc.edition);
    const result =
      resultsQuery === query &&
      searchResults.find((item) => {
        if (selectedTopic && item !== searchResults[0]) return false;
        const doc = findDocument(game, item.documentId || 'main');
        return item.page && compatible(doc) && item.sourceHash === doc.manual.sha256 && inScope(doc);
      });
    const primary = findDocument(game);
    const doc = selector.value ? findDocument(game, selector.value) : compatible(primary) && primary.documentType !== 'expansao' ? primary : gameDocuments(game).find((doc) => compatible(doc) && doc.documentType !== 'expansao');
    const reference = result || (doc && !(selectedTopic && searchResults[0]?.page) && { title: 'Regras do jogo', documentId: doc.id, sourceHash: doc.manual.sha256, page: 1, documentName: documentName(doc) });
    const question = !selectedTopic
      ? query
      : /^(componentes?( principais)?|conteudo|material|pecas)$/.test(selectedTopic)
        ? 'Quais são os componentes do jogo? Liste as quantidades, para que servem e como são usados na partida.'
        : `Como funciona “${query}” na prática? Explique as condições, a sequência, o resultado e as exceções aplicáveis.`;
    if (!reference || !assistant.ask(question, reference, !selectedTopic)) {
      errors.set('assistant', 'Não há documento compatível para esta pergunta. Confira os PDFs e a edição do jogo.');
      message();
    }
  };
  const panel = {
    close,
    isBusy: () => false,
    updateSession(session) {
      assistant.updateSession();
      questionControls();
      if (!session.canRead || sessionUid !== session.user?.uid) close();
      sessionUid = session.user?.uid;
      if (game && dialog.open) renderSearch();
    },
    reconcile(games) {
      if (!game) return;
      const next = games.find((item) => item.id === game.id);
      if (!next) return close();
      panel.invalidate(next);
    },
    invalidate(next) {
      if (game?.id !== next.id) return;
      if (next.deleting) return close();
      const changed = assistantIdentity(game) !== assistantIdentity(next);
      game = next;
      if (changed) {
        if (fromReader) return close();
        assistant.invalidate();
        configureScope();
        selectedTopic = null;
        searchResults = [];
        resultsQuery = '';
        ++sequence;
        observation?.close();
        observation = null;
        knowledge = usableKnowledge(knowledge, game);
        indexes = [];
        context();
        renderSearch();
        void panel.refreshIndexes();
      }
    },
    async refreshIndexes() {
      if (fromReader || !game || !dialog.open) return;
      const token = sequence;
      await Promise.all([loadIndexes(token), loadKnowledge(token)]);
    },
    async open(nextGame, initialScope = '', reference) {
      close();
      if (!repository.session.canRead) return;
      returnFocus = document.activeElement;
      game = nextGame;
      if (reference) {
        fromReader = true;
        dialog.showModal();
        const draft = reference.selection ? 'O que esse trecho significa na prática?' : '';
        if (!assistant.compose({ ...reference, title: 'Página ' + reference.page }, draft)) {
          close();
          throw new Error('Não foi possível consultar esta edição do manual.');
        }
        return;
      }
      configureScope(initialScope);
      loading = true;
      questionControls();
      const token = ++sequence;
      $('guide-mode').textContent = 'CONSULTAR REGRAS';
      input.hidden = false;
      document.querySelectorAll('dialog[open]').forEach((node) => node.close());
      document.body.classList.add('modal-open');
      dialog.showModal();
      overview();
      view.parentElement.scrollTop = 0;
      input.focus({ preventScroll: true });
      await Promise.all([
        loadIndexes(token),
        loadKnowledge(token),
        (async () => {
          try {
            const guide = await repository.getGuide(game);
            if (token !== sequence || !game) return;
            published = guide ? { ...guide, sections: guide.sections.filter((section) => !staleSection(game, section, guide.sourceHash)) } : null;
          } catch (error) {
            if (token === sequence) errors.set('legacy', `O conteúdo revisado não pôde ser carregado. ${fileErrorMessage(error)}`);
          }
          if (token === sequence && game) {
            context();
            renderSearch();
          }
        })(),
      ]);
      if (token === sequence && game) {
        loading = false;
        context();
        renderSearch();
      }
    },
  };
  return panel;
}
