import { usableKnowledge } from './knowledge-model.js';
import { normalizeText } from './model.js';
import { documentGame, gameDocuments, documentName, primaryDocumentId } from './documents.js';
import { extractMetadata } from './recognition.js';
import { knowledgeMatchesIdentity } from './information-identity.js';
import { textQuality } from './text-quality.js';
import { indexMatches } from './pdf-index.js';
import { ruleCategory, staleSection } from './guide-model.js';
import { translatedValue, isPortuguese } from './translation.js';
import { ruleTextLanguage } from './rule-language.js';
import { splitPassages } from './rule-passages.js';

const chapters = [
  ['objetivo', 'O que queremos fazer', 'Vamos começar pelo objetivo.'],
  ['componentes', 'Componentes', 'Antes de montar a mesa, vamos conhecer o material.'],
  ['preparacao', 'Preparação da mesa', 'Agora vamos preparar a partida.'],
  ['turnos', 'Como funciona a rodada', 'Vamos ver como a partida avança.'],
  ['acoes', 'O que fazer na sua vez', 'Estas são as opções durante a partida.'],
  ['novidades', 'Regras da expansão', 'Vamos conhecer as regras desta expansão.'],
  ['exemplo', 'Uma jogada na prática', 'Vamos acompanhar um exemplo do manual.'],
  ['fim', 'Fim da partida e resultado', 'E como termina a partida?'],
  ['perguntas', 'Dúvidas e exceções', 'Antes de começar, vale lembrar estes detalhes.'],
];
const groups = { 'visao-geral': 'objetivo', mecanicas: 'turnos', conceitos: 'acoes', movimento: 'acoes', combate: 'acoes', pontuacao: 'fim', vitoria: 'fim' };
function topicOf(title) {
  if (/\bexemplo\b/i.test(title)) return 'exemplo';
  if (/fim da partida|como vencer|final da partida|condicoes de vitoria/.test(normalizeText(title))) return 'fim';
  return { Objetivo: 'objetivo', Componentes: 'componentes', Preparação: 'preparacao', Turnos: 'turnos', Ações: 'acoes', Combate: 'acoes', 'Pontuação e vitória': 'fim', 'Regras especiais': 'perguntas', 'Dúvidas frequentes': 'perguntas' }[
    ruleCategory(title)
  ];
}
export function lessonDocuments(game, documentId = primaryDocumentId(game)) {
  const all = gameDocuments(game);
  const primary = all.find((d) => d.id === primaryDocumentId(game));
  const compatible = (d) => !game.edition || !d.edition || game.edition === d.edition;
  const selected = all.find((d) => d.id === documentId);
  if (selected?.documentType === 'expansao') return [selected];
  if (!primary || selected !== primary) return [];
  const helpers = all.filter((d) => d.id !== primary.id && compatible(d) && ['complemento', 'referencia', 'faq', 'errata'].includes(d.documentType));
  return [primary, ...helpers];
}
export function lessonParts(game, doc, { knowledge, guide, index } = {}) {
  const parts = [],
    seen = new Set();
  function add(item, topic, origin) {
    const text = item.text?.trim();
    if (!text || textQuality(text).corrupt || !Number.isInteger(item.page) || item.page < 1 || item.page > doc.manual.pages || !chapters.some(([id]) => id === topic)) return;
    if (/\b(spoilers?|solucao do enigma|revelacao secreta|final secreto)\b/.test(normalizeText(item.title))) return;
    const key = normalizeText(text);
    if (!key || seen.has(key)) return;
    seen.add(key);
    const extra = doc.documentType === 'expansao';
    const helper = !extra && doc.id !== primaryDocumentId(game);
    parts.push({ topic, title: item.title, text, page: item.page, origin, category: item.topic, documentId: doc.id, sourceName: extra || helper ? documentName(doc) : 'Jogo base', extra, helper });
  }
  for (const item of guide?.sections || []) {
    if ((item.documentId || 'main') !== doc.id || staleSection(game, item, guide.sourceHash) || item.translationPending || !isPortuguese(ruleTextLanguage(item.language, item.text))) continue;
    add(item, topicOf(item.title), 'Guia');
  }
  const verified = (!knowledge?.gameId || knowledge.gameId === game.id) && knowledgeMatchesIdentity(knowledge, game) ? usableKnowledge(knowledge, game) : null;
  for (const item of verified?.sections || []) {
    const source = verified.sources.find((s) => s.id === item.sourceId);
    if (!source?.pages || (source.documentId || 'main') !== doc.id) continue;
    const topic = /^exemplo\b/i.test(item.title) ? 'exemplo' : groups[item.topic] || item.topic;
    add(item, topic, item.review === 'manual' ? 'Revisão' : 'Gemini');
  }
  // Um índice legado pode completar um capítulo ausente. Nunca narre como IA o texto literal.
  if (indexMatches(index, documentGame(game, doc))) {
    const covered = new Set(parts.filter((p) => p.category !== 'visao-geral').map((p) => p.topic));
    const detected = extractMetadata(
      index.pages
        .slice(0, 6)
        .map((p) => p.text.slice(0, 2500))
        .join(' '),
    ).language;
    for (const page of index.pages) {
      const translation = translatedValue(page.translation, page.text);
      const text = translation || page.searchLayout?.text || page.text;
      if (page.searchLayout?.needsPdf || page.searchLayout?.literalRows || (!translation && !isPortuguese(ruleTextLanguage(detected === 'other' ? index.language || doc.language : detected, text))) || (text.match(/[.…]{3,}/g) || []).length >= 3)
        continue;
      const originalHeadings = index.headings.filter((h) => h.page === page.page && !h.printedPage);
      const headings = translation ? originalHeadings.map((h) => ({ ...h, title: translatedValue(h.translation, h.title) })).filter((h) => h.title) : originalHeadings;
      for (const part of splitPassages(text, headings, page.page)) {
        let topic = topicOf(part.searchTitle || part.title);
        if (
          !topic &&
          doc.documentType === 'expansao' &&
          !covered.has('acoes') &&
          !covered.has('turnos') &&
          /^[A-ZÀ-Ý]/.test(part.title) &&
          /^[A-ZÀ-Ý0-9]/.test(part.text) &&
          /[.!?][”"')]*$/.test(part.text) &&
          !/credito|autor|agradecimento|sumario|indice|cenario|aventura|missao|spoiler/.test(normalizeText(part.title)) &&
          /\b(?:voce|deve|pode|quando|cada jogador|ao colocar|ao descobrir|sempre que)\b/.test(normalizeText(part.text)) &&
          (part.searchTitle || page.searchLayout?.readingHeadings?.length)
        )
          topic = 'novidades';
        if (!topic || covered.has(topic) || part.text.length < 30 || !/[a-zà-ÿ]{3}/.test(part.text)) continue;
        add(part, topic, translation ? 'Tradução do PDF' : 'PDF');
      }
    }
  }
  return parts;
}
export function lessonChapters(parts, mode, expansion = false) {
  const result = [];
  for (const [id, title, intro] of chapters) {
    if (mode === 'quick' && !['objetivo', 'turnos', 'acoes', 'fim'].includes(id) && !parts.some((p) => p.extra && p.topic === id)) continue;
    let items = parts.filter((p) => p.topic === id);
    items = items.filter((p) => p.category !== 'visao-geral' || !items.some((q) => q.documentId === p.documentId && q.category !== 'visao-geral'));
    if (!items.length) continue;
    if (mode === 'quick') {
      const byDoc = new Map();
      for (const item of items) if (!byDoc.has(item.documentId) || item.category === 'vitoria') byDoc.set(item.documentId, item);
      items = [...byDoc.values()];
    }
    if (mode === 'steps') {
      for (const [n, item] of items.entries()) result.push({ id, title: item.title || title, intro: n === 0 ? intro : item.title + '.', items: [item] });
    } else result.push({ id, title, intro, items });
  }
  if (expansion && result.length) result[0].intro = 'Vamos aprender a jogar com esta expansão. ' + result[0].intro;
  return result;
}
export function missingParts(parts, expansion) {
  if (expansion) return [];
  return chapters.filter(([id]) => ['objetivo', 'preparacao', 'turnos', 'fim'].includes(id) && !parts.some((p) => p.topic === id && p.category !== 'visao-geral')).map(([, title]) => title.toLowerCase());
}
