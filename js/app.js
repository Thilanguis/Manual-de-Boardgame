import { createCoverPicker } from './cover-picker.js';
import { usableKnowledge } from './knowledge-model.js';
import { confirmAction } from './confirmation.js';
import { lockPrivateCache } from './private-cache.js';
import { cleanPreferences } from './preferences.js';
import { createPreparationQueue } from './preparation-queue.js';
import { createDocumentPanel } from './document-panel.js';
import { DOCUMENT_TYPES, gameDocuments, findDocument, expansionLabel, documentName } from './documents.js';
import { createGameSteps } from './game-steps.js';
import { titleCandidates } from './recognition.js';
import { createAccountPanel } from './account-panel.js';
import { APP_CONFIG } from '../config/app-config.js';
import { fileErrorMessage } from './file-errors.js';
import { centralDriveFailure, driveWarning } from './drive-diagnostics.js';
import { playersLabel, validateGame, normalizeGameDraft, safeImageUrl, durationRange, durationLabel, isTechnicalTitle, displayTitle, displayDescription } from './model.js';
import { filterLibraryGames } from './library-filter-model.js';
import { createLibraryFilters } from './library-filters.js';
import { inspectPdf, imageToJpeg } from './pdf.js';
import { createReader } from './reader.js';
import { createLesson } from './lesson.js';
import { setupPwa } from './pwa.js';
import { createAdminPanel } from './admin-panel.js';
import { statusLabel } from './permissions.js';
import { readableGame, unavailableReason } from './catalog-availability.js';
import { createGuidePanel } from './guide-panel.js';
import { createKnowledgePanel } from './knowledge-panel.js';
import { createMetadataForm } from './metadata-form.js';
import { sourceField } from './metadata-consolidation.js';
import { vocabularyTerm } from './game-vocabulary.js';
import { portugueseCandidate } from './catalog-language.js';
import { bggWebsiteSearch } from './bgg-client.js';
import { createResearchPanel } from './research-panel.js';
import { RESEARCH_VERSION } from './research-contract.js';
import { cachedIndex, indexCacheKey } from './index-cache.js';
import { addOcrPage } from './pdf-knowledge.js';
import { createDraftProfile } from './draft-profile.js';
import { createInformationFlow } from './information-flow.js';
import { pdfIndexCandidate } from './pdf-profile.js';
import { emptyValue } from './metadata-consolidation.js';
import { fieldLabels } from './research-client.js';

const $ = (id) => document.getElementById(id);
const state = { gamesLoading: true, games: [], filter: 'all', query: '', players: '', sort: 'recent', session: { resolving: true, canWrite: false, canRead: false, user: null }, selected: null, busy: false, importing: false };
const libraryFilters = createLibraryFilters({ root: $('biblioteca'), state, onChange: () => renderGrid(true) });
let repository,
  adminPanel,
  guidePanel,
  knowledgePanel,
  preparationQueue,
  preparationSignature = '',
  documentPanel,
  additionalFiles = [],
  registrationSavingId = null,
  savedRegistration = null,
  reader,
  lesson,
  draft = null,
  registrationOcr = null,
  manualBlob = null,
  draftCoverBlob = null,
  originalPdfCover = null,
  draftCoverURL = '',
  importAbort = null,
  importSequence = 0,
  noticeTimer,
  metadataForm,
  draftProfile,
  informationFlow,
  consolidatedDraft = null;
const gameSteps = createGameSteps({
  form: $('game-form'),
  dialog: $('upload-dialog'),
  getSession: () => state.session,
  getDocuments: () => [...gameDocuments(draft), ...additionalFiles],
  isBusy: () => state.busy || state.importing || researchPanel.isBusy() || informationFlow?.isBusy(),
  onEnter: (step) => {
    if (step === 2) {
      void informationFlow?.load();
      void researchPanel.loadExisting();
    } else if (step === 3) {
      researchPanel.cancel();
      informationFlow?.stop();
    }
  },
});
const localMode = APP_CONFIG.allowLocalDevelopment === true && ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).get('local') === '1';
if (localMode) document.body.classList.add('access-approved');
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}
function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function errorMessage(error) {
  if (error.uploadContext === 'large-pdf') return error.message;
  const messages = {
    'auth/user-disabled': 'Esta conta foi desativada. Entre em contato com o administrador.',
    'auth/user-not-found': 'E-mail ou senha incorretos.',
    'auth/wrong-password': 'E-mail ou senha incorretos.',
    'auth/popup-closed-by-user': 'O login com Google foi cancelado. Você pode tentar novamente ou usar e-mail e senha.',
    'auth/invalid-credential': 'E-mail ou senha incorretos.',
    'auth/invalid-email': 'Informe um e-mail válido.',
    'auth/too-many-requests': 'Muitas tentativas. Aguarde um pouco e tente novamente.',
    'auth/network-request-failed': 'Não foi possível conectar. Confira sua internet.',
    'auth/operation-not-allowed': 'Este método de acesso não está disponível. Tente outra opção ou fale com o administrador.',
    'auth/configuration-not-found': 'O serviço de acesso ainda não está pronto. Avise o administrador.',
    'auth/popup-blocked': 'O navegador bloqueou a janela de login. Permita popups para este site e tente novamente.',
    'auth/account-exists-with-different-credential': 'Esta conta usa outro método de login. Entre com e-mail e senha e vincule o Google em Minha conta para manter seu acesso.',
    'auth/email-already-in-use': 'Já existe uma conta com este e-mail. Entre ou use a recuperação de senha.',
    'auth/weak-password': 'Use uma senha com pelo menos oito caracteres.',
    'auth/unauthorized-domain': 'Este endereço não está autorizado para login. Use o endereço oficial do Acervo ou avise o administrador.',
    'resource-exhausted': 'O limite de uso foi atingido. Tente novamente mais tarde.',
    'permission-denied': 'Você não tem permissão para esta operação. Confira sua situação em Minha conta ou fale com o administrador.',
  };
  if (error.name === 'PasswordException') return 'Este PDF é protegido por senha. Importe uma cópia sem senha.';
  if (error.name === 'InvalidPDFException') return 'O PDF não pôde ser lido. Verifique se o arquivo está íntegro.';
  return messages[error.code] || error.message || 'Não foi possível concluir. Tente novamente.';
}
function showNotice(message, action = null, label = '') {
  clearTimeout(noticeTimer);
  $('notice-text').textContent = message;
  $('notice').hidden = false;
  $('notice-action').hidden = !action;
  $('notice-action').textContent = label;
  $('notice-action').onclick = action;
  if (!action) noticeTimer = setTimeout(() => ($('notice').hidden = true), 7500);
}
$('notice-close').onclick = () => {
  $('notice').hidden = true;
  clearTimeout(noticeTimer);
};
function storageKey(type) {
  return `acervo:${repository?.mode || (localMode ? 'local' : 'firebase')}:${APP_CONFIG.firebase?.projectId || 'device'}:${state.session.user?.uid || 'device'}:${type}`;
}
function readPreferences(type) {
  if (!state.session.canRead) return type === 'favorites' ? [] : {};
  try {
    return cleanPreferences(type, JSON.parse(localStorage.getItem(storageKey(type))));
  } catch {
    return type === 'favorites' ? [] : {};
  }
}
function writePreferences(type, value) {
  if (!state.session.canRead) return;
  try {
    localStorage.setItem(storageKey(type), JSON.stringify(cleanPreferences(type, value)));
  } catch {
    showNotice('Não foi possível guardar suas preferências neste navegador.');
  }
}
let syncUid, stopSync, syncGeneration = 0, syncWarning = false, retrySync;
function syncFailure(uid, error) {
  if (uid !== syncUid) return;
  const generation = syncGeneration;
  stopSync?.();
  stopSync = null;
  clearTimeout(retrySync);
  retrySync = setTimeout(() => {
    if (generation !== syncGeneration || state.session.user?.uid !== uid || !state.session.canRead) return;
    syncUid = undefined;
    syncLibrary(state.session);
  }, 60000);
  if (syncWarning) return;
  syncWarning = true;
  showNotice(error?.code === 'permission-denied'
    ? 'O servidor não autorizou a sincronização. Favoritos e leitura continuam salvos neste dispositivo.'
    : 'Não foi possível sincronizar favoritos e leitura. As alterações ficam neste dispositivo.');
}
function pushState(id, patch) {
  const uid = syncUid;
  const generation = syncGeneration;
  if (!uid || !stopSync) return;
  repository.saveLibraryState(uid, id, patch).then(() => {
    if (generation !== syncGeneration || uid !== state.session.user?.uid || typeof patch.favorite !== 'boolean') return;
    const pending = readPreferences('favorite-pending');
    if (pending[id] === patch.favorite) {
      delete pending[id];
      writePreferences('favorite-pending', pending);
    }
  }).catch(error => {
    if (generation === syncGeneration) syncFailure(uid, error);
  });
}
function syncLibrary(session) {
  const uid = session.canRead && repository?.watchLibraryState ? session.user?.uid : undefined;
  if (syncUid === uid) return;
  const generation = ++syncGeneration;
  clearTimeout(retrySync);
  stopSync?.();
  syncUid = uid;
  if (!uid) {
    syncWarning = false;
    return;
  }
  let initial = true;
  stopSync = repository.watchLibraryState(uid, records => {
    if (generation !== syncGeneration || syncUid !== uid || state.session.user?.uid !== uid || !state.session.canRead) return;
    syncWarning = false;
    const favorites = new Set(readPreferences('favorites')), reading = readPreferences('reading');
    const pending = readPreferences('favorite-pending');
    let changed = false, moved = false;
    for (const [id, record] of records) {
      if (!Object.hasOwn(pending, id) && typeof record.favorite === 'boolean' && favorites.has(id) !== record.favorite) {
        if (record.favorite) favorites.add(id);
        else favorites.delete(id);
        changed = true;
      }
      if (record.reading && (!reading[id] || record.reading.lastRead > reading[id].lastRead)) {
        reading[id] = record.reading;
        moved = true;
      }
    }
    if (initial) {
      initial = false;
      for (const id of new Set([...favorites, ...Object.keys(reading), ...Object.keys(pending)])) {
        const remote = records.get(id), patch = {};
        if (Object.hasOwn(pending, id)) patch.favorite = pending[id];
        else if (favorites.has(id) && remote?.favorite === undefined) patch.favorite = true;
        if (reading[id] && (!remote?.reading || reading[id].lastRead > remote.reading.lastRead)) patch.reading = reading[id];
        if (Object.keys(patch).length) pushState(id, patch);
      }
    }
    if (changed) {
      writePreferences('favorites', [...favorites]);
      renderGrid();
      if (state.selected) renderFavorite();
    }
    if (moved) {
      writePreferences('reading', reading);
      renderRecent();
    }
  }, error => {
    if (generation !== syncGeneration) return;
    syncFailure(uid, error);
  });
}
function getProgress(id) {
  return readPreferences('reading')[id];
}
function saveProgress(id, progress) {
  const reading = readPreferences('reading');
  if (reading[id]?.page === progress.page && reading[id]?.total === progress.total && progress.lastRead - reading[id].lastRead < 10000) return;
  reading[id] = progress;
  pushState(id, {reading: progress});
  writePreferences('reading', reading);
  const dismissed = readPreferences('reading-dismissed');
  if (dismissed[id]) {
    delete dismissed[id];
    writePreferences('reading-dismissed', dismissed);
  }
  renderRecent();
}
function toggleFavorite(id) {
  const favorites = readPreferences('favorites');
  const next = favorites.includes(id) ? favorites.filter((value) => value !== id) : [...favorites, id];
  writePreferences('favorites', next);
  if (repository?.watchLibraryState) writePreferences('favorite-pending', { ...readPreferences('favorite-pending'), [id]: next.includes(id) });
  pushState(id, {favorite: next.includes(id)});
  renderGrid();
  if (state.selected?.id === id) renderFavorite();
}
function showDialog(id) {
  $(id).showModal();
  document.body.classList.add('modal-open');
}
function closeDialog(id, { animateHero = false } = {}) {
  if (id === 'detail-dialog' && animateHero && heroDockGameId && state.session.canRead && !heroMotion.matches) {
    void closeHeroGame();
    return;
  }
  if (id === 'person-dialog') return adminPanel?.requestClose();
  if (id === 'login-dialog' && !localMode && !state.session.canRead) return;
  if (id === 'guide-dialog') {
    guidePanel?.close();
    return;
  }
  if (state.busy && ['upload-dialog', 'delete-dialog'].includes(id)) {
    showNotice('Aguarde a operação terminar para fechar.');
    return;
  }
  if (id === 'upload-dialog') {
    researchPanel.cancel();
    draftProfile?.cancel();
    informationFlow?.stop();
  }
  $(id).close();
}
document.querySelectorAll('[data-close]').forEach((button) => (button.onclick = () => closeDialog(button.dataset.close, { animateHero: true })));
document.querySelectorAll('dialog:not(#reader)').forEach((dialog) => {
  dialog.addEventListener('cancel', (event) => {
    if (dialog.id === 'detail-dialog') event.preventDefault();
    if (dialog.id === 'login-dialog' && !localMode && !state.session.canRead) event.preventDefault();
    if (state.busy && ['upload-dialog', 'delete-dialog'].includes(dialog.id)) {
      event.preventDefault();
      showNotice('Aguarde a operação terminar para fechar.');
    }
  });
  dialog.addEventListener('close', () => {
    if (!document.querySelector('dialog[open]')) document.body.classList.remove('modal-open');
    if (dialog.id === 'upload-dialog') {
      const saved = additionalFiles.length && draft?.id && state.games.some((game) => game.id === draft.id);
      resetDraft();
      if (saved) void preparationQueue?.update(state.games);
    }
    if (dialog.id === 'detail-dialog' && !$('game-management-dialog').open) documentPanel?.close();
    if (dialog.id === 'game-management-dialog') {
      knowledgePanel?.suspend();
      if (!$('detail-dialog').open) documentPanel?.close();
    }
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeDialog(dialog.id, { animateHero: true });
    }
  });
});
async function populateImage(image, game) {
  const id = game.id;
  image.dataset.gameId = id;
  image.hidden = true;
  image.removeAttribute('src');
  try {
    const url = await repository.getCoverURL(game);
    if (!state.session.canRead || image.dataset.gameId !== id || !url || !image.isConnected) return;
    image.src = url;
    image.hidden = false;
    image.onerror = () => {
      image.hidden = true;
      $('cover-warning').hidden = !state.session.canRead;
    };
  } catch (error) {
    if (state.session.canRead && image.isConnected && image.dataset.gameId === id) {
      image.title = fileErrorMessage(error);
      $('cover-warning').hidden = centralDriveFailure(error);
      $('cover-warning').title = fileErrorMessage(error);
    }
  }
}
function renderGrid(filterChanged = false) {
  const matches = state.games.flatMap((game) => game.sources?.catalog?.matches || []),
    bggMatch = matches.find((match) => match.source === 'bgg' && safeImageUrl(match.attributionLogo));
  $('ludopedia-attribution').hidden = !matches.some((match) => match.source === 'ludopedia');
  $('bgg-attribution').hidden = !bggMatch;
  if (bggMatch) {
    const img = document.createElement('img');
    img.src = bggMatch.attributionLogo;
    img.alt = 'Powered by BGG';
    img.width = 150;
    $('bgg-attribution').replaceChildren(img);
  }
  const available = state.games.filter(readableGame);
  const favorites = readPreferences('favorites');
  const games = filterLibraryGames(available, { ...state, favorites });
  libraryFilters.render(available, favorites, games.length);
  $('game-count').textContent = games.length === available.length ? `${available.length} ${available.length === 1 ? 'jogo' : 'jogos'}` : `${games.length} de ${available.length} jogos`;
  const grid = $('games-grid');
  const existing = new Map();
  if (filterChanged) {
    for (const card of grid.children) existing.set(card.querySelector('.card-main').dataset.gameId, card);
  }
  grid.classList.toggle('filtered-grid', filterChanged);
  grid.replaceChildren();
  $('empty-state').hidden = state.gamesLoading || available.length > 0;
  $('no-results').hidden = state.gamesLoading || !available.length || games.length > 0;
  renderUnavailable();
  const repair = state.games.filter((g) => isTechnicalTitle(g.title));
  $('title-repairs').hidden = !state.session.canEdit || !repair.length;
  $('title-repairs').replaceChildren();
  for (const game of state.session.canEdit ? repair : []) {
    const row = node('div', 'unavailable-row');
    row.append(node('p', null, 'O título de um jogo parece ser o nome do arquivo. Confira antes de salvar.'));
    const fix = node('button', 'button secondary small', 'Revisar título');
    fix.type = 'button';
    fix.onclick = () => showGame(game);
    row.append(fix);
    $('title-repairs').append(row);
  }
  for (const game of games) {
    if (existing.has(game.id)) {
      grid.append(existing.get(game.id));
      continue;
    }
    const card = node('article', 'game-card'),
      button = node('button', 'card-main');
    button.type = 'button';
    button.setAttribute('aria-label', `Ver ${displayTitle(game)}`);
    button.dataset.gameId = game.id;
    const cover = node('div', 'card-cover'),
      image = node('img');
    image.alt = '';
    image.loading = 'lazy';
    cover.append(icon('book'), image);
    const overlay = node('div', 'card-overlay'),
      overlayLabel = node('span', null, 'Ver jogo');
    overlayLabel.prepend(icon('book'));
    overlay.append(overlayLabel);
    cover.append(overlay);
    const expansions = expansionLabel(game);
    if (expansions) {
      cover.append(node('span', 'expansion-badge', expansions));
      button.setAttribute('aria-label', 'Ver ' + displayTitle(game) + ', ' + expansions);
    }
    const meta = node('div', 'card-meta');
    if (game.deleting) meta.append(node('span', null, 'Exclusão pendente'));
    if (game.minPlayers) {
      const players = node('span', null, `${game.minPlayers}${game.maxPlayers !== game.minPlayers ? `–${game.maxPlayers}` : ''}`);
      players.prepend(icon('users'));
      meta.append(players);
    }
    if (durationRange(game).minDurationMinutes) {
      const duration = node('span', null, durationLabel(game));
      duration.prepend(icon('clock'));
      meta.append(duration);
    }
    if (!meta.children.length) meta.append(node('span', null, `${game.manual?.pages || '—'} páginas`));
    button.append(cover, node('span', 'card-title', displayTitle(game)), meta);
    button.onclick = () => {
      void visitHeroFromLibrary(game, button);
    };
    const favorite = node('button', `card-favorite ${favorites.includes(game.id) ? 'is-favorite' : ''}`);
    favorite.type = 'button';
    favorite.append(icon('heart'));
    favorite.setAttribute('aria-label', `Favoritar ${displayTitle(game)}`);
    favorite.setAttribute('aria-pressed', String(favorites.includes(game.id)));
    favorite.onclick = () => toggleFavorite(game.id);
    card.append(button, favorite);
    $('games-grid').append(card);
    populateImage(image, game);
  }
  $('nav-favorites').classList.toggle('active', state.favoritesOnly);
  $('nav-library').classList.toggle('active', !state.favoritesOnly);
}
function renderUnavailable() {
  const missing = state.games.filter((game) => !readableGame(game));
  $('unavailable-games').hidden = !(state.session.canEdit || state.session.canDelete) || !missing.length;
  $('unavailable-list').replaceChildren();
  if ($('unavailable-games').hidden) return;
  for (const game of missing) {
    const row = node('div', 'unavailable-row'),
      text = node('div');
    text.append(node('strong', null, game.title), node('p', 'muted-text', unavailableReason(game)));
    const button = node('button', 'button secondary small', 'Gerenciar cadastro');
    button.type = 'button';
    button.onclick = () => showGame(game);
    row.append(text, button);
    $('unavailable-list').append(row);
  }
}
let heroSequence = 0;
let heroCoverKey = '';

