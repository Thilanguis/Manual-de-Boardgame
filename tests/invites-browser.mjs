import '../scripts/test-guard.mjs';
import assert from 'node:assert/strict';
import { browserDependencies } from './browser-dependencies.mjs';
import { mkdir } from 'node:fs/promises';
const { chromium } = browserDependencies('playwright');
const base = process.env.ACERVO_TEST_URL || 'http://127.0.0.1:4186';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  await mkdir('test-output/invites', { recursive: true });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === '/js/app.js') return route.fulfill({ contentType: 'text/javascript', body: '' });
    return route.continue();
  });
  await page.goto(base + '/?local=1#convite');
  await page.evaluate(async () => {
    const { createAdminPanel } = await import('/js/admin-panel.js');
    const { createAccountPanel } = await import('/js/account-panel.js');
    document.getElementById('session-loading').hidden = true;
    document.body.classList.add('access-approved');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    Object.defineProperty(navigator, 'share', { value: async data => { window.shared = data.url; } });
    const repository = {
      subscribePending(cb) { cb([], { initial: true }); return () => {}; },
      loginGoogle: async () => { window.usedGoogle = true; },
      register: async name => { window.registered = name; }
    };
    const root = document.getElementById('login-dialog');
    window.account = createAccountPanel({ root, getRepository: () => repository, getSession: () => ({}),
      openDialog: () => root.showModal(), closeDialog: () => root.close(), onNotice() {}, onError: String });
    const admin = createAdminPanel({ repository, config: {}, onNotice() {}, onError: String });
    admin.updateSession({ mode: 'firebase', canApproveUsers: true, canManageUsers: true, canConfigure: true, user: { uid: 'fixture' } });
    document.getElementById('manage-button').click();
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.locator('#admin-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.screenshot({ path: 'test-output/invites/manage-' + width + '.png' });
  }
  await page.click('#copy-invite');
  await page.click('#share-invite');
  const link = await page.inputValue('#invite-link');
  assert.equal(link, 'https://thilanguis.github.io/Manual-de-Boardgame/#convite');
  assert.deepEqual(await page.evaluate(() => [window.copied, window.shared]), [link, link]);
  await page.evaluate(() => { document.getElementById('admin-dialog').close(); window.account.open(); });
  assert.ok(await page.isVisible('#register-form'));
  assert.ok(await page.isVisible('#google-login-button'));
  await page.screenshot({ path: 'test-output/invites/register.png' });
  await page.click('#register-form [data-auth-view=login]');
  assert.ok(await page.isVisible('#login-form'));
  await page.click('[data-auth-view=recovery]');
  assert.equal(await page.isVisible('#google-login'), false);
  await page.click('#recovery-form [data-auth-view=login]');
  await page.click('#google-login-button');
  assert.ok(await page.evaluate(() => window.usedGoogle));
  await page.evaluate(() => window.account.open());
  for (const [key, value] of Object.entries({ name: 'Teste', email: 'teste@example.test', password: 'senha-teste', confirmation: 'senha-teste' }))
    await page.fill('#register-form [name=' + key + ']', value);
  await page.click('#register-submit');
  assert.equal(await page.evaluate(() => window.registered), 'Teste');
  assert.deepEqual(errors, []);
  console.log('Convite, cópia, compartilhamento e cadastro simulados com sucesso.');
} finally {
  await browser.close();
}
