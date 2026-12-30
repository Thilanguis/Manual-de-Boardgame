import test from 'node:test';
import assert from 'node:assert/strict';
import { lessonParts, lessonChapters, missingParts, lessonDocuments } from '../js/lesson-model.js';
import { phrases } from '../js/narration.js';

const doc = { id: 'main', manual: { sha256: 'v1', pages: 1 } };
const extra = { id: 'extra', manual: { sha256: 'other', pages: 1 }, documentType: 'expansao' };
const game = { id: 'game', title: 'Jogo', manual: doc.manual, documents: { main: doc, extra } };
const sources = [doc, extra].map((d) => ({ id: d.id, documentId: d.id, sourceHash: d.manual.sha256, pages: [{ page: 1, text: 'Cada participante escolhe uma carta.' }] }));
const section = { sourceId: 'main', page: 1, quote: 'escolhe uma carta', topic: 'turnos', text: 'Escolha uma carta.', title: 'Turno' };
test('cada expansão tem seu próprio roteiro e os complementos ficam com a base', () => {
  const all = {
    ...game,
    edition: '2',
    documents: { ...game.documents, help: { ...extra, id: 'help', documentType: 'complemento' }, solo: { ...extra, id: 'solo', documentType: 'solo' }, second: { ...extra, id: 'second' }, other: { ...extra, id: 'other', edition: '1' } },
  };
  const ids = (id) => lessonDocuments(all, id).map((d) => d.id);
  assert.deepEqual(ids('main'), ['main', 'help']);
  assert.deepEqual(ids('second'), ['second']);
  assert.deepEqual(ids('extra'), ['extra']);
  assert.deepEqual(ids('help'), []);
  assert.deepEqual(ids('unknown'), []);
});
test('inclui novidades do PDF antigo com frases completas se faltam as explicações da expansão', () => {
  const index = {
    schemaVersion: 1,
    gameId: 'game',
    documentId: 'extra',
    sourceHash: 'other',
    pageCount: 1,
    language: 'pt-BR',
    pages: [{ page: 1, text: 'COVIS\nQuando você entrar no covil, deve escolher uma carta.' }],
    headings: [{ page: 1, title: 'COVIS' }],
  };
  const [item] = lessonParts(game, extra, { index });
  assert.equal(item.topic, 'novidades');
  assert.equal(item.documentId, 'extra');
  assert.equal(item.origin, 'PDF');
  assert.equal(lessonParts(game, extra, { index, knowledge: { sources, sections: [{ ...section, sourceId: 'extra' }] } }).length, 1);
  index.pages[0].text = 'COVIS\nQuando você entrar no covil, deve escolher uma carta ou';
  assert.deepEqual(lessonParts(game, extra, { index }), []);
});
test('roteiro legado exige página, versão e citação e isola expansões', () => {
  const knowledge = {
    sources,
    sections: [section, section, { ...section, quote: 'ausente', text: 'errado' }, { ...section, sourceHash: 'v0', text: 'antigo' }, { ...section, review: 'rejected', text: 'descartado' }, { ...section, sourceId: 'extra', text: 'Expansão' }],
  };
  assert.deepEqual(
    lessonParts(game, doc, { knowledge }).map((p) => p.text),
    [section.text],
  );
  assert.deepEqual(
    lessonParts(game, extra, { knowledge }).map((p) => p.text),
    ['Expansão'],
  );
  assert.equal(lessonParts(game, doc, { knowledge: { sources, sections: [{ ...section, page: 2 }] } }).length, 0);
});
test('capítulos ordenados, resumo, etapas e ausência de regras', () => {
  const knowledge = { sources, sections: ['turnos', 'objetivo', 'preparacao', 'vitoria', 'pontuacao', 'componentes'].map((topic) => ({ ...section, topic, text: topic })) };
  const parts = lessonParts(game, doc, { knowledge });
  assert.deepEqual(missingParts(parts, false), []);
  assert.deepEqual(
    lessonChapters(parts, 'full').map((p) => p.id),
    ['objetivo', 'componentes', 'preparacao', 'turnos', 'fim'],
  );
  assert.equal(lessonChapters(parts, 'steps').length, 6);
  assert.equal(lessonChapters(parts, 'quick').length, 3);
  assert.equal(missingParts([parts[0]], false).length, 3);
});
test('índice de manual antigo é aproveitado e descartado quando o PDF muda', () => {
  const index = { schemaVersion: 1, gameId: 'game', sourceHash: 'v1', pageCount: 1, pages: [{ page: 1, text: 'PREPARAÇÃO\nDistribua duas cartas para cada pessoa antes da partida.' }], headings: [{ page: 1, title: 'PREPARAÇÃO' }] };
  assert.equal(lessonParts(game, doc, { index })[0].origin, 'PDF');
  assert.deepEqual(lessonParts(game, extra, { index }), []);
  assert.deepEqual(lessonParts(game, doc, { index: { ...index, sourceHash: 'old' } }), []);
});
test('expansão em inglês usa só tradução do texto atual ou explicação em português com referência', () => {
  const text = 'When you enter this room, you must draw one card from the deck.';
  const page = { page: 1, text };
  const index = { schemaVersion: 1, gameId: 'game', documentId: 'extra', sourceHash: 'other', pageCount: 1, language: 'en', pages: [page], headings: [] };
  assert.deepEqual(lessonParts(game, extra, { index }), []);
  page.translation = { sourceText: text, targetLanguage: 'pt-BR', text: 'PREPARAÇÃO\nDistribua duas cartas para cada pessoa antes da partida.' };
  assert.equal(lessonParts(game, extra, { index })[0].origin, 'Tradução do PDF');
  page.text += ' Updated.';
  assert.deepEqual(lessonParts(game, extra, { index }), []);
  const knowledge = { sources: [{ ...sources[1], pages: [page] }], sections: [{ ...section, sourceId: extra.id, quote: 'draw one card', text: 'Compre uma carta.' }] };
  assert.equal(lessonParts(game, extra, { index, knowledge })[0].text, 'Compre uma carta.');
});
test('narração respeita frases e mantém o conteúdo', () => {
  const text = 'Primeiro, abra o jogo. ' + 'Selecione uma peça e passe a vez. '.repeat(30);
  const result = phrases(text);
  assert.equal(result[0], 'Primeiro, abra o jogo.');
  assert.equal(result.join(' '), text.trim());
  assert.ok(result.every((t) => t.length <= 175));
});
