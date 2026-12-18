import '../scripts/test-guard.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { realIndex } from './real-index-fixture.mjs';
import { selectRuleEvidence, validateRuleAnswer } from '../worker/src/rule-assistant.js';
import { textQuality } from '../js/text-quality.js';
import { searchRules } from '../js/guide-model.js';
const cases = [
  ['Manual de regras - Coffee Rush Inverno (1).pdf', 'Quais são os componentes do jogo? Liste as quantidades, para que servem e como são usados na partida.', 1],
  ['Senhor dos aneis DUEL.pdf', 'Como funciona o turno?', 3],
  ['resident_evil pt-BR.pdf', 'Como atacar um inimigo?', 8],
  ['dead_by_daylight_sem_perda_20paginas.pdf', 'Como atacar?', 14],
  ['ZCD001-EN-Rulebook.pdf', 'Como atacar?', 21],
];
const report = [];
for (const [pdf, question, page] of cases) {
  const index = await realIndex(pdf),
    original = JSON.stringify(index);
  const sha256 = createHash('sha256')
    .update(await readFile('PDFs/' + pdf))
    .digest('hex');
  assert.equal(index.sourceHash, sha256);
  const game = { id: index.gameId, title: pdf, manual: { sha256, pages: index.pageCount, name: pdf } };
  const sources = [{ id: 'manual-1', name: pdf, sourceHash: sha256, documentId: 'main', documentType: 'principal', pages: index.pages.filter((p) => textQuality(p.text).readable) }];
  const selected = selectRuleEvidence(game, sources, { documentId: 'main', sourceHash: sha256, page, topic: 'Regras do jogo' }, question);
  if (pdf.includes('Coffee Rush')) {
    const ask = (question) => selectRuleEvidence(game, sources, { documentId: 'main', sourceHash: sha256, page: 1, topic: 'Regras do jogo' }, question).evidence;
    const tie = 'Como funciona o desempate?';
    const local = searchRules(index, null, tie, { currentHash: sha256 })[0];
    assert.equal(local.page, 6);
    assert.equal(local.matchType, 'direct');
    assert.match(local.text, /compartilham a vitória/);
    assert.match(ask(tie)[0].text, /Curtida[\s\S]*Cookie[\s\S]*compartilham a vitória/);
    const combined = ask('Como termina a partida e o que acontece se houver empate na pontuação?').slice(0, 8);
    assert(combined.some((item) => /mesmo número de turnos/.test(item.text)));
    assert(combined.some((item) => /compartilham a vitória/.test(item.text)));
    const end = ask('O que acontece quando acaba o baralho de pedidos?').slice(0, 8);
    assert(end.some((item) => item.page === 6 && /mesmo número de turnos/.test(item.text)));
    assert(end.some((item) => item.page === 6 && /Cartas de Pedido suficientes/.test(item.text)));
    assert.match(selected.evidence[0].text, /Componentes/);
    assert(
      selected.evidence.some((item) => item.page === 2),
      'inclui a preparação além da lista ilustrada',
    );
  }
  if (pdf.startsWith('dead_by_daylight')) {
    const guide = await realIndex('Dead_by_Daylight_Guia_Personagens');
    const documents = {
      main: { id: 'main', documentType: 'principal', manual: game.manual },
      guide: { id: 'guide', documentType: 'complemento', manual: { sha256: guide.sourceHash, pages: guide.pageCount } },
    };
    const manuals = [...sources, { id: 'manual-2', documentId: 'guide', sourceHash: guide.sourceHash, pages: guide.pages.filter((p) => textQuality(p.text).readable) }];
    const ask = (question) => selectRuleEvidence({ ...game, documents }, manuals, { documentId: 'main', sourceHash: sha256, page: 1, topic: 'Regras do jogo' }, question).evidence.slice(0, 8);
    const birds = ask('oq acontece se a artista ou os sobreviventes interagirem com os corvos?');
    assert(birds.some((ref) => ref.documentId === 'guide' && /Corvos Terríveis/.test(ref.text)));
    for (const action of ['DISPARADA', 'VASCULHAR']) assert(birds.some((ref) => ref.documentId === 'main' && ref.text.includes('CORVO – ' + action)));
    const hook = ask('Quando o killer movimenta o sobrevivente no colo até enganchar ele vai revelando tb conforme andando?');
    assert.equal(hook[0].page, 15);
    assert.match(hook[0].text, /não vira\s+Adereços/);
  }
  assert(selected.evidence.length <= 12);
  assert(
    selected.evidence.some((e) => e.page === page),
    pdf + ': preserva a página contextual',
  );
  const evidence = selected.evidence.find((e) => e.page === page);
  const answer = validateRuleAnswer(
    {
      language: 'pt-BR',
      insufficient: false,
      blocks: [{ kind: 'explanation', text: 'Texto simulado apenas para validar o vínculo de referência; não é uma resposta real do Gemini.', citations: [{ id: evidence.id, quote: evidence.text.slice(0, 120) }] }],
    },
    selected.evidence,
  );
  const ref = answer.blocks[0].citations[0];
  assert.equal(ref.page, page);
  assert.equal(ref.sourceHash, sha256);
  assert(index.pages[page - 1].text.includes(ref.quote));
  assert.equal(JSON.stringify(index), original);
  report.push({ pdf, page, hashVerified: true, selectedPassages: selected.evidence.length, selectedCharacters: selected.evidence.reduce((n, e) => n + e.text.length, 0), quoteFoundLiterally: true, simulatedAnswer: true });
}
await mkdir('test-output/rule-assistant', { recursive: true });
await writeFile('test-output/rule-assistant/real-evidence.json', JSON.stringify(report, null, 2));
console.log(`Recuperação do Worker: ${cases.length} índices de PDFs reais, hashes e citações literais conferidos; zero chamadas Gemini.`);