let heroOpenSequence = 0;
let heroLidAnimation = null;

let heroDetailAnimation = null;
let heroDockGameId = null;
let heroClosing = false;
let heroJourney = null;
const lastViewedGames = new Map();
function rememberGame(game, { keepOpening = false } = {}) {
  if (!readableGame(game)) return;
  if (!keepOpening) cancelHeroOpening();
  lastViewedGames.set(storageKey('last-viewed'), game.id);
  writePreferences('last-viewed', { gameId: game.id });
  return renderHero();
}
async function scrollHeroJourney(top, journey) {
  const maximum = Math.max(0, document.documentElement.scrollHeight - innerHeight);
  const target = Math.max(0, Math.min(maximum, top));
  const start = scrollY;
  const distance = target - start;
  if (heroMotion.matches || Math.abs(distance) < 2) {
    scrollTo({ top: target, behavior: 'instant' });
    return true;
  }
  const duration = Math.min(650, 300 + Math.abs(distance) * 0.1);
  const began = performance.now();
  return new Promise((resolve) => {
    function frame(now) {
      if (heroJourney !== journey || !state.session.canRead) {
        resolve(false);
        return;
      }
      const progress = Math.min(1, (now - began) / duration);
      const eased = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
      scrollTo({ top: start + distance * eased, behavior: 'instant' });
      if (progress < 1) requestAnimationFrame(frame);
      else resolve(true);
    }
    requestAnimationFrame(frame);
  });
}
async function visitHeroFromLibrary(game, button) {
  if (heroJourney?.phase === 'returning' || heroJourney?.phase === 'featured') {
    heroJourney.button.removeAttribute('aria-busy');
    heroJourney = null;
  }
  if (heroJourney || heroClosing || $('detail-dialog').open || !state.session.canRead || !readableGame(game)) return;
  const journey = { gameId: game.id, button, top: button.getBoundingClientRect().top, scroll: scrollY, phase: 'outbound' };
  heroJourney = journey;
  button.setAttribute('aria-busy', 'true');
  let timer;
  try {
    const coverReady = (async () => {
      await rememberGame(game);
      const image = $('hero-cover-image');
      if (image.getAttribute('src')) {
        try {
          await image.decode();
        } catch {}
      }
    })();
    const hero = document.querySelector('.hero');
    const header = document.querySelector('body > header');
    const top = Math.max(0, hero.getBoundingClientRect().top + scrollY - (header?.offsetHeight || 0));
    const [scrolled] = await Promise.all([
      scrollHeroJourney(top, journey),
      Promise.race([
        coverReady,
        new Promise((resolve) => {
          timer = setTimeout(resolve, 1400);
        }),
      ]),
    ]);
    if (!scrolled || heroJourney !== journey || !state.session.canRead) return;
    const latest = heroGames().find((item) => item.id === game.id);
    if (!latest) {
      heroJourney = null;
      return;
    }
    journey.phase = 'featured';
    button.removeAttribute('aria-busy');
    $('hero-cover-button').focus({ preventScroll: true });
  } catch (error) {
    if (heroJourney === journey) heroJourney = null;
    showNotice(errorMessage(error));
  } finally {
    clearTimeout(timer);
    if (heroJourney !== journey) button.removeAttribute('aria-busy');
  }
}
async function restoreHeroJourney() {
  const journey = heroJourney;
  if (journey?.phase !== 'open') return;
  if (!state.session.canRead) {
    journey.button.removeAttribute('aria-busy');
    heroJourney = null;
    return;
  }
  journey.phase = 'returning';
  const button = [...$('games-grid').querySelectorAll('.card-main')].find((item) => item.dataset.gameId === journey.gameId);
  const top = button ? button.getBoundingClientRect().top + scrollY - journey.top : journey.scroll;
  const restored = await scrollHeroJourney(top, journey);
  if (heroJourney !== journey) return;
  journey.button.removeAttribute('aria-busy');
  heroJourney = null;
  if (restored) (button || $('search')).focus({ preventScroll: true });
}
function interruptHeroJourney() {
  if (!heroJourney || !['outbound', 'returning'].includes(heroJourney.phase)) return;
  heroJourney.button.removeAttribute('aria-busy');
  heroJourney = null;
  cancelHeroOpening();
}
window.addEventListener('wheel', interruptHeroJourney, { passive: true });
window.addEventListener('touchstart', interruptHeroJourney, { passive: true });
window.addEventListener('pointerdown', interruptHeroJourney, { passive: true });
function heroGames() {
  return state.session.canRead ? state.games.filter(readableGame) : [];
}
function moveHero(direction) {
  const games = heroGames();
  const lastId = lastViewedGames.get(storageKey('last-viewed')) || readPreferences('last-viewed').gameId;
  const index = games.findIndex((game) => game.id === lastId);
  if (games.length) rememberGame(games[(Math.max(0, index) + direction + games.length) % games.length]);
}
$('hero-prev').onclick = () => moveHero(-1);
$('hero-next').onclick = () => moveHero(1);
const heroMotion = matchMedia('(prefers-reduced-motion: reduce)');
const heroFinePointer = matchMedia('(hover: hover) and (pointer: fine)');
function cancelHeroOpening() {
  ++heroOpenSequence;
  heroLidAnimation?.cancel();
  heroLidAnimation = null;
  if (heroClosing) heroDetailAnimation?.cancel();
  heroClosing = false;
  heroDockGameId = null;

  $('hero-box').classList.remove('is-opening');
  $('hero-cover-button').removeAttribute('aria-busy');
  $('hero-details').removeAttribute('aria-busy');
  $('hero-panel-preview').classList.remove('panel-away');
  if (!$('detail-dialog').open) documentPanel?.close();
}
function heroDockTransform(dialog) {
  const origin = $('hero-panel-preview').getBoundingClientRect();
  const target = dialog.getBoundingClientRect();
  const x = origin.left + origin.width / 2 - target.left - target.width / 2;
  const y = origin.top + origin.height / 2 - target.top - target.height / 2;
  const scale = Math.min(0.45, Math.max(0.07, Math.min(origin.width / target.width, origin.height / target.height)));
  return `translate(${x}px, ${y}px) scale(${scale})`;
}
function renderHeroDock(game) {
  const slot = $('hero-panel-preview');
  slot.dataset.gameId = game.id;
  const panel = node('span', 'hero-dock-panel');
  const image = node('img');
  image.alt = '';
  const cover = $('hero-cover-image');
  if (cover.dataset.gameId === game.id && cover.src && !cover.hidden) image.src = cover.src;
  else image.hidden = true;
  const content = node('span', 'hero-dock-content');
  content.append(
    node('small', null, 'NA SUA BIBLIOTECA'),
    node('strong', null, displayTitle(game)),
    node('span', 'hero-dock-description', displayDescription(game)),
    node('span', 'hero-dock-meta', [playersLabel(game), durationLabel(game)].filter(Boolean).join(' · ')),
  );
  const actions = node('span', 'hero-dock-actions');
  actions.append(node('span', null, 'Ler manual'), node('span', null, 'Consultar regras'));
  content.append(actions);
  panel.append(image, content);
  slot.replaceChildren(panel);
}
async function closeHeroGame() {
  if (heroClosing) return;
  const dialog = $('detail-dialog');
  if (!dialog.open) return;
  if (heroMotion.matches || !state.session.canRead || !heroDockGameId || state.selected?.id !== heroDockGameId) {
    dialog.close();
    return;
  }
  heroClosing = true;
  const generation = ++heroOpenSequence;
  const current = getComputedStyle(dialog).transform;
  heroDetailAnimation?.cancel();
  dialog.classList.remove('hero-sheet-reveal');
  dialog.classList.add('hero-sheet-return');
  const dock = heroDockTransform(dialog);
  heroDetailAnimation = dialog.animate([{ transform: current === 'none' ? 'translate(0,0) scale(1)' : current }, { transform: dock }], { duration: 620, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
  heroDetailAnimation.id = 'hero-sheet-return';
  try {
    await heroDetailAnimation.finished;
  } catch {
    return;
  }
  if (generation !== heroOpenSequence) return;
  $('hero-panel-preview').classList.remove('panel-away');
  dialog.close();
  dialog.classList.remove('hero-sheet-return');
  const lid = heroLidAnimation;
  if (lid) {
    lid.reverse();
    try {
      await lid.finished;
    } catch {
      return;
    }
  }
  if (generation === heroOpenSequence) {
    cancelHeroOpening();
    await restoreHeroJourney();
  }
}
async function openHeroGame(game) {
  if (heroLidAnimation || !state.session.canRead) return;
  const box = $('hero-box');
  if (heroMotion.matches || box.hidden) {
    showGame(game);
    return;
  }
  const generation = ++heroOpenSequence;
  const bounds = box.getBoundingClientRect();
  const lid = $('hero-box-lid');
  const front = getComputedStyle(lid).transform;
  const depth = new DOMMatrixReadOnly(front).m43;
  // A tampa precisa soltar toda a aba antes de girar ou deslizar sobre a base.
  const rim = depth * 2 * 0.78;
  const clearance = rim + box.offsetWidth * 0.5 + box.offsetHeight * 0.05 + 12;
  const room = Math.max(0, innerWidth - bounds.right - 18);
  const orientation = new DOMMatrixReadOnly(getComputedStyle(box).transform);
  const projectedShift = Math.min(bounds.width * 0.65, room + bounds.width * 0.2);
  const straightOut = (-orientation.m31 * clearance) / Math.max(0.4, orientation.m11);
  const sideways = straightOut + projectedShift / Math.max(0.4, orientation.m11);
  const lift = Math.min(34, bounds.height * 0.1);
  const turn = innerWidth <= 600 ? 108 : room > bounds.width * 1.2 ? 70 : 90;
  box.classList.add('is-opening');
  $('hero-cover-button').setAttribute('aria-busy', 'true');
  $('hero-details').setAttribute('aria-busy', 'true');
  heroLidAnimation = lid.animate(
    [
      { transform: front, easing: 'ease-in-out' },
      { transform: `translate3d(${straightOut}px, 0, ${depth + clearance}px)`, offset: 0.42, easing: 'cubic-bezier(.25,.1,.3,1)' },
      { transform: `translate3d(${sideways}px, ${lift}px, ${depth + clearance}px) rotateX(-5deg) rotateY(${turn}deg)` },
    ],
    { duration: 900, easing: 'linear', fill: 'forwards' },
  );
  try {
    await heroLidAnimation.finished;
  } catch {
    return;
  }
  if (generation !== heroOpenSequence) return;
  const origin = $('hero-panel-preview').getBoundingClientRect();
  const latest = heroGames().find((item) => item.id === game.id);
  if (!latest) {
    cancelHeroOpening();
    return;
  }
  // O mesmo diálogo participa de todo o percurso: não há troca de cópias ou planos 3D que se cruzam.
  await showGame(latest, { fromHero: true });
  const dialog = $('detail-dialog');
  if (!dialog.open) {
    cancelHeroOpening();
    return;
  }
  $('hero-cover-button').removeAttribute('aria-busy');
  $('hero-details').removeAttribute('aria-busy');
  dialog.classList.add('hero-sheet-reveal');
  heroDockGameId = latest.id;
  const dock = heroDockTransform(dialog);
  $('hero-panel-preview').classList.add('panel-away');
  heroDetailAnimation?.cancel();
  heroDetailAnimation = dialog.animate([{ transform: dock }, { transform: 'translate(0,0) scale(1)' }], { duration: 780, easing: 'cubic-bezier(.2,.75,.2,1)' });
  heroDetailAnimation.id = 'hero-sheet-flight';
  void heroDetailAnimation.finished.then(
    () => dialog.classList.remove('hero-sheet-reveal'),
    () => dialog.classList.remove('hero-sheet-reveal'),
  );
}
$('detail-dialog').addEventListener('close', () => {
  if (!$('detail-dialog').open) {
    clearTimeout(manualTimer);
    reader?.cancelPreparation();
    editionRequest?.abort();
    detailPicker?.reset();
  }
  heroDetailAnimation?.cancel();
  $('detail-dialog').classList.remove('hero-sheet-reveal');
  if (!heroClosing) {
    cancelHeroOpening();
    void restoreHeroJourney();
  }
});
document.addEventListener('keydown', (event) => {
  if (['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) interruptHeroJourney();
  if (event.key === 'Escape' && !$('detail-dialog').open) {
    if (heroJourney?.phase === 'open') {
      cancelHeroOpening();
      void restoreHeroJourney();
    } else {
      interruptHeroJourney();
      cancelHeroOpening();
    }
  }
});
function resetHeroBox() {
  $('hero-box').style.removeProperty('--box-x');
  $('hero-box').style.removeProperty('--box-y');
}
function colorHeroBox(image) {
  // Somente cores médias das bordas: não repetimos figuras ou letras nas laterais.
  const box = $('hero-box');
  for (const edge of ['top', 'middle', 'bottom', 'lid']) box.style.removeProperty(`--box-${edge}`);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, 24, 24);
    function average(x, y, width, height) {
      const pixels = context.getImageData(x, y, width, height).data;
      const sums = [0, 0, 0];
      for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c++) sums[c] += pixels[i + c];
      const rgb = sums.map((sum) => sum / (pixels.length / 4));
      const gray = rgb.reduce((a, b) => a + b) / 3;
      return `rgb(${rgb.map((value) => Math.round((value * 0.65 + gray * 0.35) * 0.62)).join(' ')})`;
    }
    box.style.setProperty('--box-top', average(21, 0, 3, 8));
    box.style.setProperty('--box-middle', average(21, 8, 3, 8));
    box.style.setProperty('--box-bottom', average(21, 16, 3, 8));
    box.style.setProperty('--box-lid', average(0, 0, 24, 2));
  } catch {
    // Capas sem permissão de leitura de pixels mantêm as laterais neutras.
  }
}
$('hero-cover-button').addEventListener('pointermove', (event) => {
  if (heroLidAnimation || heroMotion.matches || !heroFinePointer.matches || event.pointerType !== 'mouse') return;
  const bounds = event.currentTarget.getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
  const y = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height));
  $('hero-box').style.setProperty('--box-y', `${-24 + (x - 0.5) * 18}deg`);
  $('hero-box').style.setProperty('--box-x', `${5 - (y - 0.5) * 12}deg`);
});
$('hero-cover-button').addEventListener('pointerleave', resetHeroBox);
$('hero-cover-button').addEventListener('pointercancel', resetHeroBox);
heroMotion.addEventListener('change', () => {
  resetHeroBox();
  cancelHeroOpening();
  heroDetailAnimation?.cancel();
});
document.querySelector('.hero').addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  moveHero(event.key === 'ArrowRight' ? 1 : -1);
});
async function renderHero(forceCover = false) {
  const games = heroGames();
  const lastId = lastViewedGames.get(storageKey('last-viewed')) || readPreferences('last-viewed').gameId;
  const game = games.find((game) => game.id === lastId);
  const hero = document.querySelector('.hero');
  const image = $('hero-cover-image');
  hero.hidden = !game;
  hero.classList.toggle('has-game', !!game);
  $('hero-meta').replaceChildren();
  $('hero-source').replaceChildren();
  if (!game) {
    if (!state.session.canRead) {
      heroJourney?.button.removeAttribute('aria-busy');
      heroJourney = null;
    }
    cancelHeroOpening();
    ++heroSequence;

    heroCoverKey = '';
    $('hero-title').textContent = '';
    $('hero-panel-preview').replaceChildren();
    $('hero-description').textContent = '';
    $('hero-genre').textContent = '';
    $('hero-announcement').textContent = '';
    $('hero-backdrop').style.backgroundImage = '';
    image.onload = image.onerror = null;
    image.removeAttribute('src');
    image.hidden = true;
    $('hero-box').hidden = true;
    resetHeroBox();
    for (const id of ['hero-main', 'hero-lesson', 'hero-details', 'hero-cover-button']) $(id).onclick = null;
    return;
  }
  const genre = [...new Set([game.gameType, ...(game.tags || [])].filter(Boolean).map(vocabularyTerm))].slice(0, 3).join(' · ');
  $('hero-genre').textContent = genre;
  $('hero-genre').hidden = !genre;
  const changed = $('hero-title').textContent !== displayTitle(game);
  $('hero-title').textContent = displayTitle(game);
  renderHeroDock(game);
  $('hero-description').textContent = displayDescription(game);
  $('hero-description').hidden = !displayDescription(game);
  const wikiDescription = displayDescription(game) && (game.sources?.catalog?.matches || []).find((match) => match.source === 'wikipedia' && match.licenseUrl);
  if (wikiDescription) {
    const source = node('a', null, 'Wikipédia · autores');
    source.href = wikiDescription.url;
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
    const license = node('a', null, 'CC BY-SA 4.0');
    license.href = wikiDescription.licenseUrl;
    license.target = '_blank';
    license.rel = 'noopener noreferrer';
    $('hero-source').append(source, document.createTextNode(' · '), license);
  }
  if (game.minPlayers) {
    const span = node('span', null, playersLabel(game));
    span.prepend(icon('users'));
    $('hero-meta').append(span);
  }
  if (durationRange(game).minDurationMinutes) {
    const span = node('span', null, durationLabel(game));
    span.prepend(icon('clock'));
    $('hero-meta').append(span);
  }
  $('hero-main').onclick = () => openFromHighlight(game, 'read-manual');
  $('hero-lesson').onclick = () => openFromHighlight(game, 'how-play');
  $('hero-details').onclick = $('hero-cover-button').onclick = () => {
    if (heroJourney?.phase === 'featured') {
      if (heroJourney.gameId === game.id) heroJourney.phase = 'open';
      else heroJourney = null;
    }
    void openHeroGame(game);
  };
  $('hero-cover-button').setAttribute('aria-label', `Ver detalhes de ${displayTitle(game)}`);
  const index = games.indexOf(game);
  $('hero-counter').textContent = `${String(index + 1).padStart(2, '0')} / ${String(games.length).padStart(2, '0')}`;
  $('hero-prev').disabled = $('hero-next').disabled = games.length < 2;
  if (changed) {
    $('hero-announcement').textContent = `${index + 1} de ${games.length}: ${displayTitle(game)}`;
    $('hero-stage').classList.remove('entering');
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      void $('hero-stage').offsetWidth;
      $('hero-stage').classList.add('entering');
    }
  }
  const key = JSON.stringify([storageKey('last-viewed'), game.id, game.cover?.driveFileId || game.cover?.url || game.cover?.sha256 || game.updatedAt, game.cover?.sha256]);
  if (key === heroCoverKey && !forceCover) return;
  heroCoverKey = key;
  const token = ++heroSequence;
  image.onload = image.onerror = null;
  image.hidden = true;
  image.dataset.gameId = game.id;
  $('hero-box').hidden = true;
  resetHeroBox();
  image.removeAttribute('src');
  $('hero-backdrop').style.backgroundImage = '';
  $('hero-cover-placeholder').textContent = 'Carregando capa…';
  $('hero-cover-placeholder').hidden = false;
  try {
    const url = await repository.getCoverURL(game);
    if (token !== heroSequence || !state.session.canRead) return;
    if (!url) {
      $('hero-cover-placeholder').textContent = 'Capa indisponível';
      return;
    }
    image.onload = () => {
      if (token !== heroSequence || !state.session.canRead) return;
      image.hidden = false;
      const dockImage = $('hero-panel-preview').querySelector('img');
      if (dockImage && $('hero-panel-preview').dataset.gameId === game.id) {
        dockImage.src = url;
        dockImage.hidden = false;
      }
      $('hero-box').style.setProperty('--cover-ratio', String(image.naturalWidth / image.naturalHeight));
      colorHeroBox(image);
      $('hero-box').hidden = false;
      $('hero-cover-placeholder').hidden = true;
      $('hero-backdrop').style.backgroundImage = `url(${JSON.stringify(url)})`;
    };
    image.onerror = () => {
      if (token === heroSequence) $('hero-cover-placeholder').textContent = 'Capa indisponível';
    };
    image.src = url;
  } catch (error) {
    if (token === heroSequence && state.session.canRead) {
      $('hero-cover-placeholder').textContent = 'Capa indisponível';
      $('cover-warning').hidden = centralDriveFailure(error);
      $('cover-warning').title = fileErrorMessage(error);
    }
  }
}
function renderRecent() {
  if (!repository) return;
  const reading = readPreferences('reading');
  const dismissed = readPreferences('reading-dismissed');
  const games = state.games.filter(readableGame).flatMap(game => gameDocuments(game).map(doc => {
    const key = doc.id === 'main' ? game.id : game.id + ':' + doc.id;
    return {game, doc, key, progress: reading[key]};
  })).filter(item => item.progress && !dismissed[item.key])
    .sort((a,b) => b.progress.lastRead - a.progress.lastRead).slice(0, 6);
  $('recent-section').hidden = !games.length;
  $('recent-row').replaceChildren();
  for (const {game, doc, key, progress} of games) {
    const entry = node('div', 'recent-entry'),
      card = node('button', 'recent-card'),
      image = node('img');
    image.alt = '';
    const info = node('div');
    info.append(node('strong', null, doc.id === 'main' ? displayTitle(game) : documentName(doc)), node('span', null, `Página ${progress.page} de ${progress.total}`));
    const bar = node('progress');
    bar.max = progress.total;
    bar.value = progress.page;
    bar.setAttribute('aria-label', `Leitura de ${game.title}`);
    info.append(bar);
    card.append(image, info);
    card.onclick = () => {
      return openFromHighlight(game, 'read-manual', doc);
    };
    const remove = node('button', 'recent-remove', '×');
    remove.type = 'button';
    remove.title = 'Remover de Continue de onde parou';
    remove.setAttribute('aria-label', `Remover ${displayTitle(game)} de Continue de onde parou`);
    remove.onclick = () => {
      writePreferences('reading-dismissed', { ...readPreferences('reading-dismissed'), [key]: true });
      entry.remove();
      $('recent-section').hidden = !$('recent-row').children.length;
    };
    entry.append(card, remove);
    $('recent-row').append(entry);
    populateImage(image, game);
  }
}
$('nav-favorites').onclick = () => {
  libraryFilters.favorites(true);
  $('biblioteca').scrollIntoView({ behavior: 'smooth' });
};
$('nav-library').onclick = () => libraryFilters.favorites(false);
document.addEventListener('keydown', (event) => {
  if (event.key === '/' && !document.querySelector('dialog[open]') && $('reader').hidden && !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) {
    event.preventDefault();
    $('search').focus();
  }
});
function renderFavorite() {
  const favorite = readPreferences('favorites').includes(state.selected?.id);
  $('detail-favorite').classList.toggle('is-favorite', favorite);
  $('detail-favorite').setAttribute('aria-pressed', String(favorite));
  $('detail-favorite').setAttribute('aria-label', favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos');
}
async function openFromHighlight(game, action, document) {
  if (!state.session.canRead || heroClosing || $('detail-dialog').open) return;
  if (!(await showGame(game)) || !$('detail-dialog').open || state.selected?.id !== game.id) return;
  if (document?.documentType === 'expansao') {
    $('detail-document').value = document.id;
    renderEdition(state.selected);
  }
  const control = $(action);
  control.focus({ preventScroll: true });
  if (document) return reader.open(state.selected, { documentId: document.id });
  control.click();
}
async function showGame(game, { fromHero = false } = {}) {
  if (knowledgePanel?.isBusy()) {
    const session = state.session;
    const accepted = await confirmAction({ title: 'Descartar alterações?', message: 'As correções que você ainda não salvou no guia de regras serão perdidas ao abrir o jogo.', accept: 'Descartar e abrir' });
    if (!accepted || state.session !== session || !session.canRead) return;
    game = state.games.find((item) => item.id === game.id);
    if (!game) return;
  }
  knowledgePanel?.close();
  rememberGame(game, { keepOpening: fromHero });
  state.selected = game;
  if ($('game-management-dialog').open) $('game-management-dialog').close();
  documentPanel?.open(game);
  $('detail-title-warning').hidden = !isTechnicalTitle(game.title);
  $('detail-title-warning').textContent = state.session.canEdit
    ? 'Confira o título em Gerenciar jogo → Informações. Ele parece ter vindo do nome do arquivo.'
    : 'O nome deste jogo está em revisão. O manual continua disponível.';
  renderEdition(game);
  $('detail-tags').replaceChildren(...[...new Set([...(game.tags || []), ...(game.mechanics || []), game.gameType].filter(Boolean).map(vocabularyTerm))].map((tag) => node('span', null, tag)));
  $('detail-stats').replaceChildren();
  for (const [symbol, label, value] of [
    ['users', 'JOGADORES', playersLabel(game)],
    ['clock', 'DURAÇÃO', durationLabel(game)],
    ['users', 'IDADE', game.recommendedAge ? `${game.recommendedAge}+ anos` : 'Não informada'],
    ['book', 'IDIOMA', manualLanguage(findDocument(game, $('detail-document').value || undefined)?.language || game.language)],
  ]) {
    const stat = node('div'),
      content = node('div');
    content.append(node('small', null, label), node('strong', null, value));
    stat.append(icon(symbol), content);
    $('detail-stats').append(stat);
  }
  updateManualStatus(game);
  $('detail-admin').hidden = !state.session.canEdit && !state.session.canDelete;
  $('edit-game').hidden = !state.session.canEdit;
  $('delete-game').hidden = !state.session.canDelete;
  $('delete-game').parentElement.hidden = !state.session.canDelete;
  $('edit-game').disabled = game.deleting === true;
  $('read-manual').disabled = !readableGame(game);
  $('delete-game').textContent = game.deleting ? 'Concluir exclusão pendente' : 'Excluir jogo';
  const catalogLinks = $('detail-catalog-sources');
  catalogLinks.replaceChildren();
  const attributions = new Map();
  for (const item of Object.values(game.sources || {})) if (item?.url && /^https:\/\//.test(item.url)) attributions.set(item.url, item.source);
  for (const match of game.sources?.catalog?.matches || [])
    attributions.set(match.url, match.source === 'ludopedia' ? 'Ludopedia' : match.source === 'bgg' ? 'Powered by BoardGameGeek' : match.source === 'wikipedia' ? 'Autores da Wikipédia' : 'Wikidata');
  for (const [url, label] of attributions) {
    const a = node('a', 'text-button', label + ' ↗');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    catalogLinks.append(a);
  }
  for (const match of game.sources?.catalog?.matches || [])
    if (match.licenseUrl) {
      const a = node('a', 'text-button', match.license + ' · trecho/ajustes sob a mesma licença');
      a.href = match.licenseUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      catalogLinks.append(a);
      if (match.authorsUrl) {
        const authors = node('a', 'text-button', 'Autores e histórico ↗');
        authors.href = match.authorsUrl;
        authors.target = '_blank';
        authors.rel = 'noopener noreferrer';
        catalogLinks.append(authors);
      }
    }
  $('detail-source').hidden = !game.bgg?.id;
  if (game.bgg?.id) $('detail-source').href = `https://boardgamegeek.com/boardgame/${Number(game.bgg.id)}`;
  renderFavorite();
  showDialog('detail-dialog');
  scheduleManual();
  requestAnimationFrame(updateDescriptionToggle);
  return true;
}
let detailPicker, editionRequest;
const manualLanguage = code => ({ 'pt-BR': 'Português', pt: 'Português', en: 'Inglês', fr: 'Francês', es: 'Espanhol' }[code] || 'Não informado');
function renderEdition(game) {
  editionRequest?.abort();
  const id = $('detail-document').value;
  const doc = id && findDocument(game, id);
  detailPicker.update(game);
  $('detail-cover').alt = 'Capa de ' + (doc ? documentName(doc) : displayTitle(game));
  $('detail-title').textContent = doc ? documentName(doc) : displayTitle(game);
  $('detail-edition').textContent = doc ? 'Expansão de ' + displayTitle(game) : game.edition ? 'Edição · ' + game.edition : '';
  $('detail-edition').hidden = !doc && !game.edition;
  const language = $('detail-stats').querySelector(':scope > div:last-child strong');
  if (language) language.textContent = manualLanguage(doc ? doc.language : game.language);
  const description = $('detail-description');
  description.classList.remove('expanded');
  $('detail-description-toggle').setAttribute('aria-expanded', 'false');
  $('detail-description-toggle').textContent = 'Ver mais';
  description.textContent = doc ? 'Manual da expansão · ' + doc.manual.pages + ' páginas' : displayDescription(game);
  description.hidden = !description.textContent;
  requestAnimationFrame(updateDescriptionToggle);
  if (!doc || !repository.getKnowledge) return;
  editionRequest = new AbortController();
  const { signal } = editionRequest;
  repository.getKnowledge(game, { signal }).then(record => {
    if (signal.aborted || !state.session.canRead) return;
    const knowledge = usableKnowledge(record?.knowledge, game);
    const sections = knowledge?.sections.filter(section => {
      const source = knowledge.sources.find(item => item.id === section.sourceId);
      return source?.pages && (section.documentId || source.documentId) === id;
    }) || [];
    const overview = sections.find(section => section.topic === 'visao-geral');
    const topics = [...new Set(sections.map(section => section.title).filter(Boolean))].slice(0, 4);
    if (overview) description.textContent = overview.text;
    else if (topics.length) description.textContent = topics.join(' · ');
    updateDescriptionToggle();
  }).catch(() => {});
}
let manualTimer;
function scheduleManual() {
  clearTimeout(manualTimer);
  reader.cancelPreparation();
  manualTimer = setTimeout(() => {
    if ($('detail-dialog').open && !$('read-manual').disabled && !document.querySelector('dialog[open]:not(#detail-dialog)')) {
      reader.prepare(state.selected, $('detail-document').value || undefined);
    }
  }, 500);
}
$('detail-document').onchange = () => {
  renderEdition(state.selected);
  scheduleManual();
};

function updateDescriptionToggle() {
  const description = $('detail-description');
  $('detail-description-toggle').hidden = description.hidden || description.scrollHeight <= parseFloat(getComputedStyle(description).lineHeight) * 4 + 2;
}
new ResizeObserver(updateDescriptionToggle).observe($('detail-description'));
$('detail-description-toggle').onclick = () => {
  const expanded = $('detail-description').classList.toggle('expanded');
  $('detail-description-toggle').setAttribute('aria-expanded', String(expanded));
  $('detail-description-toggle').textContent = expanded ? 'Ver menos' : 'Ver mais';
};
function updateManualStatus(game) {
  $('detail-manual').textContent = readableGame(game) ? '' : unavailableReason(game);
  $('detail-manual').hidden = readableGame(game);
}
$('detail-favorite').onclick = () => toggleFavorite(state.selected.id);
$('read-manual').onclick = () => reader.open(state.selected, { documentId: $('detail-document').value || undefined });
$('quick-rules').onclick = () => guidePanel.open(state.selected, $('detail-document').value);
$('how-play').onclick = () => {
  clearTimeout(manualTimer);
  reader.cancelPreparation();
  lesson.open(state.selected, $('detail-document').value);
};
function formatBytes(size = 0) {
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(size / 1024)} KB`;
}
function resetDraft() {
  savedRegistration = null;
  informationFlow?.stop();
  researchPanel.reset();
  metadataForm?.reset();
  $('research-applied').hidden = true;
  gameSteps.reset();
  $('bgg-search').removeAttribute('aria-busy');
  importAbort?.abort();
  ++importSequence;
  if (draftCoverURL.startsWith('blob:')) URL.revokeObjectURL(draftCoverURL);
  draft = manualBlob = draftCoverBlob = originalPdfCover = null;
  registrationOcr = null;
  additionalFiles = [];
  $('registration-pdfs').hidden = true;
  $('registration-pdfs').disabled = false;
  $('additional-pdf-file').value = '';
  $('additional-pdfs')?.replaceChildren();
  draftCoverURL = '';
  state.importing = false;
  $('game-form').reset();
  $('game-form').hidden = true;
  $('upload-picker').hidden = false;
  $('pdf-file').value = '';
  $('cover-file').value = '';
  $('upload-status').textContent = '';
  $('upload-progress').hidden = true;
  $('save-error').hidden = true;
  $('title-suggestions').replaceChildren();
  $('bgg-results').replaceChildren();
  $('bgg-status').textContent = '';
  $('save-game').disabled = false;
}
function addGame() {
  if (!repository) {
    showNotice('A conexão ainda não ficou pronta. Abra “Sobre o acervo” para usar a biblioteca deste dispositivo.');
    return;
  }
  if (!state.session.canAdd) {
    showLogin();
    return;
  }
  resetDraft();
  $('upload-title').textContent = 'Um novo jogo na estante.';
  $('save-game').querySelector('span').textContent = 'Adicionar à biblioteca';
  showDialog('upload-dialog');
}
document.querySelectorAll('[data-add]').forEach((button) => (button.onclick = addGame));
$('empty-action').onclick = addGame;
$('hero-main').onclick = addGame;
function previewCover() {
  if (draftCoverURL.startsWith('blob:')) URL.revokeObjectURL(draftCoverURL);
  draftCoverURL = draftCoverBlob ? URL.createObjectURL(draftCoverBlob) : safeImageUrl(draft.cover?.url);
  $('draft-cover').src = draftCoverURL || 'assets/icon.svg';
}
function fillForm() {
  const form = $('game-form');
  const data = { ...draft, ...durationRange(draft) };
  for (const field of ['title', 'description', 'minPlayers', 'maxPlayers', 'minDurationMinutes', 'maxDurationMinutes', 'language', 'recommendedAge', 'gameType', 'edition'])
    form.elements.namedItem(field).value = data[field] ?? (field === 'language' ? 'other' : '');
  form.elements.namedItem('mechanics').value = (draft.mechanics || []).join(', ');
  form.elements.namedItem('tags').value = (draft.tags || []).join(', ');
  form.elements.namedItem('isPublic').checked = !draft.id || draft.isPublic === true;
  form.elements.namedItem('confirmed').checked = false;
  $('file-info').textContent = `${draft.manual.name} · ${formatBytes(draft.manual.size)} · ${draft.manual.pages} páginas`;
  $('upload-picker').hidden = true;
  form.hidden = false;
  gameSteps.show();
  $('title-warning').hidden = !isTechnicalTitle(draft.title);
  $('title-warning').textContent = 'Escolha uma sugestão ou digite o nome do jogo. O título só muda quando você salvar.';
  previewCover();
  renderEvidence();
  $('use-pdf-cover').hidden = !originalPdfCover;
  $('replace-pdf-label').hidden = !draft.id || !state.session.canEdit;
  renderRegistrationPdfs();
  metadataForm?.refresh();
  $('bgg-search').disabled = true;
  $('bgg-search').hidden = true;
  $('bgg-web-search').hidden = !$('bgg-search').disabled;
  $('bgg-web-search').href = bggWebsiteSearch($('game-title').value);
  $('bgg-search').title = $('bgg-search').disabled ? 'A consulta ao BoardGameGeek ainda não está ativa neste acervo.' : 'Buscar informações complementares no BoardGameGeek';
  $('bgg-status').textContent = 'Consulta manual em outra aba. A pesquisa automática usa as fontes disponíveis acima.';
}
function renderEvidence() {
  $('source-evidence').replaceChildren();
  const labels = { title: 'Nome', players: 'Jogadores', duration: 'Duração', description: 'Descrição', cover: 'Capa', recommendedAge: 'Idade', gameType: 'Tipo', edition: 'Edição', mechanics: 'Mecânicas', tags: 'Categorias', language: 'Idioma' };
  for (const [key, value] of Object.entries(draft.sources || {})) {
    if (!value || typeof value !== 'object') continue;
    const paragraph = node('p');
    paragraph.append(node('strong', null, `${labels[key] || key}: ${value.source}${value.page ? ' · p. ' + value.page : ''}`), document.createElement('br'), document.createTextNode(value.excerpt || 'Sem trecho disponível.'));
    if (value.url && /^https:\/\//.test(value.url)) {
      const a = node('a', null, 'Consultar a origem ↗');
      a.href = value.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      paragraph.append(document.createElement('br'), a);
    }
    $('source-evidence').append(paragraph);
  }
  if (!$('source-evidence').children.length) $('source-evidence').append(node('p', null, 'Não foi possível extrair informações. Preencha apenas os dados que você conhece.'));
}
async function importFile(file) {
  informationFlow?.stop();
  draftProfile?.cancel();
  let needsOcr = false;
  if (!file || state.busy || state.importing) return;
  if (!state.session.canAdd) {
    showLogin();
    return;
  }
  const token = ++importSequence;
  importAbort?.abort();
  importAbort = new AbortController();
  state.importing = true;
  $('pdf-file').disabled = true;
  $('save-error').hidden = true;
  $('upload-status').textContent = 'Lendo seu manual…';
  try {
    const inspected = await inspectPdf(file, {
      maxBytes: APP_CONFIG.maxPdfBytes,
      signal: importAbort.signal,
      onProgress: (message) => {
        if (token === importSequence) $('upload-status').textContent = message;
      },
    });
    if (token !== importSequence || !$('upload-dialog').open) return;
    const duplicate = state.games.find((game) => game.manual?.sha256 === inspected.manual.sha256);
    if (duplicate) throw new Error(`Este manual já está na biblioteca como “${duplicate.title}”. Edite o jogo existente para alterar suas informações.`);
    const { coverBlob, candidates, textFound, ...record } = inspected;
    needsOcr = !textFound;
    draft = { ...record };
    const localized = portugueseCandidate({ fields: record, language: record.language, descriptionLanguage: record.language });
    const originalFields = Object.fromEntries(
      ['title', 'edition', 'description', 'minPlayers', 'maxPlayers', 'minDurationMinutes', 'maxDurationMinutes', 'recommendedAge', 'tags', 'mechanics', 'gameType']
        .filter((key) => record[key] != null && record[key] !== '' && (!Array.isArray(record[key]) || record[key].length))
        .map((key) => [key, record[key]]),
    );
    for (const pending of localized.pendingTranslations) {
      originalFields[pending.key] = pending.value;
      draft[pending.key] = Array.isArray(pending.value) ? [] : '';
    }
    for (const field of ['tags', 'mechanics', 'gameType']) if (localized.fields[field]) draft[field] = localized.fields[field];
    if (Object.keys(originalFields).length) draft.sources.pdfOriginalMetadata = { manualHash: record.manual.sha256, language: record.language, fields: originalFields };
    manualBlob = file;
    draftCoverBlob = originalPdfCover = coverBlob;
    $('upload-status').textContent = '';
    $('review-notice-text').textContent = textFound
      ? 'Informações extraídas do manual. Confira o título, a capa e os dados antes de salvar.'
      : 'O PDF parece escaneado ou contém pouco texto. Usamos a primeira página como capa; preencha as informações conhecidas.';
    fillForm();
    for (const candidate of candidates) {
      const button = node('button', null, candidate.text);
      button.type = 'button';
      button.title = candidate.source;
      button.onclick = () => {
        $('game-title').value = candidate.text;
        draft.sources.title = { source: candidate.source, excerpt: candidate.text };
        draft.title = candidate.text;
        $('title-warning').hidden = true;
        renderEvidence();
        researchPanel.invalidate();
      };
      $('title-suggestions').append(button);
    }
    $('game-title').focus();
  } catch (error) {
    if (error.name !== 'AbortError' && token === importSequence) $('upload-status').textContent = errorMessage(error);
  } finally {
    if (token === importSequence) {
      state.importing = false;
      $('registration-pdfs').disabled = false;
    }
    $('pdf-file').disabled = false;
    $('pdf-file').value = '';
  }
  return { needsOcr };
}
function renderRegistrationPdfs() {
  $('registration-pdfs').hidden = !draft;
  $('registration-pdfs').disabled = state.busy || state.importing;
  if (!draft) return;
  const count = gameDocuments(draft).length + additionalFiles.length;
  $('registration-pdfs').querySelector('legend').textContent = `${count} ${count === 1 ? 'PDF neste jogo' : 'PDFs neste jogo'}`;
  $('registration-main-pdf').textContent = `${draft.manual.name} · Manual principal`;
  $('additional-pdf-file').disabled = !state.session.canEdit;
  $('registration-pdf-permission').hidden = state.session.canEdit;
  const list = $('additional-pdfs');
  list.replaceChildren();
  if (additionalFiles.length) list.append(node('small', 'document-type-help', 'Mantenha guias e traduções como complemento. Escolha Expansão apenas para regras de uma expansão.'));
  for (const item of additionalFiles) {
    const row = node('div', 'registration-pdf-row');
    row.dataset.registrationDocument = item.id;
    row.append(node('small', null, `${item.file.name} · ${formatBytes(item.file.size)}${item.manual ? ` · ${item.manual.pages} ${item.manual.pages === 1 ? 'página' : 'páginas'}` : ' · Não preparado'}`));
    const label = node('label', null, 'Nome do documento'),
      name = node('input');
    name.type = 'text';
    name.value = item.name;
    name.maxLength = 160;
    name.setAttribute('aria-label', `Nome de ${item.file.name}`);
    name.oninput = () => {
      item.name = name.value;
    };
    label.append(name);
    row.append(label);
    const fields = node('div', 'form-row');
    for (const [key, title, options] of [
      ['documentType', 'Tipo', Object.entries(DOCUMENT_TYPES).filter(([value]) => value !== 'principal')],
      [
        'language',
        'Idioma',
        [
          ['pt-BR', 'Português'],
          ['en', 'Inglês'],
          ['fr', 'Francês'],
          ['other', 'Outro / não identificado'],
        ],
      ],
    ]) {
      const label = node('label', null, title),
        select = node('select');
      select.setAttribute('aria-label', `${title} de ${item.file.name}`);
      for (const [value, text] of options) {
        const option = node('option', null, text);
        option.value = value;
        select.append(option);
      }
      select.value = item[key] === 'pt' ? 'pt-BR' : item[key];
      select.onchange = () => {
        item[key] = select.value;
      };
      label.append(select);
      fields.append(label);
    }
    const remove = node('button', 'text-button', 'Retirar');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Retirar ${item.file.name}`);
    remove.onclick = () => {
      if (state.busy || state.importing) return;
      additionalFiles = additionalFiles.filter((entry) => entry !== item);
      informationFlow.stop();
      researchPanel.invalidate();
      renderRegistrationPdfs();
    };
    fields.append(remove);
    row.append(fields);
    if (item.error) row.append(node('p', 'inline-error', item.error));
    list.append(row);
  }
}
async function appendRegistrationPdfs(files) {
  if (!draft || state.busy || state.importing || !state.session.canEdit) return;
  const selected = [...files];
  if (!selected.length) return;
  const count = gameDocuments(draft).length + additionalFiles.length;
  if (count + selected.length > 12) {
    $('save-error').textContent = 'Use até 12 PDFs por jogo. Nenhum arquivo desta seleção foi acrescentado.';
    $('save-error').hidden = false;
    return;
  }
  const token = importSequence,
    currentHash = draft.manual.sha256,
    errors = [];
  state.importing = true;
  $('registration-pdfs').disabled = true;
  $('save-game').disabled = true;
  $('save-error').hidden = true;
  try {
    for (const file of selected) {
      try {
        $('upload-status').textContent = `Conferindo ${file.name}…`;
        const info = await inspectPdf(file, { maxBytes: APP_CONFIG.maxPdfBytes, signal: importAbort?.signal });
        if (token !== importSequence || draft?.manual.sha256 !== currentHash || !$('upload-dialog').open) return;
        if ([...gameDocuments(draft), ...additionalFiles].some((item) => item.manual?.sha256 === info.manual.sha256)) throw Object.assign(new Error('Este PDF já está na lista deste jogo.'), { code: 'registration/duplicate' });
        informationFlow.stop();
        additionalFiles.push({ id: crypto.randomUUID(), file, name: file.name.replace(/\.pdf$/i, '').slice(0, 160), documentType: 'complemento', language: info.language || 'other', edition: info.edition || '', manual: info.manual });
      } catch (error) {
        if (token !== importSequence || error.name === 'AbortError') return;
        if (error.code !== 'registration/duplicate')
          additionalFiles.push({ id: crypto.randomUUID(), file, name: file.name.replace(/\.pdf$/i, '').slice(0, 160), documentType: 'complemento', language: 'other', edition: '', manual: null, error: errorMessage(error) });
        errors.push(`${file.name}: ${errorMessage(error)}`);
      }
    }
  } finally {
    if (token === importSequence) {
      state.importing = false;
      $('registration-pdfs').disabled = false;
      $('save-game').disabled = false;
      $('upload-status').textContent = '';
      renderRegistrationPdfs();
      researchPanel.invalidate();
      if (errors.length) {
        $('save-error').textContent = errors.join(' ');
        $('save-error').hidden = false;
      }
    }
  }
}
async function importFiles(files) {
  if (state.busy || state.importing) return;
  const selected = [...files];
  if (selected.length > 12) {
    $('upload-status').textContent = 'Selecione até 12 PDFs do mesmo jogo.';
    return;
  }
  const result = await importFile(selected[0]);
  const token = importSequence;
  if (draft && $('upload-dialog').open) {
    await appendRegistrationPdfs(selected.slice(1));
    if (token !== importSequence || !$('upload-dialog').open) return;
    // A importação só identifica; completar a ficha é uma ação da etapa 2.
  }
}
$('pdf-file').onchange = (event) => importFiles(event.target.files);
$('additional-pdf-file').onchange = async (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  await appendRegistrationPdfs(files);
};
for (const type of ['dragenter', 'dragover'])
  $('dropzone').addEventListener(type, (event) => {
    event.preventDefault();
    $('dropzone').classList.add('dragover');
  });
