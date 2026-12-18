import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshRules, preserveKnowledgeCorrections } from '../src/game-knowledge.js';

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
