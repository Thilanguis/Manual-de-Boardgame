import test from 'node:test';
import assert from 'node:assert/strict';
import { repairIndex, refreshGuide, guideIdentity } from '../js/rules-maintenance.js';
import { findDocument } from '../js/documents.js';
const blob = new Blob(['PDF']);
const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())).toString('hex');
const game = { id: 'abc', title: 'Jogo', manual: { sha256, pages: 2 } };
const doc = findDocument(game);
const session = { isOwner: true, canEdit: true, storageStatus: { rulesGuideProtocol: 2 } };
const original = {
  schemaVersion: 1,
  gameId: 'abc',
  sharedRevision: 1,
  sourceHash: sha256,
  pageCount: 2,
  analysisComplete: true,
  headings: [],
  pages: [
    { page: 1, text: 'Quando o baralho acabar, cada participante termina sua rodada e conta seus pontos.' },
    { page: 2, text: '', ocrStatus: 'low-confidence' },
  ],
};
const ocr = async (_, g, index) => {
  index.pages[1] = { page: 2, text: 'Se houver empate entre os participantes, todos eles compartilham a vitória.', ocrStatus: 'done' };
};
test('revisão de índices recupera apenas lacunas e confirma gravação sem alterar o PDF', async () => {
  let saved = original,
    writes = 0;
  const repo = {
    session,
    getTechnicalIndex: async () => saved,
    getDocumentManual: async () => blob,
    saveTechnicalIndex: async (g, d, index) => {
      saved = index;
      writes++;
    },
  };
  assert.equal((await repairIndex(repo, game, doc, { ocr })).gained, 1);
  assert.equal((await repairIndex(repo, game, doc, { ocr })).updated, false);
  assert.equal(writes, 1);
  assert.equal(saved.pages[0].text, original.pages[0].text);
  assert.equal(original.pages[1].text, '');
});
test('revisão não sobrescreve uma versão concorrente ou aceita outro PDF', async () => {
  let reads = 0;
  const repo = { session, getTechnicalIndex: async () => ({ ...original, sharedRevision: ++reads }), getDocumentManual: async () => blob };
  await assert.rejects(repairIndex(repo, game, doc, { ocr }), /outra sessão/);
  await assert.rejects(repairIndex({ ...repo, getDocumentManual: async () => new Blob(['Outro']) }, game, doc, { ocr }), /PDF mudou/);
  await assert.rejects(repairIndex({ ...repo, session: {} }, game, doc), /proprietário/);
});
test('guia antigo é substituído uma vez e só com a identidade correta', async () => {
  let record = null,
    calls = 0;
  const repo = {
    session,
    getKnowledge: async () => record,
    generateKnowledge: async (g, options) => {
      assert.deepEqual(options, { force: true, rulesOnly: true, expectedIdentity: guideIdentity(game) });
      calls++;
      return (record = { status: 'ready', revision: 1, knowledge: { rulesGuideVersion: 2, sections: [{ page: 1, quote: original.pages[0].text }] } });
    },
  };
  assert.equal(await refreshGuide(repo, game), 'atualizado');
  assert.equal(await refreshGuide(repo, game), 'atual');
  assert.equal(calls, 1);
  await assert.rejects(refreshGuide({ ...repo, session: {} }, game), /acesso/);
});
