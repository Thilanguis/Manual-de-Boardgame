import { normalizeText, filterGames, durationRange } from './model.js';
import { vocabularyTerm } from './game-vocabulary.js';

export const libraryFilterDefaults = Object.freeze({ query: '', players: [], gameType: [], category: [], mechanic: [], duration: [], age: [], favoritesOnly: false });
export const libraryFacetKeys = ['players', 'duration', 'category', 'mechanic', 'gameType', 'age'];
const termKey = (value) => normalizeText(vocabularyTerm(value));
const values = (game, field) => (Array.isArray(game[field]) ? game[field] : game[field] ? [game[field]] : []).map(vocabularyTerm).filter(Boolean);
const hasTerm = (game, field, key) => values(game, field).some((value) => termKey(value) === key);
const playerRange = (game) => {
  const min = Number(game.minPlayers),
    max = Number(game.maxPlayers);
  return Number.isInteger(min) && Number.isInteger(max) && min > 0 && max >= min && max <= 100 ? [min, max] : null;
};
const supportsPlayers = (game, count) => {
  const range = playerRange(game);
  return range && (count === '6+' ? range[1] >= 6 : range[0] <= count && range[1] >= count);
};
const withinDuration = (game, value) => {
  const { minDurationMinutes: min, maxDurationMinutes: max } = durationRange(game);
  if (!(min > 0 && max >= min && Number.isFinite(max))) return false;
  if (value === '31-60') return max > 30 && max <= 60;
  if (value === '61-120') return max > 60 && max <= 120;
  return value === 'long' ? max > 120 : max <= Number(value);
};
const withinAge = (game, value) => Number(game.recommendedAge) > 0 && Number(game.recommendedAge) <= Number(value);

export function filterLibraryGames(games, criteria = {}) {
  const queries = [...new Set([normalizeText(criteria.query || ''), normalizeText(vocabularyTerm(criteria.query || ''))])].map((query) => query.split(' ').filter(Boolean));
  const matches = (key, check) => {
    const selected = criteria[key];
    return Array.isArray(selected) ? !selected.length || selected.some(check) : !selected || check(selected);
  };
  return filterGames(games, { ...criteria, query: '', players: '' }).filter((game) => {
    const searchable = normalizeText([game.title, game.gameType || '', (game.tags || []).toString(), (game.mechanics || []).toString(), ...values(game, 'gameType'), ...values(game, 'tags'), ...values(game, 'mechanics')].join(' '));
    return (
      queries.some((words) => words.every((word) => searchable.includes(word))) &&
      matches('players', value => supportsPlayers(game, value)) &&
      (!criteria.favoritesOnly || (criteria.favorites || []).includes(game.id)) &&
      matches('gameType', value => hasTerm(game, 'gameType', value)) &&
      matches('category', value => hasTerm(game, 'tags', value)) &&
      matches('mechanic', value => hasTerm(game, 'mechanics', value)) &&
      matches('duration', value => withinDuration(game, value)) &&
      matches('age', value => withinAge(game, value))
    );
  });
}

// Cada contagem considera os outros filtros, permitindo trocar a opção do
// próprio campo. Categorias repetidas no mesmo jogo contam apenas uma vez.
export function libraryFacetOptions(games, criteria = {}, { compact = false } = {}) {
  const facets = {};
  for (const key of libraryFacetKeys) {
    const pool = filterLibraryGames(games, { ...criteria, [key]: '' });
    const options = new Map();
    const add = (value, label) => {
      if (!options.has(value)) options.set(value, { value, label, count: 0 });
      options.get(value).count++;
    };
    for (const game of pool) {
      if (key === 'players') {
        const range = playerRange(game);
        if (compact && range?.[1] >= 6) add('6+', '6+ jogadores');
        if (range) for (let n = range[0]; n <= (compact ? Math.min(5, range[1]) : range[1]); n++) add(String(n), `${n} ${n === 1 ? 'jogador' : 'jogadores'}`);
      } else if (['gameType', 'category', 'mechanic'].includes(key)) {
        const field = { gameType: 'gameType', category: 'tags', mechanic: 'mechanics' }[key];
        const unique = new Map(values(game, field).map((label) => [termKey(label), label]));
        for (const [value, label] of unique) if (value) add(value, label);
      }
    }
    if (key === 'duration') {
      for (const [value, label] of [
        ['30', 'Até 30 min'],
        ['31-60', '31–60 min'],
        ['61-120', '61–120 min'],
        ['long', 'Mais de 120 min'],
      ]) {
        const count = pool.filter((game) => withinDuration(game, value)).length;
        if (count) options.set(value, { value, label, count });
      }
    } else if (key === 'age') {
      const ages = [...new Set(pool.map((game) => Number(game.recommendedAge)).filter((age) => Number.isInteger(age) && age > 0))].sort((a, b) => a - b);
      for (const age of ages) options.set(String(age), { value: String(age), label: `Até ${age} anos`, count: pool.filter((game) => withinAge(game, age)).length });
    }
    facets[key] = [...options.values()];
    if (key === 'players') facets[key].sort((a, b) => parseInt(a.value, 10) - parseInt(b.value, 10));
    else if (['gameType', 'category', 'mechanic'].includes(key)) facets[key].sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
  }
  return facets;
}
