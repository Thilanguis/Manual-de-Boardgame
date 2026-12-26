import { staleSection } from './guide-model.js';
import { gameDocuments, documentName } from './documents.js';
import { confirmAction } from './confirmation.js';
import { guideIdentity } from './rules-maintenance.js';
import { knowledgeSummary, verifiedKnowledgeFields } from './knowledge-model.js';
import { observeKnowledge } from './knowledge-observer.js';
import { currentKnowledgeStatus } from './knowledge-status.js';
const el = (tag, text = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};
export function createKnowledgePanel({ root, repository, onNotice, openManual }) {
  const edits = new Map();
  let game,
    record,
    reviewed = [],
    sequence = 0,
    timer,
    dirty = false,
    active = false,
    observation;
  const button = (text, action) => {
    const node = el('button', text);
    node.type = 'button';
    node.className = 'button secondary small';
    node.onclick = async () => {
      const token = sequence;
      node.disabled = true;
      try {
        await action();
      } catch (error) {
        if (token === sequence) onNotice(error.message);
      } finally {
        node.disabled = false;
      }
    };
    return node;
  };
  async function load() {
    if (!active || !game) return;
    if (!observation) {
      const token = sequence;
      reviewed = [];
      if (repository.getGuide && gameDocuments(game).length > 1) {
        void repository
          .getGuide(game)
          .then((guide) => {
            if (token !== sequence || !active || !repository.session.canRead || !repository.session.canEdit) return;
            reviewed = guide?.sections.filter((section) => !staleSection(game, section, guide.sourceHash)) || [];
            if (record && !dirty) render();
          })
          .catch(() => {
            if (token === sequence && active) onNotice('Não foi possível contar os assuntos do guia revisado.');
          });
      }
      observation = observeKnowledge(repository, game, {
        onRecord(next) {
          if (token !== sequence || !active || !repository.session.canEdit || !repository.session.canRead) return;
          if (!dirty) {
            record = next;
            render();
          }
        },
        onError(error) {
          if (!active || token !== sequence) return;
          if (!root.querySelector('.knowledge-summary')) root.replaceChildren(el('p', 'Não foi possível abrir o guia de regras.'), button('Tentar novamente', load));
          onNotice(error.message);
        },
      });
    }
    await observation.refresh();
  }
  function render() {
    record = currentKnowledgeStatus(record);
    root.replaceChildren();
    if (!game || !repository.session.canEdit || !repository.session.canRead) return;
    const summary = knowledgeSummary(record, game);
    const count = summary.sections.length + reviewed.length;
    const status = {
      running: 'Analisando os manuais…',
      waiting_index: 'Os PDFs ainda estão sendo preparados.',
      not_started: count ? '' : 'Nenhum assunto salvo para estes PDFs.',
      ready: count ? '' : 'A análise não encontrou assuntos disponíveis para estes PDFs.',
    };
    const label = el('p', status[record?.status] ?? (record?.message || (count ? '' : 'Nenhum assunto salvo para estes PDFs.')));
    label.className = 'knowledge-status';
    label.setAttribute('role', 'status');
    if (label.textContent) root.append(label);
    if (count) {
      const info = el('p', count === 1 ? '1 assunto salvo' : `${count} assuntos salvos`);
      info.className = 'knowledge-summary';
      if (summary.analyzedAt) info.append(el('span', ` · Análise de ${new Date(summary.analyzedAt).toLocaleDateString('pt-BR')}`));
      root.append(info);
    }
    const analysis = el('div');
    analysis.className = 'management-analysis';
    if (repository.generateKnowledge && !['pending_configuration', 'pending_authorization'].includes(record?.status)) {
      const update = button('Analisar PDFs com IA', async () => {
        const token = sequence;
        const target = game;
        const accepted = await confirmAction({
          title: 'Atualizar o guia de regras?',
          message: 'A análise usa a cota de IA e mantém as correções salvas.' + (dirty ? ' As alterações ainda não salvas serão descartadas.' : ''),
          accept: dirty ? 'Descartar e analisar' : 'Analisar PDFs',
        });
        if (!accepted || token !== sequence || !active || !repository.session.canEdit || !repository.session.canRead) return;
        clearTimeout(timer);
        const submitted = new Map(edits);
        try {
          const health = repository.session.storageStatus;
          const options = health?.rulesGuideProtocol >= 2 && health.manualKnowledgeProtocol >= 1 ? { rulesOnly: true, expectedIdentity: guideIdentity(target) } : health?.profileMetadataProtocol >= 2 ? { includePublic: true } : {};
          const next = await repository.generateKnowledge(target, { force: true, ...options });
          if (token !== sequence) return;
          if (next?.status !== 'quota') {
            for (const [id, value] of submitted) if (edits.get(id) === value) edits.delete(id);
            dirty = edits.size > 0;
          }
          record = next;
        } catch (error) {
          if (token !== sequence) return;
          if (error.record?.status !== 'quota') throw error;
          record = error.record;
        }
        render();
        observation?.update(record);
      });
      const cooldown = record?.status === 'quota' && record.retryAt > Date.now();
      update.disabled = record?.status === 'running' || cooldown;
      analysis.append(el('p', count ? 'Mudou algum PDF? Uma nova análise atualiza o guia e mantém suas correções salvas.' : 'Gere explicações para a consulta de regras a partir dos manuais.'), update);
      root.append(analysis);
      if (cooldown) {
        root.append(el('p', `Nova tentativa disponível em ${new Date(record.retryAt).toLocaleString('pt-BR')}.`));
        clearTimeout(timer);
        timer = setTimeout(
          () => {
            if (game) render();
          },
          Math.min(record.retryAt - Date.now() + 50, 2147483647),
        );
      }
    }
    const documents = gameDocuments(game);
    if (summary.limitations.length || summary.documents.length || documents.length > 1) {
      const limitations = el('details');
      limitations.append(el('summary', documents.length > 1 ? 'Resumos por PDF' : summary.limitations.length ? 'Fontes e limitações da análise' : 'PDFs analisados'));
      for (const doc of documents) {
        const sources = new Set(summary.documents.filter((source) => (source.documentId || 'main') === doc.id).map((source) => source.id));
        const total = summary.sections.filter((section) => sources.has(section.sourceId)).length + reviewed.filter((section) => (section.documentId || 'main') === doc.id).length;
        const status = total ? (total === 1 ? '1 assunto salvo' : total + ' assuntos salvos') : 'Sem resumo para este PDF';
        limitations.append(el('p', documentName(doc) + ' · ' + status));
      }
      for (const text of summary.limitations) limitations.append(el('p', text));
      root.insertBefore(limitations, analysis.parentNode ? analysis : null);
    }
    if (!summary.sections.length) return;
    const knowledge = { ...record.knowledge, fields: verifiedKnowledgeFields(record.knowledge, game) };
    const details = el('details');
    details.className = 'knowledge-details';
    details.append(el('summary', 'Revisar assuntos salvos'), el('p', 'Confira cada explicação da IA com a fonte antes de salvar uma correção.'));
    for (const section of summary.sections) {
      const row = el('details');
      row.className = 'knowledge-section';
      row.dataset.knowledgeSection = section.id;
      row.append(el('summary', section.title));
      const text = el('textarea');
      text.value = edits.get(section.id) ?? section.text;
      text.maxLength = 6000;
      text.setAttribute('aria-label', `Texto: ${section.title}`);
      text.oninput = () => {
        if (text.value === section.text) edits.delete(section.id);
        else edits.set(section.id, text.value);
        dirty = edits.size > 0;
      };
      row.append(
        text,
        button('Salvar correção', async () => {
          if (!text.value.trim()) throw new Error('Escreva a informação corrigida.');
          const token = sequence;
          const submitted = text.value;
          const next = await repository.reviewKnowledge(game, record.revision, [{ id: section.id, text: text.value, review: 'manual' }]);
          if (token !== sequence || !repository.session.canRead || !repository.session.canEdit) return;
          record = next;
          if (text.value === submitted) edits.delete(section.id);
          else edits.set(section.id, text.value);
          dirty = edits.size > 0;
          render();
        }),
      );
      const source = knowledge.sources.find((source) => source.id === section.sourceId);
      if (section.review === 'manual') row.append(el('small', 'Correção manual preservada'));
      if (source?.pages) {
        row.append(el('small', `${source.name} · página ${section.page}`), el('blockquote', section.quote));
        if (openManual) row.append(button('Abrir página do manual', () => openManual(game, { page: section.page, documentId: section.documentId, sourceHash: section.sourceHash })));
      } else if (/^https:\/\//.test(source?.url || '')) {
        const link = el('a', `${source.name} · ${source.license} ↗`);
        link.href = source.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        row.append(link, el('blockquote', section.quote));
      }
      details.append(row);
    }
    root.querySelector('.knowledge-summary').after(details);
  }
  return {
    async refresh() {
      if (!active || !game || dirty || !repository.session.canRead || !repository.session.canEdit) return;
      clearTimeout(timer);
      try {
        await load();
      } catch (error) {
        onNotice(error.message);
      }
    },
    open(next) {
      if (active && game?.id === next.id && dirty) return;
      observation?.close();
      observation = null;
      active = true;
      if (game?.id !== next.id) {
        edits.clear();
        dirty = false;
        record = null;
      }
      game = next;
      ++sequence;
      clearTimeout(timer);
      if (!dirty) root.replaceChildren(el('p', 'Carregando guia de regras…'));
      const token = sequence;
      void load().catch((error) => {
        if (token === sequence) root.replaceChildren(el('p', error.message));
      });
    },
    suspend() {
      active = false;
      ++sequence;
      clearTimeout(timer);
      observation?.close();
      observation = null;
    },
    close() {
      this.suspend();
      game = record = null;
      reviewed = [];
      edits.clear();
      dirty = false;
      root.replaceChildren();
    },
    isBusy: () => dirty,
  };
}
