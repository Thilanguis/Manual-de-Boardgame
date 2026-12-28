import '../scripts/test-guard.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const require = createRequire(resolve(process.env.ACERVO_TEST_MODULES, 'package.json'));
const { chromium } = require('playwright');
const real = await readFile(process.env.ACERVO_RESIDENT_PDF || 'PDFs/resident_evil pt-BR.pdf');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const requests = [],
    errors = [];
  await context.route('**/*', (r) => (['127.0.0.1', 'localhost'].includes(new URL(r.request().url()).hostname) ? r.continue() : r.abort()));
  await context.route('**/js/app.js', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await context.route('**/__pdf_fixture/*', async (r) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (r.request().headers().range) {
      const [, start, end] = /bytes=(\d+)-(\d+)/.exec(r.request().headers().range).map(Number);
      requests.push({ start, end });
      return r.fulfill({ status: 206, headers: { 'Content-Range': 'bytes ' + start + '-' + end + '/' + real.length }, body: real.subarray(start, end + 1) }).catch(() => {});
    }
    requests.push({ path: new URL(r.request().url()).pathname, range: r.request().headers().range || null });
    await r.fulfill({ contentType: 'application/pdf', body: real }).catch(() => {});
  });
  const cover = process.env.PDF_PREVIEW && (await readFile(process.env.PDF_PREVIEW));
  if (cover) await context.route('**/fixture-cover.jpg', (r) => r.fulfill({ contentType: 'image/jpeg', body: cover }));
  const page = await context.newPage();
  if (process.env.PDF_MOBILE) await page.setViewportSize({ width: 390, height: 844 });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(process.env.ACERVO_TEST_URL || 'http://127.0.0.1:4186');
  const pageCount = Number(process.env.PDF_PAGES || 22);
  await page.evaluate(async (pageCount) => {
    document.body.classList.add('access-approved');
    document.querySelector('#session-loading').hidden = true;
    const { createReader } = await import('/js/reader.js');
    const manual = { sha256: 'a'.repeat(64), pages: pageCount, name: 'Manual.pdf' };
    globalThis.testGame = {
      id: 'reader-fixture',
      title: 'Manual de teste',
      manual,
      primaryDocumentId: 'main',
      documents: { main: { id: 'main', name: 'Resident Evil', manual }, extra: { id: 'extra', name: 'Complemento', manual: { ...manual, pages: 2, name: 'Complemento.pdf', sha256: 'b'.repeat(64) } } },
    };
    globalThis.testController = new AbortController();
    globalThis.testErrors = [];
    const repository = (globalThis.testRepository = {
      session: { canRead: true },
    });
    globalThis.testReader = createReader({ repository, getProgress: () => ({ page: window.resume }), saveProgress: () => {}, onError: (e) => globalThis.testErrors.push(e.message) });
  }, pageCount);

  if (cover)
    await page.evaluate(() => {
      testGame.sources = { cover: { source: 'Primeira página do PDF' } };
      testRepository.getCoverURL = async () => '/fixture-cover.jpg';
    });
  for (let i = 0; i < Number(process.env.PDF_RUNS || 3); i++)
    for (const progressive of process.env.PDF_RUNS ? [true] : [false, true]) {
      requests.length = 0;
      await page.evaluate(
        async ({ size, warm, resume }) => {
          window.resume = resume;
          testGame.manual.size = size;
          testController.abort();
          globalThis.testController = new AbortController();
          testRepository.getManualSource = async () => ({ url: '/__pdf_fixture/main', headers: { 'X-Document-Hash': 'a'.repeat(64) }, size, pages: testGame.manual.pages, signal: testController.signal });
          window.previewMs = null;
          const observer = new MutationObserver(() => {
            if (document.querySelector('.reader-preview')) {
              window.previewMs = Math.round(performance.now() - start);
              observer.disconnect();
            }
          });
          if (testGame.sources) observer.observe(document.querySelector('#reader-pages'), { childList: true, subtree: true });
          if (warm) {
            testReader.prepare(testGame);
            await new Promise((resolve) => setTimeout(resolve, warm));
          }
          window.start = performance.now();
          await testReader.open(testGame);
          window.loaded = performance.now() - start;
        },
        { size: progressive ? real.length : 0, warm: Number(process.env.PDF_WARM_MS || 0), resume: Number(process.env.PDF_RESUME || 1) },
      );
      if (process.env.PDF_SKIP_COVER) {
        await page.evaluate(() => {
          window.skipStart = performance.now();
          document.querySelector('#page-next').click();
        });
        await page.waitForFunction(() => document.querySelector('[data-page-number="2"] [data-painted]'));
        console.log('página 2 sem esperar a capa', await page.evaluate(() => Math.round(performance.now() - skipStart)));
        assert.equal(await page.locator('.reader-preview').count(), 0);
        await page.evaluate(() => testReader.close());
        continue;
      }
      await page.waitForFunction(() => document.querySelector('[data-page-number="' + resume + '"] [data-painted]'));
      const paintMs = await page.evaluate(() => Math.round(performance.now() - start));
      const reused = await page.evaluate(() => document.querySelector('[data-page-number="' + resume + '"] [data-painted]').dataset.reused);
      assert.equal(await page.locator('.reader-preview').count(), 0);
      if (cover && !process.env.PDF_RESUME && !process.env.PDF_WARM_MS) assert(await page.evaluate(() => previewMs !== null && previewMs < performance.now() - start));
      if (process.env.PDF_WARM_MS && real.length / pageCount >= 4194304) assert.equal(requests.length, 1);
      const count = requests.length;
      await page.evaluate(() => {
        window.nextStart = performance.now();
        document.querySelector('#page-next').click();
      });
      await page.waitForFunction(() => document.querySelector('[data-page-number="' + (resume + 1) + '"] [data-painted]'));
      console.log(progressive ? 'progressivo' : 'integral', {
        openMs: await page.evaluate(() => Math.round(loaded)),
        paintMs,
        reused,
        previewMs: await page.evaluate(() => previewMs),
        requests: count,
        offsets: requests.slice(0, count).map((r) => r.start ?? 0),
        page2Ms: await page.evaluate(() => Math.round(performance.now() - nextStart)),
      });
      if (process.env.PDF_REOPEN) {
        await page.evaluate(() => testReader.close());
        const before = requests.length;
        await page.evaluate(async () => {
          window.again = performance.now();
          await testReader.open(testGame);
        });
        await page.waitForFunction(() => document.querySelector('[data-page-number="' + resume + '"] [data-painted]'));
        console.log('Reabertura', await page.evaluate(() => Math.round(performance.now() - again)), requests.length - before);
        assert.equal(await page.evaluate(() => document.querySelector('[data-page-number="' + resume + '"] [data-painted]').dataset.reused), 'true');
        assert.equal(requests.length, before);
      }
      assert.deepEqual(await page.evaluate(() => testErrors), []);
      await page.evaluate(() => testReader.close());
    }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
