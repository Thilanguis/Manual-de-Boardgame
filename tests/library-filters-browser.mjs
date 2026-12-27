import '../scripts/test-guard.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { browserDependencies } from './browser-dependencies.mjs';
import { libraryGames } from './library-filter-fixture.mjs';

const { chromium } = browserDependencies('playwright'),
  { PDFDocument, StandardFonts } = browserDependencies('pdf-lib');
const pdf = await PDFDocument.create(),
  font = await pdf.embedFont(StandardFonts.Helvetica);
pdf.addPage([595, 842]).drawText('Manual de teste da biblioteca', { x: 45, y: 740, size: 16, font });
const bytes = [...(await pdf.save())];
const base = process.env.ACERVO_TEST_URL || 'http://127.0.0.1:4186';
const out = 'test-output/library-filters';
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const external = [],
  errors = [],
  layouts = [];
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', (route) => {
    if (
      route
        .request()
        .url()
        .startsWith(base + '/')
    )
      return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  await context.route('**/config/app-config.js', (route) => route.fulfill({ contentType: 'text/javascript', body: 'export const APP_CONFIG={allowLocalDevelopment:true,firebase:null,fileStorage:{},maxPdfBytes:52428800};' }));
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base + '/?local=1');
  await page.waitForFunction(() => document.getElementById('connection-status').textContent.includes('Neste dispositivo'));
  await page.evaluate(
    async ({ games, bytes }) => {
      const { createLocalRepository } = await import('/js/local-repository.js');
      const repository = await createLocalRepository();
      const coverBlob = await (await fetch('/assets/icon-192.png')).blob();
      const data = { description: 'Jogo fictício para conferir filtros.', language: 'pt-BR', manual: { name: 'teste.pdf', pages: 1, sha256: 'a'.repeat(64), size: bytes.length, type: 'application/pdf' }, cover: {}, sources: {}, isPublic: true };
      for (const game of [...games, { ...games[0], id: 'hidden', title: 'Cadastro em exclusão', gameType: 'Tipo invisível', deleting: true }])
        await repository.saveGame({ ...data, ...game }, { manualBlob: new Blob([Uint8Array.from(bytes)], { type: 'application/pdf' }), coverBlob });
      repository.close();
    },
    { games: libraryGames, bytes },
  );
  await page.waitForFunction(() => document.querySelectorAll('.game-card').length === 5);
  const facet = (key) => page.locator(`[data-library-facet="${key}"]`);
  const titles = () => page.locator('.card-title').allTextContents();
  assert.doesNotMatch(await facet('gameType').textContent(), /Tipo invisível/);
  const open = () => page.locator('#more-filters').click();
  const close = () => page.locator('#filter-results').click();
  const option = (key, value) => facet(key).locator('[data-value="' + value + '"]');
  await open();
  assert.equal(await option('gameType', 'jogo de cartas').getAttribute('aria-label'), 'Jogo de cartas · 2');
  assert.equal(await option('category', 'fantasia').getAttribute('aria-label'), 'Fantasia · 2');
  assert.equal(await option('players', '6+').getAttribute('aria-label'), '6+ jogadores · 1');
  await option('players', '4').click();
  await option('duration', '30').click();
  assert.deepEqual(await titles(), ['Jantar de cartas']);
  assert.match(await page.locator('#game-count').textContent(), /1 de 5 jogos/);
  assert.ok(await option('mechanic', 'exploracao').isDisabled());
  await option('gameType', 'jogo de cartas').click();
  await option('mechanic', 'selecao de cartas').click();
  await close();
  await page.locator('.card-favorite').click();
  await page.locator('[data-filter=favorites]').click();
  assert.equal(await page.locator('[data-filter=quick]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-filter=favorites]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await titles(), ['Jantar de cartas']);
  for (const width of [1440, 820, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.locator('.library-heading').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await open();
    await page.locator('#library-filters').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    await page.screenshot({ path: out + '/painel-' + width + '.png' });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.getElementById('library-filters').scrollWidth > document.getElementById('library-filters').clientWidth + 1);
    assert.equal(overflow, false);
    await close();
    await page.locator('.game-card').evaluateAll(async (nodes) => {
      await Promise.all(nodes.flatMap((node) => node.getAnimations({ subtree: true }).map((animation) => animation.finished)));
      await Promise.all(nodes.flatMap((node) => [...node.querySelectorAll('img')].filter((image) => image.src).map((image) => image.decode())));
    });
    await page.screenshot({ path: `${out}/filtros-${width}.png` });
    layouts.push({ width, overflow });
  }
  await page.getByRole('button', { name: 'Remover Duração: Até 30 min', exact: true }).click();
  await open();
  assert.equal(await option('duration', '30').getAttribute('aria-pressed'), 'false');
  assert.equal(await option('mechanic', 'selecao de cartas').getAttribute('aria-pressed'), 'true');
  await close();
  await page.getByRole('button', { name: 'Remover Mecânica: Seleção de cartas', exact: true }).click();
  await page.locator('[data-filter=favorites]').click();
  assert.equal(await page.locator('.game-card').count(), 2);
  await page.locator('#search').fill('recursos');
  assert.equal(await page.locator('.game-card').count(), 0);
  await open();
  assert.match(await option('gameType', 'jogo de cartas').getAttribute('aria-label'), /Jogo de cartas · 0/);
  await close();
  assert.equal(await page.locator('#no-results').isVisible(), true);
  await page.locator('#clear-filters').click();
  assert.equal(await page.locator('.game-card').count(), 5);
  assert.equal(await page.locator('#library-active-filters').isVisible(), false);
  await page.locator('[data-filter=coop]').click();
  assert.deepEqual(await titles(), ['Bosque dos recursos']);
  await open();
  await option('category', 'fantasia').click();
  assert.equal((await titles()).length, 3);
  await page.locator('[data-clear-library-filters]').click();
  await option('age', '8').click();
  assert.deepEqual(await titles(), ['Jantar de cartas']);
  await page.locator('[data-clear-library-filters]').click();
  await close();
  await page.locator('#search').fill('dados');
  assert.deepEqual(await titles(), ['Dados e cartas']);
  await page.locator('#search').fill('gestao recursos');
  assert.deepEqual(await titles(), ['Bosque dos recursos']);
  await page.locator('[data-filter=all]').click();
  await page.locator('[data-filter=quick]').click();
  assert.deepEqual(await titles(), ['Jantar de cartas']);
  await page.locator('[data-filter=all]').click();
  await page.locator('#sort').selectOption('duration');
  assert.deepEqual((await titles()).slice(0, 3), ['Jantar de cartas', 'Bosque dos recursos', 'Dados e cartas']);
  await page.locator('[data-filter=favorites]').click();
  assert.deepEqual(await titles(), ['Jantar de cartas']);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('#nav-library').click();
  assert.equal(await page.locator('.game-card').count(), 5);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/report.json`,
    JSON.stringify({ layouts, external, errors, fixtureGames: 5, limitations: 'Aplicação completa e armazenamento local em contexto descartável, com jogos e PDF fictícios. Sem Firebase, Drive, Gemini ou dados reais do usuário.' }, null, 2),
  );
  console.log('Biblioteca: filtros combinados, contagens dinâmicas, aliases, favoritos independentes, remoção individual, busca ampliada e três larguras aprovados. Somente dados locais fictícios.');
} finally {
  await browser.close();
}
