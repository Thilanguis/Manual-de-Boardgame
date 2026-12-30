import test from 'node:test';
import assert from 'node:assert/strict';
import { knowledgeKey, matchesManualSet, refreshRules, preserveKnowledgeCorrections } from '../src/game-knowledge.js';

test('atualizar a preparação da base não apaga a preparação comprovada de uma expansão', () => {
  const sources = ['base', 'extra'].map((id) => ({ id, documentId: id, sourceHash: id, pages: [{ page: 1, text: 'Distribua as cartas.' }] }));
  const sections = sources.map(({ id }) => ({ sourceId: id, topic: 'preparacao', page: 1, quote: 'Distribua as cartas.', review: 'unreviewed' }));
  const updated = { ...sections[0], text: 'Distribua as cartas.' };
  assert.deepEqual(refreshRules({ sources, sections }, { sources, sections: [updated] }).sections, [updated, sections[1]]);
});

test('atualizar guia mantém perfil, fontes públicas, decisões e assuntos ainda comprovados', () => {
  const source = { id: 'manual-1', sourceHash: 'abc', documentId: 'main', pages: [{ page: 2, text: 'Em caso de empate, divida a vitória.' }] };
  const old = {
    sources: [source, { id: 'public' }],
    profile: { title: 'Jogo' },
    sections: [
      { review: 'manual', topic: 'acoes', sourceId: source.id, text: 'Correção' },
      { review: 'unreviewed', topic: 'turnos', sourceId: source.id, text: 'Resumo antigo' },
      { review: 'unreviewed', topic: 'vitoria', sourceId: source.id, page: 2, quote: 'divida a vitória.' },
      { review: 'unreviewed', topic: 'componentes', sourceId: source.id, page: 2, quote: 'texto ausente' },
    ],
  };
  const next = { rulesGuideVersion: 2, sources: [source], sections: [{ topic: 'turnos', text: 'Novo' }], profile: {} };
  const result = preserveKnowledgeCorrections(refreshRules(old, next), old);
  assert.deepEqual(result.profile, old.profile);
  assert.equal(result.rulesGuideVersion, 2);
  assert.deepEqual(result.sources, old.sources);
  assert.deepEqual(result.sections, [old.sections[0], next.sections[0], old.sections[2]]);
  assert.throws(() => refreshRules(old, { ...next, sources: [{ ...source, sourceHash: 'outro' }] }), /fontes mudaram/);
});

test('ordem dos complementos no mapa não altera a identidade e arquivos divergentes continuam bloqueados', async () => {
  const game = { documents: Object.fromEntries(['main', 'guia', 'cartas'].map((id) => [id, { id, manual: { sha256: id + '-hash' } }])) };
  const pairs = [
    ['main', 'main-hash'],
    ['cartas', 'cartas-hash'],
    ['guia', 'guia-hash'],
  ];
  const reversed = { ...game, documents: Object.fromEntries(Object.entries(game.documents).reverse()) };
  assert.equal(await knowledgeKey(game, true), await knowledgeKey(reversed, true));
  assert.equal(matchesManualSet(pairs, game), true);
  assert.equal(matchesManualSet([...pairs.slice(0, 2), pairs[1]], game), false);
  assert.equal(matchesManualSet([...pairs.slice(0, 2), ['guia', 'outro']], game), false);
  assert.equal(matchesManualSet(null, game), false);
});
