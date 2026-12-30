import '../scripts/test-guard.mjs';
import { browserDependencies as require } from './browser-dependencies.mjs';
import assert from 'node:assert/strict';
const { chromium } = require('playwright'),
  { PDFDocument } = require('pdf-lib');
const pdf = await PDFDocument.create();
for (const n of [1, 2]) pdf.addPage([500, 700]).drawText('Escolha uma carta. Passe a vez. Pagina ' + n, { x: 24, y: 620, size: 17 });
pdf.addPage();
const bytes = [...(await pdf.save())];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const base = process.env.ACERVO_TEST_URL || 'http://127.0.0.1:4186';
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 820 }, serviceWorkers: 'block' }),
      errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()));
    await page.route('**/js/app.js', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.goto(base);
    await page.evaluate(async (bytes) => {
      document.body.classList.add('access-approved');
      document.getElementById('session-loading').hidden = true;
      const { createLesson } = await import('./js/lesson.js'),
        { createReader } = await import('./js/reader.js');
      window.spoken = [];
      localStorage.setItem('acervo:voice:pt-br', 'Microsoft Maria');
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          getVoices: () => window.testVoices || [],
          addEventListener: (event, fn) => window.addEventListener(event, fn),
          speak: (u) => {
            window.current = u;
            spoken.push(u.text);
          },
          cancel: () => (window.current = null),
        },
      });
      window.SpeechSynthesisUtterance = class {
        constructor(text) {
          this.text = text;
        }
      };
      window.game = { id: 'fixture', manual: { sha256: 'match', pages: 3 }, title: 'Jogo de demonstração' };
      const repo = {
        session: { canRead: true },
        getManual: async () => new Blob([Uint8Array.from(bytes)]),
        getTechnicalIndex: async () => ({
          schemaVersion: 1,
          gameId: 'fixture',
          sourceHash: 'match',
          headings: [],
          pageCount: 3,
          pages: [
            { page: 1, text: '' },
            { page: 2, text: '' },
            { page: 3, text: 'Última página recuperada por OCR.' },
          ],
        }),
        getKnowledge: async () => ({
          knowledge: {
            sources: [{ id: 'a', sourceHash: 'match', pages: [{ page: 2, text: 'Escolha uma carta.' }] }],
            sections: ['objetivo', 'preparacao', 'turnos', 'vitoria'].map((topic, i) => ({ topic, title: ['Objetivo', 'Preparação', 'Turno', 'Vitória'][i], sourceId: 'a', page: 2, text: 'Explicação ' + i + '.', quote: 'Escolha uma carta.' })),
          },
        }),
      };
      window.readerApi = createReader({
        repository: repo,
        getProgress: () => null,
        saveProgress: () => {},
        onError: (e) => {
          throw e;
        },
      });
      window.testRepo = repo;
      window.lessonApi = createLesson(repo, readerApi);
      lessonApi.open(game);
    }, bytes);
    await page.waitForSelector('#lesson-chapters details');
    await page.evaluate(() => {
      window.testVoices = ['Daniel', 'Maria', 'Francisca'].map((name) => ({ name: 'Microsoft ' + name, lang: 'pt-BR', localService: name !== 'Francisca' }));
      window.dispatchEvent(new Event('voiceschanged'));
    });
    const voice = page.locator('#lesson .audio-voice');
    assert.equal(await voice.locator('optgroup option').count(), 8);
    const requests = [];
    await page.route('**/api/sintetizarVoz', (r) => {
      requests.push(r.request().postDataJSON());
      return r.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' } });
    });
    assert.equal(await voice.inputValue(), 'azure:pt-BR-YaraNeural');
    assert.equal(await page.locator('#reader-player .audio-voice').inputValue(), 'azure:pt-BR-YaraNeural');
    await page.click('#lesson .audio-settings button');
    await page.waitForFunction(() => document.querySelector('#lesson-player [role=status]').textContent.includes('indisponível'));
    assert.equal(requests[0].voice, 'pt-BR-YaraNeural');
    await voice.selectOption('Microsoft Maria');
    assert.equal(await voice.inputValue(), 'Microsoft Maria');
    await page.click('#lesson .audio-settings button');
    assert.equal(await page.evaluate(() => current.voice.name), 'Microsoft Maria');
    await page.click('#lesson .audio-settings button');
    await voice.selectOption('Microsoft Francisca');
    assert.equal(await page.locator('#reader-player .audio-voice').inputValue(), 'Microsoft Francisca');
    await voice.selectOption('Microsoft Maria');
    await page.screenshot({ path: 'test-output/lesson-' + width + '.png' });
    assert.equal(await page.locator('#lesson-chapters details').count(), 4);
    assert.ok(await page.locator('#lesson').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.click('#lesson-player button');
    assert.equal(await page.evaluate(() => current.voice.name), 'Microsoft Maria');
    await page.click('#lesson-player button');
    assert.equal(await page.locator('#lesson-player .primary').textContent(), 'Continuar');
    await page.click('#lesson-player button');
    await page.evaluate(() => {
      for (let i = 0; i < 25 && current; i++) current.onend();
    });
    assert.ok(await page.evaluate(() => spoken.includes('Explicação 3.')));
    await page.click('[data-mode=steps]');
    await page.click('#lesson-player button');
    await page.evaluate(() => {
      spoken.length = 0;
      for (let i = 0; i < 10 && current; i++) current.onend();
    });
    assert.equal(await page.evaluate(() => spoken.includes('Explicação 1.')), false);
    await page.locator('#lesson .lesson-actions button:last-child').first().click();
    await page.locator('#lesson details[open] .text-button').first().click();
    await page.waitForSelector('[data-page-number="2"] [data-rendered]');
    assert.equal(await page.inputValue('#page-number'), '2');
    await page.evaluate(() => {
      const node = document.querySelector('[data-page-number="2"] .textLayer span').firstChild;
      window.getSelection().setBaseAndExtent(node, 0, node, 7);
    });
    await page.click('#reader-listen');
    await page.waitForFunction(() => window.current?.text === 'Escolha');
    await page.evaluate(() => {
      const end = current.onend;
      window.current = null;
      end();
      window.getSelection().removeAllRanges();
    });
    assert.equal(await page.evaluate(() => current), null);
    await page.click('#reader-listen');
    await page.click('#reader-listen');
    await page.waitForFunction(() => window.current?.text === 'Escolha uma carta.');
    assert.equal(await page.evaluate(() => current.voice.name), 'Microsoft Maria');
    assert.ok(await page.evaluate(() => CSS.highlights.has('audio-line')));
    await page.selectOption('#reader-player [aria-label="Velocidade da voz"]', '1.5');
    assert.equal(await page.evaluate(() => current.rate), 1.5);
    await page.evaluate(() => {
      for (let i = 0; i < 10 && current; i++) current.onend();
    });
    await page.waitForFunction(() => window.current?.text.includes('OCR'));
    assert.equal(await page.inputValue('#page-number'), '3');
    await page.click('#reader-close');
    assert.equal(await page.evaluate(() => current), null);
    await page.evaluate(() => lessonApi.open(game));
    await page.waitForSelector('#lesson-chapters details');
    await page.click('#lesson-player button');
    await page.evaluate(() => lessonApi.reconcile([]));
    assert.ok(await page.evaluate(() => !current && !document.getElementById('lesson').open));
    await page.evaluate(() => {
      const docs = ['Base', 'Lairs & Lost Chambers', 'Underworld', 'Cartas traduzidas'].map((name, i) => ({
        name,
        id: ['main', 'a', 'b', 'help'][i],
        manual: { sha256: 'hash' + i, pages: 1 },
        documentType: ['principal', 'expansao', 'expansao', 'complemento'][i],
      }));
      const target = { ...game, title: 'CLANK! Catacombs', manual: docs[0].manual, documents: Object.fromEntries(docs.map((d) => [d.id, d])) };
      const knowledge = {
        sources: docs.map((d) => ({ id: d.id, documentId: d.id, sourceHash: d.manual.sha256, pages: [{ page: 1, text: 'Escolha uma carta.' }] })),
        sections: docs.map((d) => ({ topic: 'acoes', title: 'Ação', page: 1, quote: 'Escolha uma carta.', sourceId: d.id, text: 'Regra ' + d.name + '.' })),
      };
      testRepo.getKnowledge = async () => ({ status: 'ready', knowledge: { ...knowledge, sections: knowledge.sections.filter((s) => s.sourceId !== 'b') } });
      testRepo.getTechnicalIndex = async () => null;
      testRepo.session.canEdit = true;
      testRepo.session.storageStatus = { rulesGuideProtocol: 2, manualKnowledgeProtocol: 1, manualAiEnabled: true };
      testRepo.generateKnowledge = async (g, opts) => {
        window.generated = opts;
        return { status: 'ready', knowledge };
      };
      readerApi.open = (g, opts) => (window.opened = opts);
      lessonApi.open(target);
    });
    const chapters = page.locator('#lesson-chapters');
    await page.waitForSelector('#lesson-chapters details');
    assert.match(await chapters.innerText(), /Regra Base.*Regra Cartas traduzidas/s);
    assert.doesNotMatch(await chapters.innerText(), /Lairs|Underworld/);
    const picks = page.locator('#lesson-expansions button');
    assert.deepEqual(await picks.allTextContents(), ['Jogo base', 'Lairs & Lost Chambers', 'Underworld']);
    await picks.nth(1).click();
    await page.waitForSelector('#lesson-chapters details');
    assert.match(await chapters.innerText(), /Regra Lairs/);
    assert.doesNotMatch(await chapters.innerText(), /Base|Cartas traduzidas/);
    await picks.nth(2).click();
    await page.click('#lesson-update');
    await page.click('#action-confirmation .primary');
    await page.waitForSelector('#lesson-chapters details');
    assert.match(await chapters.innerText(), /Regra Underworld/);
    assert.equal(await page.evaluate(() => generated.rulesOnly && generated.expectedIdentity.documents.length), 4);
    await page.click('[data-mode=quick]');
    assert.equal(await chapters.locator('p').count(), 1);
    assert.ok(await page.locator('#lesson').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.screenshot({ path: 'test-output/editions-' + width + '.png' });
    await page.evaluate(() => (spoken.length = 0));
    await page.click('#lesson-player button');
    await page.evaluate(() => {
      for (let i = 0; i < 50 && current; i++) current.onend();
    });
    assert.match(await page.evaluate(() => spoken.join(' ')), /Regra Underworld/);
    await page.click('#lesson-player button');
    await picks.first().click();
    await page.waitForSelector('#lesson-chapters details');
    assert.doesNotMatch(await chapters.innerText(), /Underworld/);
    await picks.nth(2).click();
    await page.waitForSelector('#lesson-chapters details');
    assert.equal(await page.evaluate(() => current), null);
    assert.doesNotMatch(await chapters.innerText(), /Lairs/);
    await chapters.locator('.text-button').last().click();
    assert.deepEqual(await page.evaluate(() => opened), { documentId: 'b', sourceHash: 'hash2', page: 1 });
    assert.deepEqual(errors, []);
    console.log(width, 'OK');
    await page.close();
  }
} finally {
  await browser.close();
}
