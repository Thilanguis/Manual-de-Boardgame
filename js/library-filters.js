import { libraryFilterDefaults, libraryFacetKeys, libraryFacetOptions } from './library-filter-model.js';

const labels = { players: 'Jogadores', gameType: 'Tipo', category: 'Categoria', mechanic: 'Mecânica', duration: 'Duração', age: 'Idade' };
const groups = { ...labels, category: 'Categorias e temas', mechanic: 'Mecânicas', gameType: 'Tipo de jogo', age: 'Idade do jogador mais novo' };
const shortcuts = { solo: ['players', '1'], two: ['players', '2'], quick: ['duration', '30'] };

function button(text, action, className = 'chip') {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.textContent = text;
  element.onclick = action;
  return element;
}

export function createLibraryFilters({ root, state, onChange }) {
  const get = selector => root.querySelector(selector);
  const search = get('#search'), active = get('#library-active-filters'), panel = get('#library-filters'), more = get('#more-filters');
  const controls = new Map();
  const shortcutsByKey = { ...shortcuts };
  const names = new Map();
  let catalog, currentGames, currentFavorites;
  function reset() {
    Object.assign(state, libraryFilterDefaults);
    search.value = '';
    names.clear();
    currentGames = currentFavorites = catalog = null;
    controls.clear();
    get('#filter-groups').replaceChildren();
    active.replaceChildren();
  }
  reset();
  function toggle(key, value) {
    const previous = state[key];
    state[key] = previous.includes(value) ? previous.filter(item => item !== value) : key === 'age' ? [value] : [...previous, value];
    onChange();
  }
  function clear() {
    reset();
    onChange();
    if (!panel.open) search.focus();
  }
  get('#clear-filters').onclick = clear;
  get('[data-clear-library-filters]').onclick = clear;
  search.oninput = () => {
    state.query = search.value;
    onChange();
  };
  get('#sort').onchange = event => {
    state.sort = event.target.value;
    onChange();
  };
  more.onclick = () => {
    if (!currentGames) return;
    renderOptions();
    panel.showModal();
    document.body.classList.add('modal-open');
    get('#filter-groups').scrollTop = 0;
  };
  const quickButtons = root.querySelectorAll('[data-filter]');
  for (const item of quickButtons) item.onclick = () => {
    const key = item.dataset.filter;
    if (key === 'all') {
      reset();
      return onChange();
    }
    if (key === 'favorites') {
      state.favoritesOnly = !state.favoritesOnly;
      return onChange();
    }
    toggle(...shortcutsByKey[key]);
  };

  function buildOptions() {
    controls.clear();
    const container = get('#filter-groups');
    container.replaceChildren();
    for (const key of libraryFacetKeys) {
      if (!catalog[key].length) continue;
      const group = document.createElement('section');
      group.dataset.libraryFacet = key;
      const title = document.createElement('h3');
      title.textContent = groups[key];
      group.append(title);
      for (const { value, label } of catalog[key]) {
        const item = button(key === 'players' ? value : label, () => toggle(key, value));
        item.dataset.value = value;
        const count = document.createElement('small');
        item.append(count);
        controls.set(item, { key, value, label, count });
        group.append(item);
      }
      container.append(group);
    }
    for (const [id, value] of [['coop', 'cooperativo'], ['strategy', 'estrategia']]) {
      const key = ['category', 'gameType', 'mechanic'].find(field => catalog[field].some(option => option.value === value));
      get('[data-filter=' + id + ']').hidden = !key;
      if (key) shortcutsByKey[id] = [key, value];
      else delete shortcutsByKey[id];
    }
  }

  function renderOptions() {
    const facets = libraryFacetOptions(currentGames, { ...state, favorites: currentFavorites }, { compact: true });
    const counts = Object.fromEntries(libraryFacetKeys.map(key => [key, new Map(facets[key].map(item => [item.value, item.count]))]));
    for (const [item, { key, value, label, count }] of controls) {
      const total = counts[key].get(value) || 0;
      const selected = state[key].includes(value);
      item.setAttribute('aria-pressed', String(selected));
      item.setAttribute('aria-label', label + ' · ' + total);
      item.title = total + (total === 1 ? ' jogo' : ' jogos');
      item.disabled = !selected && !total;
      count.textContent = '(' + total + ')';
      count.hidden = key === 'players';
    }
  }

  function render(games, favorites, total) {
    currentFavorites = favorites;
    if (!currentGames || games.length !== currentGames.length || games.some((game, i) => currentGames[i] !== game)) {
      catalog = libraryFacetOptions(games, {}, { compact: true });
      buildOptions();
    }
    currentGames = games;
    if (panel.open) renderOptions();
    const query = state.query.trim();
    const chips = [];
    function chip(text, remove, visible = text) {
      const item = button(visible + ' ×', () => {
        remove();
        more.focus({ preventScroll: true });
      }, 'library-active-chip');
      item.setAttribute('aria-label', 'Remover ' + text);
      chips.push(item);
    }
    if (query) chip('Busca: ' + query, () => {
      state.query = search.value = '';
      onChange();
    });
    if (state.favoritesOnly) chip('Favoritos', () => {
      state.favoritesOnly = false;
      onChange();
    });
    for (const key of libraryFacetKeys) for (const value of state[key]) {
      const id = key + ':' + value;
      const label = catalog[key].find(item => item.value === value)?.label || names.get(id) || value;
      names.set(id, label);
      chip(labels[key] + ': ' + label, () => toggle(key, value), label);
    }
    active.hidden = !chips.length;
    active.replaceChildren(...chips, button('Limpar tudo', clear, 'text-button'));
    more.textContent = chips.length ? '+ Filtros (' + chips.length + ')' : '+ Filtros';
    get('[data-clear-library-filters]').disabled = !chips.length;
    get('#filter-results').textContent = total ? 'Ver ' + total + (total === 1 ? ' jogo' : ' jogos') : 'Nenhum jogo';
    for (const item of quickButtons) {
      const key = item.dataset.filter;
      const [field, value] = shortcutsByKey[key] || [];
      const selected = key === 'all' ? !chips.length : key === 'favorites' ? state.favoritesOnly : !!state[field]?.includes(value);
      item.classList.toggle('active', selected);
      item.setAttribute('aria-pressed', String(selected));
    }
  }

  return { render, reset, favorites(value) {
    state.favoritesOnly = value;
    onChange();
  } };
}
