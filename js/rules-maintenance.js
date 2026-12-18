import { gameDocuments, documentGame } from './documents.js';
import { analyzePdf, indexMatches } from './pdf-index.js';
import { extendOcrIndex, ocrCoverage } from './pdf-knowledge.js';
import { readablePage } from './text-quality.js';

export function guideIdentity(game) {
  return { title: game.title, edition: game.edition || '', manualHash: game.manual.sha256, documents: gameDocuments(game).map((d) => [d.id, d.manual.sha256]) };
}

// Exclusivo da revisão explícita. Não roda ao entrar na biblioteca.
export async function repairIndex(repo, game, doc, { signal, ocr = extendOcrIndex } = {}) {
  if (!repo.session.isOwner) throw new Error('Revisão restrita ao proprietário.');
  const view = documentGame(game, doc);
  const original = await repo.getTechnicalIndex(game, doc);
  if (original && !indexMatches(original, view)) throw new Error('O índice pertence a outro PDF.');
  const before = original ? ocrCoverage(original) : { readable: 0, total: doc.manual.pages };
  if (before.readable === before.total && original.analysisComplete !== false && !original.legacyShared) return { ...before, gained: 0, updated: false };
  let index = structuredClone(original);
  if (!index || index.analysisComplete === false || before.failed || before.pending) {
    const blob = await repo.getDocumentManual(game, doc, { signal });
    index = await analyzePdf(blob, view, { signal, previous: index });
    for (const retry of [true, false]) {
      const coverage = ocrCoverage(index);
      if (retry ? coverage.failed : coverage.pending) await ocr(blob, view, index, { signal, retry });
    }
  }
  const after = ocrCoverage(index);
  const gained = after.readable - before.readable;
  const updated = after.readable > 0 && (gained > 0 || !!original?.legacyShared || original?.analysisComplete === false || (before.pending > 0 && !after.pending));
  if (updated) {
    if (original?.pages.some((p, i) => readablePage(p) && index.pages[i]?.text !== p.text)) throw new Error('A revisão alterou texto já legível.');
    const current = await repo.getTechnicalIndex(game, doc);
    if (original?.sharedRevision !== current?.sharedRevision || current?.sharedFileId !== original?.sharedFileId || !!current !== !!original) throw new Error('O índice mudou em outra sessão.');
    signal?.throwIfAborted();
    await repo.saveTechnicalIndex(game, doc, index, { state: after.readable === after.total ? 'ready' : 'partial', signal });
    const saved = await repo.getTechnicalIndex(game, doc);
    if (!saved || saved.sourceHash !== index.sourceHash || ocrCoverage(saved).readable < after.readable) throw new Error('Não foi possível confirmar a leitura do índice salvo.');
  }
  return { ...after, gained, updated };
}

export async function refreshGuide(repo, game, updated = false) {
  if (!repo.session.isOwner || !repo.session.canEdit || !(repo.session.storageStatus?.rulesGuideProtocol >= 2)) throw new Error('Verifique o acesso e a versão do servidor.');
  const existing = await repo.getKnowledge(game);
  const current = (k) => k?.rulesGuideVersion >= 2 && k.sections.some((s) => s.review !== 'rejected' && s.page && s.quote);
  if (!updated && current(existing?.knowledge)) return 'atual';
  if (existing?.status === 'running') return 'em andamento';
  const record = await repo.generateKnowledge(game, { rulesOnly: true, force: true, expectedIdentity: guideIdentity(game) });
  if (record?.status !== 'ready' || !current(record.knowledge)) return record?.status === 'quota' ? 'quota' : 'revisar';
  const confirmed = await repo.getKnowledge(game);
  return confirmed?.revision === record.revision && current(confirmed?.knowledge) ? 'atualizado' : 'revisar';
}
