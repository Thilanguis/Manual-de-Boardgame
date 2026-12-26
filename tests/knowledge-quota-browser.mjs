import '../scripts/test-guard.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const require = createRequire(resolve(process.env.ACERVO_TEST_MODULES, 'package.json'));
const { chromium } = require('playwright');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const reason of ['minute', 'day', 'untagged', 'provider']) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const knowledge = {
      fields: {},
      sources: [{ id: 'source', facts: { description: 'Conteúdo já revisado e salvo.' } }],
      sections: [{ id: 'saved', sourceId: 'source', quote: 'Conteúdo já revisado e salvo.', title: 'Regra revisada', text: 'Conteúdo já revisado e salvo.', review: 'accepted' }],
      unconfirmed: [],
    };
    const message =
      reason === 'provider'
        ? 'A cota gratuita da IA foi atingida. Tente novamente mais tarde.'
        : reason === 'untagged'
          ? 'O limite de geração foi atingido. Tente novamente mais tarde.'
          : reason === 'day'
            ? 'O limite diário do Acervo foi atingido (5 gerações).'
            : 'Há várias gerações recentes. Aguarde um minuto antes de tentar novamente.';
    const quota = { status: 'quota', ...(reason === 'untagged' ? {} : { reason: reason === 'provider' ? 'provider-rate-limit' : 'app-rate-limit' }), retryAt: reason === 'provider' ? 0 : Date.now() + 60000, message, knowledge };
    let generations = 0;
    await context.route('**/__quota-fixture', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="knowledge"></div>' }));
    await context.route('**/health', (route) => route.fulfill({ json: { knowledgeProtocol: 1 } }));
    await context.route('**/v1/games/fixture/knowledge', (route) => {
      if (route.request().method() === 'POST') {
        generations++;
        return route.fulfill({ status: 429, json: quota });
      }
      return route.fulfill({ json: reason === 'untagged' ? quota : { status: 'ready', knowledge } });
    });
    const page = await context.newPage();
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto(`${process.env.ACERVO_TEST_URL || 'http://127.0.0.1:4186'}/__quota-fixture`);
    await page.evaluate((fixture) => {
      window.reviewFixture = fixture;
    }, knowledge);
    await page.evaluate(async () => {
      const { createKnowledgePanel } = await import('/js/knowledge-panel.js');
      const { createDriveStorage } = await import('/js/drive-storage.js');
      const storage = createDriveStorage(
        { apiBase: location.origin },
        async () => 'fixture',
        () => 'owner',
      );
      const panel = createKnowledgePanel({
        root: document.querySelector('#knowledge'),
        repository: {
          reviewKnowledge: () =>
            new Promise((resolve) => {
              window.finishReview = () => resolve({ status: 'ready', knowledge: window.reviewFixture });
            }),
          session: { canEdit: true, canRead: true },
          getKnowledge: (game) => storage.knowledge(game),
          generateKnowledge: (game) => storage.knowledge(game, { force: true }),
        },
        onNotice: (text) => {
          window.notice = text;
        },
      });
      panel.open({ id: 'fixture' });
    });
    await page.getByText('Revisar assuntos salvos', { exact: true }).click();
    await page.locator('.knowledge-section > summary').click();
    assert.equal(await page.locator('textarea').inputValue(), 'Conteúdo já revisado e salvo.');
    assert.equal(generations, 0, 'Revisar assuntos salvos não dispara IA');
    if (reason === 'untagged') {
      await page.waitForFunction(() => document.querySelector('.knowledge-status')?.textContent.includes('O limite interno do Acervo foi removido'));
      assert.equal(generations, 0, 'abrir o registro legado não inicia geração');
      assert.equal(await page.getByRole('button', { name: 'Analisar PDFs com IA' }).isDisabled(), false);
    }
    await page.getByRole('button', { name: 'Analisar PDFs com IA' }).click();
    await page.locator('#action-confirmation .primary').click();
    await page.waitForFunction(
      (text) => document.querySelector('.knowledge-status')?.textContent === text && !document.querySelector('.management-analysis button')?.disabled,
      reason === 'provider' ? message : 'O limite interno do Acervo foi removido. Solicite uma nova análise para completar as informações. O conhecimento salvo foi preservado.',
    );
    assert.equal(generations, 1);
    assert.equal(await page.getByRole('button', { name: 'Analisar PDFs com IA' }).isDisabled(), false);
    assert.equal(await page.locator('textarea').inputValue(), 'Conteúdo já revisado e salvo.');
    if (reason !== 'provider') assert.doesNotMatch(await page.locator('#knowledge').textContent(), /Nova tentativa disponível em|5 gerações/);
    assert.doesNotMatch(await page.locator('#knowledge').textContent(), /Drive não respondeu/);
    if (reason === 'provider') {
      await page.locator('.knowledge-details > summary').click();
      await page.locator('.knowledge-section > summary').click();
      const field = page.locator('textarea');
      await field.fill('Primeira alteração');
      await page.getByRole('button', { name: 'Analisar PDFs com IA' }).click();
      await page.getByRole('button', { name: 'Cancelar' }).click();
      assert.equal(generations, 1);
      assert.equal(await field.inputValue(), 'Primeira alteração');
      await page.getByRole('button', { name: 'Salvar correção' }).click();
      await field.fill('Segunda alteração');
      await page.evaluate(() => window.finishReview());
      await page.locator('.knowledge-details:not([open])').waitFor();
      assert.equal(await field.inputValue(), 'Segunda alteração');
    }
    await context.close();
  }
  console.log('Chrome: bloqueios internos legados liberados; cota do provedor preservada; nenhuma repetição automática e texto salvo intacto.');
} finally {
  await browser.close();
}