for (const type of ['dragleave', 'drop'])
  $('dropzone').addEventListener(type, (event) => {
    event.preventDefault();
    $('dropzone').classList.remove('dragover');
    if (type === 'drop') importFiles(event.dataTransfer.files);
  });
$('cover-file').onchange = async (event) => {
  const file = event.target.files[0];
  if (!file || !draft) return;
  try {
    if (file.size > 8 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Selecione uma imagem JPG, PNG ou WebP de até 8 MB.');
    draftCoverBlob = await imageToJpeg(file);
    draft.cover = { kind: 'upload', url: '' };
    draft.sources.cover = { source: 'Imagem escolhida por você', excerpt: file.name };
    previewCover();
    renderEvidence();
  } catch (error) {
    showNotice(errorMessage(error));
  } finally {
    event.target.value = '';
  }
};
$('use-pdf-cover').onclick = () => {
  if (originalPdfCover) {
    draftCoverBlob = originalPdfCover;
    draft.cover = { kind: 'pdf', url: '' };
    draft.sources.cover = { source: 'Primeira página do PDF', excerpt: 'Capa renderizada do manual.' };
    previewCover();
    renderEvidence();
  }
};
$('replace-pdf-file').onchange = async (event) => {
  const file = event.target.files[0],
    currentDraft = draft;
  if (!file || !draft?.id || !state.session.canEdit || state.busy || state.importing) return;
  researchPanel.invalidate();
  const token = ++importSequence;
  importAbort?.abort();
  importAbort = new AbortController();
  state.importing = true;
  $('save-game').disabled = true;
  try {
    const inspected = await inspectPdf(file, {
      maxBytes: APP_CONFIG.maxPdfBytes,
      signal: importAbort.signal,
      onProgress: (message) => {
        if (token === importSequence) $('upload-status').textContent = message;
      },
    });
    if (draft !== currentDraft || token !== importSequence || !$('upload-dialog').open) return;
    const form = $('game-form'),
      values = Object.fromEntries(new FormData(form).entries());
    draft = { ...draft, ...validateGame(values), manual: inspected.manual, sources: { ...draft.sources, manual: { source: 'Manual substituído por você', excerpt: file.name } } };
    manualBlob = file;
    originalPdfCover = inspected.coverBlob;
    if (draft.cover.kind === 'pdf') {
      draftCoverBlob = inspected.coverBlob;
      draft.cover = { kind: 'pdf', url: '' };
      draft.sources.cover = { source: 'Primeira página do novo PDF', excerpt: file.name };
    }
    fillForm();
    informationFlow.stop();
    researchPanel.invalidate();
    $('review-notice-text').textContent = 'O novo PDF está preparado. Confira a edição e as informações do jogo antes de salvar a substituição.';
    $('upload-status').textContent = '';
  } catch (error) {
    if (error.name !== 'AbortError' && token === importSequence) $('upload-status').textContent = errorMessage(error);
  } finally {
    if (token === importSequence) {
      state.importing = false;
      $('save-game').disabled = false;
    }
    event.target.value = '';
  }
};
const researchPanel = createResearchPanel({
  root: $('research-panel'),
  getRepository: () => repository,
  getDocuments: () => [...gameDocuments(draft), ...additionalFiles],
  onPrepareDraft: (options) => informationFlow.complete(options),
  onCancel: () => informationFlow.stop(),
  onInvalidate: () => informationFlow?.invalidate(),
  getPdf: () => manualBlob || repository.getManual(draft),
  onOcrPage(page, current) {
    if (page.status !== 'done' || !current.manual?.sha256) return;
    if (registrationOcr?.hash !== current.manual.sha256) registrationOcr = { hash: current.manual.sha256, pages: new Map() };
    registrationOcr.pages.set(page.page, page);
  },
  canUse: () => !!draft && !state.busy && !state.importing && $('upload-dialog').open && state.session.canWrite,
  getCurrent() {
    if (!draft) return null;
    const values = Object.fromEntries(new FormData($('game-form')).entries());
    for (const key of ['minPlayers', 'maxPlayers', 'minDurationMinutes', 'maxDurationMinutes', 'recommendedAge']) values[key] = values[key] ? Number(values[key]) : null;
    for (const key of ['tags', 'mechanics'])
      values[key] = String(values[key] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    return { ...draft, ...values };
  },
  readPreference: () => readPreferences('recognition').language,
  writePreference: (language) => writePreferences('recognition', { language }),
  onConsolidated(model) {
    consolidatedDraft = model;
    metadataForm?.update(model);
  },
  onApplied() {
    $('research-applied').hidden = true;
    return gameSteps.go(2, false);
  },
});
function currentMetadata() {
  const values = Object.fromEntries(new FormData($('game-form')).entries());
  return draft ? { ...draft, ...normalizeGameDraft(values) } : null;
}
function applyMetadataValues(values, model, { automatic = false, retract = false } = {}) {
  if (!draft || !$('upload-dialog').open || !state.session.canWrite || state.busy) return;
  const normalized = normalizeGameDraft({ ...currentMetadata(), ...values });
  if (automatic && Object.keys(values).length) $('game-form').elements.namedItem('confirmed').checked = false;
  draft = { ...draft, ...normalized, sources: { ...draft.sources } };
  for (const [key, value] of Object.entries(values)) {
    const input = $('game-form').elements.namedItem(key);
    if (input) input.value = Array.isArray(value) ? value.join(', ') : String(value ?? '');
    if (retract) {
      delete draft.sources[sourceField(key)];
      continue;
    }
    const origin = model.fieldSources?.[key] || model;
    draft.sources[sourceField(key)] = {
      ...(origin.evidence || {}),
      source: automatic
        ? origin.source === 'gemini'
          ? 'Gemini · sugestão do manual'
          : origin.source === 'gemini-public'
            ? 'Gemini · fontes públicas'
            : origin.source === 'gemini-model'
              ? 'Gemini · conhecimento do modelo'
              : 'Sugestão · ' + origin.source
        : 'Conferido e ajustado por você',
      excerpt: origin.evidence?.excerpt || String(value),
      url: origin.url || '',
      license: origin.license || '',
      ...(origin.licenseUrl ? { licenseUrl: origin.licenseUrl, authorsUrl: origin.authorsUrl || '', modified: true } : {}),
      language: origin.language || 'unknown',
      originalLanguage: origin.originalLanguage || origin.language || 'unknown',
      originalValue: origin.originalValue ?? value,
      fetchedAt: origin.fetchedAt || Date.now(),
      ...(automatic ? {} : { confirmedAt: Date.now() }),
    };
  }
  const previous = draft.sources.catalog?.matches || [];
  const members = (model.members || []).filter((m) => !['pdf', 'gemini'].includes(m.source));
  const matches = members.map((m) => ({
    source: m.source,
    id: m.id,
    url: m.url || '',
    identifiers: m.identifiers || {},
    names: m.names || [],
    edition: m.edition || '',
    language: m.language || 'unknown',
    kind: m.kind || 'unknown',
    originalFields: m.fields,
    sourceFamily: m.sourceFamily || '',
    derivedFrom: m.derivedFrom || '',
    independenceKey: m.independenceKey || '',
    independenceVerified: m.independenceVerified === true,
    quality: m.quality || 'catalog',
    fieldTranslations: m.fieldTranslations || {},
    license: m.license || '',
    licenseUrl: m.licenseUrl || '',
    authorsUrl: m.authorsUrl || '',
    manualHash: draft.manual.sha256,
    fetchedAt: m.fetchedAt || Date.now(),
  }));
  if (matches.length) draft.sources.catalog = { source: 'Fontes reunidas · confira na ficha', excerpt: '', matches: [...previous.filter((old) => !matches.some((m) => m.source === old.source && m.id === old.id)), ...matches].slice(-6) };
  // As escolhas e suas evidências acompanham o salvamento normal do cadastro.
  draft.sources.metadata = { source: 'Ficha consolidada', excerpt: '', manualHash: draft.manual.sha256, fields: model.fields, origins: model.fieldSources, alternatives: model.alternatives, consistency: model.consistency };
  renderEvidence();
  gameSteps.refresh();
}
metadataForm = createMetadataForm({
  form: $('game-form'),
  getCurrent: currentMetadata,
  apply: applyMetadataValues,
  onManualEdit(key, value) {
    if (!draft) return;
    draft.sources ||= {};
    draft.sources[sourceField(key)] = { source: 'Conferido e ajustado por você', excerpt: value };
  },
});
draftProfile = createDraftProfile({
  getRepository: () => repository,
  getCurrent: currentMetadata,
  getDocuments: () => (draft && manualBlob ? [{ id: 'main', name: draft.manual.name, language: draft.language, manual: draft.manual, blob: manualBlob }, ...additionalFiles.map((d) => ({ ...d, blob: d.file }))] : []),
  onRecord: (record, game) => researchPanel.acceptKnowledge(record, game),
  onIndex(index, document) {
    if (document.id !== 'main' || !draft) return;
    const candidate = pdfIndexCandidate(index, { ...currentMetadata(), id: index.gameId }, document);
    if (candidate) researchPanel.acceptPdf(candidate);
  },
  onStatus: (message) => {
    if ($('upload-dialog').open) researchPanel.setKnowledgeStatus(message);
  },
});
informationFlow = createInformationFlow({
  getRepository: () => repository,
  getCurrent: currentMetadata,
  draftProfile,
  scope: APP_CONFIG.firebase?.projectId || 'local',
  getDocuments: () => [...gameDocuments(draft), ...additionalFiles],
  onPdf: (candidate) => researchPanel.acceptPdf(candidate),
  canUse: () => !!draft && $('upload-dialog').open && gameSteps.current === 2 && state.session.canWrite && !state.busy,
  onRecord: (record, game) => researchPanel.acceptKnowledge(record, game),
  onStatus: (message) => researchPanel.setKnowledgeStatus(message),
});
$('game-title').addEventListener('input', () => {
  $('bgg-web-search').href = bggWebsiteSearch($('game-title').value);
  $('title-warning').hidden = !isTechnicalTitle($('game-title').value);
  queueMicrotask(() => researchPanel.invalidate());
});
$('bgg-web-search').addEventListener('click', () => {
  $('bgg-web-search').href = bggWebsiteSearch($('game-title').value);
});
$('game-form')
  .elements.namedItem('language')
  .addEventListener('change', () => {
    const value = $('game-form').elements.namedItem('language').value;
    if (value === draft?.language) return;
    if (draft) draft.language = value;
    researchPanel.invalidate({ identityChanged: false });
  });
$('game-form')
  .elements.namedItem('edition')
  .addEventListener('input', () => {
    informationFlow.stop();
    queueMicrotask(() => researchPanel.invalidate());
  });
$('game-form').onsubmit = async (event) => {
  event.preventDefault();
  if (!draft || state.busy || state.importing) return;
  if (gameSteps.current < 3) {
    gameSteps.next();
    return;
  }
  $('save-error').hidden = true;
  try {
    if (!$('game-form').elements.namedItem('confirmed').checked) throw new Error('Confira os dados e marque a confirmação antes de salvar.');
    if (!draft || state.busy || !$('upload-dialog').open || !state.session.canWrite) return;
    if (!$('game-form').elements.namedItem('confirmed').checked) {
      gameSteps.go(2, false);
      throw new Error('A ficha recebeu informações novas. Confira os dados antes de salvar.');
    }
    if (metadataForm.unresolved().length) {
      gameSteps.go(2, false);
      throw new Error('Confira as divergências indicadas antes de salvar.');
    }
    const hasNewManuals = !!manualBlob || additionalFiles.length > 0;
    const expectedDocuments = [...additionalFiles].map((item) => ({ id: item.id, hash: item.manual?.sha256, item }));
    if (additionalFiles.some((item) => !item.manual)) {
      gameSteps.go(1, false);
      throw new Error('Há PDFs que não puderam ser preparados. Retire os arquivos indicados ou selecione cópias válidas antes de salvar.');
    }
    if (additionalFiles.some((item) => !item.name.trim())) {
      gameSteps.go(1, false);
      throw new Error('Informe o nome de cada PDF adicional.');
    }
    if (consolidatedDraft) applyMetadataValues({}, consolidatedDraft, { automatic: true });
    const values = Object.fromEntries(new FormData($('game-form')).entries());
    const normalized = validateGame(values);
    const sources = { ...draft.sources };
    const before = { ...draft, ...durationRange(draft) };
    for (const [field, sourceField] of [
      ['title', 'title'],
      ['description', 'description'],
      ['minPlayers', 'players'],
      ['maxPlayers', 'players'],
      ['minDurationMinutes', 'duration'],
      ['maxDurationMinutes', 'duration'],
      ['recommendedAge', 'recommendedAge'],
      ['gameType', 'gameType'],
      ['edition', 'edition'],
      ['language', 'language'],
    ])
      if ((before[field] ?? '') !== (normalized[field] ?? ''))
        sources[sourceField] = { source: 'Conferido e ajustado por você', excerpt: sourceField === 'players' ? playersLabel(normalized) : sourceField === 'duration' ? durationLabel(normalized) : String(normalized[field] ?? '') };
    for (const field of ['tags', 'mechanics']) if (JSON.stringify(draft[field] || []) !== JSON.stringify(normalized[field])) sources[field] = { source: 'Conferido e ajustado por você', excerpt: normalized[field].join(', ') };
    for (const key of ['title', 'description', 'players', 'duration', 'recommendedAge', 'gameType', 'edition', 'tags', 'mechanics']) {
      if (/^Sugestão|^Gemini · sugestão/.test(sources[key]?.source || '')) sources[key] = { ...sources[key], confirmedAt: Date.now() };
    }
    researchPanel.confirmFields({ ...draft, ...normalized });
    researchPanel.cancel();
    state.busy = true;
    $('registration-pdfs').disabled = true;
    $('game-form')
      .querySelectorAll('button,input,textarea,select')
      .forEach((el) => (el.disabled = true));
    if (!draft.id) draft.id = repository.reserveGameId ? await repository.reserveGameId(draft.manual.sha256) : crypto.randomUUID();
    registrationSavingId = draft.id;
    await preparationQueue.update(state.games.filter((game) => game.id !== registrationSavingId));
    let record = { ...draft, ...normalized, sources };
    let registrationBlob = manualBlob;
    if (manualBlob && state.games.some((game) => game.id === record.id)) {
      const current = await repository.latestGame(state.games.find((game) => game.id === record.id));
      const principal = findDocument(current);
      const replaced = await repository.saveDocument(current, { ...principal, manual: record.manual, language: record.language }, manualBlob);
      record = { ...record, manual: replaced.manual, documents: replaced.documents, primaryDocumentId: replaced.primaryDocumentId, updatedAt: replaced.updatedAt };
      registrationBlob = null;
    }
    $('upload-progress').hidden = repository.mode !== 'firebase';
    $('upload-progress').value = 0;
    $('upload-status').textContent = 'Salvando seu jogo…';
    // Uma falha em um complemento não invalida a ficha já gravada.
    const registrationKey = JSON.stringify([record.id, normalized]);
    const retryFiles = savedRegistration === registrationKey && !manualBlob && !draftCoverBlob;
    if (savedRegistration && additionalFiles.length && state.session.driveIssue?.code === 'drive/unavailable') {
      $('upload-status').textContent = 'Verificando a conexão com o Drive…';
      await repository.retryDrive();
    }
    const result = retryFiles ? { game: await repository.latestGame(draft) } : await repository.saveGame(record, {
      manualBlob: registrationBlob,
      coverBlob: draftCoverBlob,
      onProgress: (percent) => {
        $('upload-progress').value = percent;
        $('upload-status').textContent = `Enviando manual: ${percent}%`;
      },
    });
    savedRegistration = registrationKey;
    if (registrationOcr?.hash === record.manual.sha256 && registrationOcr.pages.size) {
      const game = result.game || record;
      const key = indexCacheKey(APP_CONFIG.firebase?.projectId || 'local', repository.session.user?.uid, game);
      const old = await cachedIndex(key);
      const index = old || {
        schemaVersion: 1,
        gameId: game.id,
        sourceHash: game.manual.sha256,
        pageCount: game.manual.pages,
        language: game.language,
        analysisComplete: false,
        unsavedChanges: true,
        pages: Array.from({ length: game.manual.pages }, (_, i) => ({ page: i + 1, text: '', extracted: false })),
        headings: [],
      };
      for (const page of registrationOcr.pages.values()) if (!index.pages[page.page - 1]?.text.trim()) addOcrPage(index, page);
      await cachedIndex(key, index);
    }
    let savedGame = result.game || record;
    draft = savedGame;
    manualBlob = draftCoverBlob = null;
    if (additionalFiles.length) {
      for (const item of [...additionalFiles]) {
        try {
          $('upload-status').textContent = `Salvando ${item.file.name}…`;
          const { file, error, ...metadata } = item;
          savedGame = await repository.saveDocument(savedGame, { ...metadata, name: metadata.name.trim() }, file, (percent) => {
            $('upload-progress').value = percent;
            $('upload-status').textContent = `Enviando ${file.name}: ${percent}%`;
          });
          draft = savedGame;
          additionalFiles = additionalFiles.filter((entry) => entry !== item);
        } catch (error) {
          item.error = errorMessage(error);
        }
      }
      renderRegistrationPdfs();
      if (additionalFiles.length) {
        draft = await repository.latestGame(savedGame);
        gameSteps.go(1, false);
        throw new Error('O jogo foi salvo, mas alguns PDFs não foram enviados. Confira os arquivos indicados e salve novamente. Os PDFs já enviados serão mantidos.');
      }
    }
    savedGame = await repository.latestGame(savedGame);
    const missing = expectedDocuments.filter(({ id, hash }) => findDocument(savedGame, id)?.manual.sha256 !== hash);
    if (missing.length) {
      for (const { item } of missing) {
        item.error = 'O vínculo deste PDF não foi confirmado no cadastro.';
        if (!additionalFiles.includes(item)) additionalFiles.push(item);
      }
      draft = savedGame;
      renderRegistrationPdfs();
      gameSteps.go(1, false);
      throw new Error('Nem todos os PDFs foram confirmados no cadastro. Os arquivos enviados serão aproveitados na nova tentativa.');
    }
    state.games = [...state.games.filter((game) => game.id !== savedGame.id), savedGame];
    renderGrid();
    const research = researchPanel.snapshot();
    if (research) {
      try {
        await repository.saveResearch?.(research, savedGame);
      } catch {
        result.warning ||= 'Jogo salvo. Não foi possível guardar o histórico desta pesquisa.';
      }
    }
    const prepared = await draftProfile.seedIndexes(savedGame);
    result.warning ||= prepared?.warning;
    registrationSavingId = null;
    void preparationQueue.update([...state.games.filter((game) => game.id !== savedGame.id), savedGame], { knowledgeReady: prepared?.knowledgeReady ? [savedGame] : [], newManuals: hasNewManuals && !prepared?.knowledgeReady ? [savedGame] : [] });
    state.busy = false;
    closeDialog('upload-dialog');
    if ($('detail-dialog').open && state.selected?.id === savedGame.id) await showGame(savedGame);
    const documentCount = gameDocuments(savedGame).length;
    showNotice(result.warning || repository.fileWarning || `Jogo salvo com ${documentCount} ${documentCount === 1 ? 'PDF' : 'PDFs'}.`);
    if (repository.mode === 'local') navigator.storage?.persist?.().catch(() => {});
  } catch (error) {
    $('save-error').textContent = errorMessage(error);
    $('save-error').hidden = false;
    $('upload-status').textContent = '';
  } finally {
    registrationSavingId = null;
    state.busy = false;
    $('registration-pdfs').disabled = false;
    $('game-form')
      .querySelectorAll('button,input,textarea,select')
      .forEach((el) => (el.disabled = false));
    $('bgg-search').disabled = true;
    $('additional-pdf-file').disabled = !state.session.canEdit;
    $('upload-progress').hidden = true;
  }
};
$('edit-game').onclick = () => {
  if ($('game-management-dialog').open) $('game-management-dialog').close();
  const game = state.selected;
  resetDraft();
  draft = structuredClone(game);
  draftCoverBlob = null;
  $('upload-title').textContent = 'Editar informações do jogo';
  $('save-game').querySelector('span').textContent = 'Salvar alterações';
  $('review-notice-text').textContent = 'Edite as informações ou substitua o PDF. Uma substituição só é publicada depois de você confirmar e salvar.';
  fillForm();
  if (isTechnicalTitle(game.title))
    for (const candidate of titleCandidates({ metadataTitle: game.title, filename: game.manual.name })) {
      const button = node('button', null, candidate.text);
      button.type = 'button';
      button.title = candidate.source;
      button.onclick = () => {
        $('game-title').value = candidate.text;
        $('title-warning').hidden = true;
        researchPanel.invalidate();
      };
      $('title-suggestions').append(button);
    }
  repository
    .getCoverURL(game)
    .then((url) => {
      if (draft?.id === game.id) $('draft-cover').src = url || 'assets/icon.svg';
    })
    .catch(() => {});
  showDialog('upload-dialog');
  gameSteps.go(2, false);
};
function selectManagement(section) {
  $('game-management-dialog').querySelector('.dialog-body').scrollTop = 0;
  for (const button of document.querySelectorAll('[data-game-management]')) {
    const active = button.dataset.gameManagement === section;
    button.setAttribute('aria-pressed', String(active));
    $(button.dataset.gameManagement).hidden = !active;
  }
  if (section === 'manage-information' && state.selected) {
    const game = state.selected;
    const sheet = node('dl', 'management-facts');
    const missing = [];
    function fact(label, value, className = '') {
      if (emptyValue(value)) return missing.push(label);
      const row = node('div', className);
      row.append(node('dt', '', label), node('dd', '', Array.isArray(value) ? value.join(', ') : String(value)));
      sheet.append(row);
    }
    if (game.minPlayers && game.maxPlayers) fact('Jogadores', playersLabel(game));
    else {
      fact(fieldLabels.minPlayers, game.minPlayers);
      fact(fieldLabels.maxPlayers, game.maxPlayers);
    }
    const { minDurationMinutes, maxDurationMinutes } = durationRange(game);
    if (minDurationMinutes && maxDurationMinutes >= minDurationMinutes) fact('Duração', durationLabel(game));
    else {
      fact(fieldLabels.minDurationMinutes, minDurationMinutes);
      fact(fieldLabels.maxDurationMinutes, maxDurationMinutes);
    }
    fact('Idade', game.recommendedAge ? `${game.recommendedAge}+ anos` : '');
    fact('Idioma do manual', { 'pt-BR': 'Português', pt: 'Português', en: 'Inglês', fr: 'Francês', es: 'Espanhol' }[game.language]);
    for (const key of ['edition', 'gameType', 'tags', 'mechanics']) fact(fieldLabels[key], game[key]);
    if (game.title !== displayTitle(game)) fact('Nome', game.title);
    fact('Sobre o jogo', game.description, 'fact-description');
    const saved = $('saved-game-information');
    saved.replaceChildren(sheet);
    if (missing.length) {
      const details = node('details', 'management-missing');
      details.append(node('summary', '', `Campos em branco (${missing.length})`), node('p', '', `Não informado · ${missing.join(' · ')}`));
      saved.append(details);
    }
  }
  if (section === 'manage-rules' && state.selected && state.session.canEdit) knowledgePanel?.open(state.selected);
  else knowledgePanel?.suspend();
}
$('detail-admin').onclick = () => {
  $('management-title').textContent = displayTitle(state.selected);
  document.querySelector('[data-game-management="manage-rules"]').hidden = !state.session.canEdit;
  selectManagement('manage-documents-section');
  showDialog('game-management-dialog');
};
for (const button of document.querySelectorAll('[data-game-management]')) button.onclick = () => selectManagement(button.dataset.gameManagement);

$('delete-game').onclick = () => {
  if ($('game-management-dialog').open) $('game-management-dialog').close();
  $('delete-message').textContent = `Você vai remover “${state.selected.title}”.`;
  $('delete-error').hidden = true;
  showDialog('delete-dialog');
};
$('confirm-delete').onclick = async () => {
  if (state.busy) return;
  state.busy = true;
  $('confirm-delete').disabled = true;
  $('delete-error').hidden = true;
  try {
    const result = await repository.deleteGame(state.selected);
    state.busy = false;
    closeDialog('delete-dialog');
    closeDialog('detail-dialog');
    state.selected = null;
    showNotice(result?.warning || 'Jogo excluído da biblioteca.');
  } catch (error) {
    $('delete-error').textContent = `${errorMessage(error)} A exclusão não terminou; tente novamente.`;
    $('delete-error').hidden = false;
  } finally {
    state.busy = false;
    $('confirm-delete').disabled = false;
  }
};
const accountPanel = createAccountPanel({
  root: $('login-dialog'),
  getRepository: () => repository,
  getSession: () => state.session,
  openDialog: showDialog,
  closeDialog,
  onNotice: showNotice,
  onError: errorMessage,
  googleEnabled: APP_CONFIG.enableGoogleLogin !== false,
});
function showLogin() {
  if (localMode || !repository) {
    showDialog('setup-dialog');
    return;
  }
  accountPanel.open();
}
$('account-button').onclick = showLogin;
function setupContent() {
  $('setup-mode').textContent = localMode
    ? 'Você está usando a biblioteca deste dispositivo. PDFs e dados ficam neste navegador, sem sincronização. Apagar os dados do site remove essa biblioteca.'
    : 'Entre com sua conta aprovada para acessar os manuais.';
  $('setup-technical').textContent = `Versão ${RESEARCH_VERSION} · Firebase Spark · Firestore e Authentication · Google Drive · Cloudflare Workers Free · GitHub Pages.`;
  $('setup-connection').textContent = $('connection-status').textContent;
  $('switch-mode').textContent = 'Abrir biblioteca compartilhada';
  $('switch-mode').hidden = !localMode;
}
$('setup-button').onclick = () => {
  setupContent();
  showDialog('setup-dialog');
};
$('switch-mode').onclick = () => {
  const url = new URL(location.href);
  if (localMode) url.searchParams.delete('local');
  else url.searchParams.set('local', '1');
  location.href = url.href;
};
function showUpdate(message, apply) {
  const badge = $('update-badge');
  const button = $('update-now');
  const first = badge.hidden;
  badge.hidden = false;
  badge.onclick = () => showDialog('update-dialog');
  $('update-message').textContent = message;
  button.disabled = false;
  button.onclick = () => {
    button.disabled = true;
    $('update-message').textContent = 'Atualizando o Acervo…';
    apply();
  };
  if (first && !document.hidden && !document.querySelector('dialog[open]')) badge.click();
}
const install = setupPwa({
  onNotice: showNotice,
  onUpdate: showUpdate,
  isBusy: () => state.busy || state.importing || !!draft || accountPanel.isBusy() || adminPanel?.isBusy() || guidePanel?.isBusy() || knowledgePanel?.isBusy(),
  onInstallReady: (ready) => $('install-button').classList.toggle('ready', ready),
});
async function installApp() {
  if (!(await install())) {
    setupContent();
    if (!$('setup-dialog').open) showDialog('setup-dialog');
    showNotice('Android: menu do navegador → Instalar aplicativo. iPhone/iPad: Safari → Compartilhar → Adicionar à Tela de Início.');
  }
}
$('install-button').onclick = installApp;
$('footer-install').onclick = installApp;
$('setup-install').onclick = installApp;
window.addEventListener('offline', () => {
  $('connection-status').textContent = repository?.mode === 'local' ? 'Neste dispositivo · disponível offline' : 'Sem conexão · os PDFs na nuvem precisam de internet';
  $('connection-warning').textContent = 'Você está sem internet. Os manuais compartilhados precisam de conexão.';
  $('connection-warning').hidden = repository?.mode === 'local';
});
window.addEventListener('online', () => {
  $('connection-warning').hidden = true;
  updateSession(state.session);
});
function updateSession(session) {
  const previous = state.session;
  if (!session.canRead || previous.user?.uid !== session.user?.uid || (previous.canReadAll && !session.canReadAll)) lesson?.close();
  if (!session.canRead || previous.user?.uid !== session.user?.uid) libraryFilters.reset();
  const resolving = session.resolving === true;
  $('session-loading').hidden = !resolving;
  document.body.classList.toggle('access-approved', session.canRead === true);
  // O fechamento registra a última página ainda no escopo da conta anterior.
  if ((!session.canRead || previous.user?.uid !== session.user?.uid) && !$('reader').hidden) reader?.close().catch(() => {});
  state.session = session;
  syncLibrary(session);
  reader?.updateSession(session);
  $('drive-warning').hidden = !session.canRead || !session.driveIssue;
  $('drive-diagnostic').textContent = driveWarning(session.driveIssue, ['superadmin', 'subadmin'].includes(session.role));
  if (session.driveIssue) $('cover-warning').hidden = true;

  if (!session.canEdit) knowledgePanel?.close();
  if (!session.canEdit && !session.canDelete && $('game-management-dialog').open) $('game-management-dialog').close();
  for (const button of document.querySelectorAll('[data-add]')) button.hidden = !session.canAdd;
  const preparationIssue = session.canRead && (session.canEdit || session.canAdd) && (session.cacheReady === false || (session.storageStatus && !(session.storageStatus.fileProtocol >= 2)));
  $('preparation-warning').hidden = !preparationIssue;
  $('preparation-diagnostic').textContent = preparationIssue
    ? [
        session.cacheError,
        session.storageStatus?.error,
        session.storageStatus && !(session.storageStatus.fileProtocol >= 2) ? 'O servidor precisa ser atualizado para preparar vários PDFs por jogo.' : '',
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  if (session.canRead && (session.cacheReady !== previous.cacheReady || session.storageStatus !== previous.storageStatus || session.canEdit !== previous.canEdit || session.canAdd !== previous.canAdd))
    void preparationQueue?.update(
      state.games.filter((game) => game.id !== registrationSavingId),
      { loading: state.gamesLoading },
    );
  if (previous.canWrite && !session.canWrite) {
    informationFlow?.stop();
    draftProfile?.cancel();
    preparationQueue?.stop();
    documentPanel?.close();
  }
  if (previous.canReadAll && !session.canReadAll) {
    guidePanel?.close(true);
    reader?.close().catch(() => {});
    documentPanel?.close();
  }
  if (!session.canRead) {
    informationFlow?.stop();
    draftProfile?.cancel();
    knowledgePanel?.close();
    ++importSequence;
    importAbort?.abort();
    researchPanel.cancel();
    preparationQueue?.stop();
    documentPanel?.close();
    guidePanel?.close(true);
    reader?.close().catch(() => {});
    state.games = [];
    $('cover-warning').hidden = true;
    state.selected = null;
    for (const dialog of document.querySelectorAll('dialog[open]')) if (dialog.id !== 'login-dialog') dialog.close();
    for (const image of document.querySelectorAll('main img, #detail-dialog img, #upload-dialog img, #guide-dialog img')) {
      image.removeAttribute('src');
      delete image.dataset.gameId;
    }
    for (const id of ['management-title', 'detail-edition', 'detail-title', 'detail-description', 'detail-tags', 'detail-stats', 'detail-manual', 'hero-title', 'hero-description', 'games-grid', 'recent-list', 'detail-catalog-sources'])
      $(id)?.replaceChildren();
    if (resolving && $('login-dialog').open) $('login-dialog').close();
    if (!resolving && !localMode && repository && !$('login-dialog').open) accountPanel.open();
  } else if (!previous.canRead && $('login-dialog').open) $('login-dialog').close();
  $('login-dialog').querySelector('[data-close]').hidden = !session.canRead;

  guidePanel?.updateSession(session);
  if (previous.user?.uid === session.user?.uid && previous.profile && session.profile && previous.profile.status !== session.profile.status) showNotice(`${statusLabel(session.profile.status)}. Abra Minha conta para ver seu acesso atualizado.`);
  adminPanel?.updateSession(session);
  if ($('login-dialog').open) {
    accountPanel.render();
  }
  if (!session.canWrite && $('upload-dialog').open) closeDialog('upload-dialog');
  $('account-label').textContent = session.mode === 'local' ? 'Local' : session.user ? 'Minha conta' : 'Entrar';
  $('connection-warning').hidden = navigator.onLine || session.mode === 'local';
  $('connection-warning').textContent = 'Você está sem internet. Os manuais compartilhados precisam de conexão.';
  $('account-button').querySelector('.avatar').textContent = session.mode === 'local' ? 'L' : (session.user?.email?.[0] || 'A').toUpperCase();
  $('connection-status').replaceChildren(
    node('span', 'status-dot'),
    document.createTextNode(session.mode === 'local' ? 'Neste dispositivo · sem sincronização' : session.canRead ? 'Biblioteca conectada' : session.user ? 'Conta conectada · autorização pendente' : 'Acervo privado · entre para acessar'),
  );
  $('empty-description').textContent = session.canWrite
    ? 'Adicione seu primeiro manual em PDF.'
    : session.canRead
      ? 'Ainda não há manuais publicados.'
      : session.user
        ? 'Sua conta aguarda aprovação. Você pode acompanhar a situação em Minha conta.'
        : 'Entre com sua conta para acessar esta biblioteca.';
  $('empty-action').querySelector('span').textContent = session.canAdd ? 'Escolher um manual' : session.user ? 'Ver autorização da conta' : 'Entrar na biblioteca';
  $('empty-note').textContent = session.mode === 'local' ? 'PDF de até 50 MiB · Somente neste navegador' : session.canAdd ? 'PDF de até 50 MiB' : '';
  if (!session.canWrite) $('detail-admin').hidden = true;
  renderGrid();
  renderRecent();
  renderHero();
}
window.addEventListener('pagehide', () => {
  lesson?.close();
  if (localMode && !$('reader').hidden) void reader?.close();
  if (localMode) return;
  document.body.classList.remove('access-approved');
  preparationQueue?.destroy();
  repository?.close?.();
  importAbort?.abort();
  researchPanel.cancel();
  documentPanel?.close();
  guidePanel?.close(true);
  reader?.close().catch(() => {});
  lockPrivateCache();
  $('games-grid').replaceChildren();
});
window.addEventListener('beforeunload', (event) => {
  if (!state.busy && !state.importing && !knowledgePanel?.isBusy() && !documentPanel?.isBusy()) return;
  event.preventDefault();
  event.returnValue = '';
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted && !localMode) location.reload();
});
async function start() {
  setupContent();
  $('session-loading').hidden = localMode;
  try {
    repository = localMode ? await (await import('./local-repository.js')).createLocalRepository() : await (await import('./firebase-repository.js')).createFirebaseRepository(APP_CONFIG);
    adminPanel = createAdminPanel({ repository, config: APP_CONFIG, onNotice: showNotice, onError: errorMessage });
    reader = createReader({
      onAsk: (game, ref) => guidePanel.open(game, ref.documentId, ref).catch(error => showNotice(error.message)),
      repository,
      getProgress,
      saveProgress,
      onError: (error) => {
        if ([404, 410].includes(error.status)) {
          repository.refreshAvailability?.().catch(() => {});
        }
        showNotice(fileErrorMessage(error));
      },
    });
    lesson = createLesson(repository, reader, (game, id) => {
      if (!$('detail-dialog').open || state.selected?.id !== game.id) return;
      const picker = $('detail-document');
      if (picker.value === id || !Array.from(picker.options).some(option => option.value === id)) return;
      picker.value = id;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    });
    preparationQueue = createPreparationQueue(repository, {
      scope: APP_CONFIG.firebase?.projectId || 'local',
      onChange: (jobs) => {
        documentPanel?.refresh();
        const signature = jobs
          .filter((job) => ['ready', 'partial'].includes(job.state))
          .map((job) => `${job.key}:${job.state}:${job.remoteRevision || job.updatedAt || 0}:${job.knowledgeStatus || ''}`)
          .join('|');
        if (signature !== preparationSignature) {
          preparationSignature = signature;
          lesson?.refresh();
          void guidePanel?.refreshIndexes();
          void knowledgePanel?.refresh();
          void informationFlow?.prepared();
        }
      },
    });
    detailPicker = createCoverPicker(repository, $('detail-document'), $('detail-cover'), 'Escolher jogo ou expansão');
    documentPanel = createDocumentPanel({
      onScope: game => {
        if ($('detail-dialog').open) renderEdition(game);
      },
      root: $('manage-documents'),
      readRoot: $('detail-documents'),
      repository,
      queue: preparationQueue,
      openManual: (game, options) => reader.open(game, options),
      onNotice: showNotice,
      onSaved: (game) => {
        if (state.selected?.id === game.id) state.selected = game;
      },
    });
    repository.subscribeSession(updateSession);
    guidePanel = createGuidePanel({
      repository,
      getPreparation: (game, documentId) => preparationQueue.entries().find((job) => job.gameId === game.id && job.documentId === documentId),
      openManual: (game, options) => reader.open(game, options),
      onNotice: showNotice,
      scope: APP_CONFIG.firebase?.projectId || 'local',
    });
    knowledgePanel = createKnowledgePanel({
      openManual: (game, options) => reader.open(game, options),
      root: $('game-knowledge-admin'),
      repository,
      onNotice: showNotice,
    });
    repository.subscribeGames(
      (games, metadata = {}) => {
        state.games = games;
        reader?.revokeMissing(games);
        lesson?.reconcile(games);
        guidePanel?.reconcile(games);
        void preparationQueue
          .update(
            games.filter((game) => game.id !== registrationSavingId),
            { loading: metadata.loading === true },
          )
          .catch((error) => showNotice(errorMessage(error)));
        state.gamesLoading = metadata.loading === true;
        $('library-loading').hidden = !state.gamesLoading;
        $('library-error').hidden = true;
        renderGrid();
        renderHero();
        renderRecent();
        if (state.selected) {
          const latest = games.find((game) => game.id === state.selected.id);
          if (latest) {
            state.selected = latest;
            $('read-manual').disabled = !readableGame(latest);
            updateManualStatus(latest);
            if ($('detail-dialog').open || $('game-management-dialog').open) documentPanel?.open(latest);
          }
        }
        if (state.selected && !games.some((game) => game.id === state.selected.id) && !state.busy) {
          guidePanel?.close(true);
          state.selected = null;
          if ($('detail-dialog').open) closeDialog('detail-dialog');
        }
      },
      (error) => {
        state.gamesLoading = false;
        $('library-loading').hidden = true;
        if (centralDriveFailure(error)) return;
        $('library-error').textContent = errorMessage(error);
        $('library-error').hidden = false;
      },
    );
  } catch (error) {
    $('session-loading').hidden = true;
    accountPanel.open();
    $('library-loading').hidden = true;
    $('connection-status').textContent = 'A conexão não ficou pronta';
    $('library-error').textContent = errorMessage(error);
    $('login-error').textContent = `Não foi possível conectar. ${errorMessage(error)}`;
    $('login-error').hidden = false;
    $('library-error').hidden = false;
    $('empty-description').textContent = 'Não foi possível carregar a biblioteca. Verifique sua conexão e tente novamente.';
  }
}
$('retry-covers').onclick = () => {
  repository?.retryCovers?.();
  $('cover-warning').hidden = true;
  renderGrid();
  renderHero(true);
  if (state.selected && $('detail-dialog').open) renderEdition(state.selected);
};
$('retry-drive').onclick = async () => {
  const button = $('retry-drive');
  button.disabled = true;
  try {
    await repository?.retryDrive?.();
    renderGrid();
    renderHero(true);
    if (state.selected && $('detail-dialog').open) renderEdition(state.selected);
  } catch (error) {
    showNotice(fileErrorMessage(error));
  } finally {
    button.disabled = false;
  }
};
$('retry-preparation').onclick = async () => {
  const button = $('retry-preparation');
  button.disabled = true;
  try {
    await repository?.retryPreparation?.();
    await preparationQueue?.update(state.games);
    documentPanel?.refresh();
  } catch (error) {
    showNotice(errorMessage(error));
  } finally {
    button.disabled = false;
  }
};
start();
