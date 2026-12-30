// Falas curtas evitam que sintetizadores móveis interrompam parágrafos longos.
export function phrases(text) {
  const parts = [];
  let rest = text.replace(/\s+/g, ' ').trim();
  while (rest) {
    const limit = 175;
    const sentence = rest.match(/^.{1,174}?[.!?](?=\s|$)/u);
    let end = sentence?.[0].length || rest.length;
    if (end > limit) {
      end = rest.lastIndexOf(' ', limit);
      if (end < 1) end = limit;
    }
    parts.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  return parts;
}

const locale = (lang) => lang.replace('_', '-').toLowerCase();
const voiceId = (voice) => voice.voiceURI || voice.name;
const changes = new EventTarget();
const temporary = new Map();
const azureNames = ['Francisca', 'Elza', 'Thalita', 'Yara', 'Leticia', 'Giovanna', 'Leila', 'Brenda'];
const azureUrl = 'https://perfil-voz-api-gggedrdgf4e2c2hr.canadacentral-01.azurewebsites.net/api/sintetizarVoz';
function neuralSpeech(text, voice, speed) {
  const controller = new AbortController();
  const audio = new Audio();
  let url,
    paused = false;
  const fail = () => {
    if (!controller.signal.aborted) speech.onerror?.();
  };
  const speech = {
    async start() {
      try {
        const response = await fetch(azureUrl, {
          method: 'POST',
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
        });
        if (!response.ok || !response.headers.get('content-type')?.startsWith('audio/')) throw new Error();
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        audio.onended = () => {
          speech.cancel();
          speech.onend?.();
        };
        audio.onerror = fail;
        audio.src = url;
        audio.playbackRate = Number(speed.value);
        if (!paused) await audio.play();
      } catch {
        if (!paused) fail();
      }
    },
    cancel() {
      controller.abort();
      audio.onended = audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      if (url) URL.revokeObjectURL(url);
    },
    pause() {
      paused = true;
      audio.pause();
    },
    resume() {
      paused = false;
      if (url) audio.play().catch(fail);
    },
    setRate() {
      audio.playbackRate = Number(speed.value);
    },
  };
  return speech;
}
// A API do navegador fornece nomes e idiomas, sem um campo padrão de gênero.
export function voiceOptions(voices, lang) {
  const target = locale(lang);
  const base = target.split('-')[0];
  const options = voices.filter((v) => locale(v.lang).split('-')[0] === base);
  const rank = (v) => {
    const female = base === 'pt' && /\b(maria|francisca|thalita|luciana|helena|fernanda|vit[oó]ria|female)\b/i.test(v.name);
    return (locale(v.lang) === target ? 8 : 0) + (female ? 4 : 0) + (/\bmaria\b/i.test(v.name) ? 2 : 0) + Number(!!v.default);
  };
  return options.sort((a, b) => Number(b.localService) - Number(a.localService) || rank(b) - rank(a));
}

export function createNarration(root, { start, finish, mark = () => {}, dismiss }) {
  const synth = window.speechSynthesis;
  const supported = !!synth && !!window.SpeechSynthesisUtterance;
  const control = document.createElement('button'),
    status = document.createElement('span'),
    speed = document.createElement('select');
  root.classList.add('audio-bar');
  control.className = 'button primary small';
  control.type = 'button';
  speed.setAttribute('aria-label', 'Velocidade da voz');
  for (const value of [0.75, 1, 1.25, 1.5, 1.75, 2]) speed.add(new Option(String(value).replace('.', ',') + '×', value, false, value === 1));
  status.setAttribute('role', 'status');
  root.append(control, speed, status);
  if (dismiss) {
    const close = document.createElement('button');
    close.className = 'icon-button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Encerrar leitura em voz alta');
    close.onclick = dismiss;
    root.append(close);
  }
  let utterance,
    queue = [],
    position = 0,
    state = 'idle',
    lang = 'pt-BR',
    label;
  const picker = document.createElement('select'),
    sample = document.createElement('button');
  picker.setAttribute('aria-label', 'Voz da narração');
  picker.className = 'audio-voice';
  sample.type = 'button';
  sample.className = 'button secondary small';
  sample.textContent = 'Testar voz';
  const settings = document.createElement('div');
  settings.className = 'audio-settings';
  settings.append(picker, sample);
  root.append(settings);
  settings.hidden = !supported;
  let voices = [],
    preview;
  const storageKey = () => 'acervo:voice:v2:' + locale(lang);
  function refreshVoices() {
    if (!supported) return;
    voices = voiceOptions(synth.getVoices(), lang);
    const key = storageKey();
    let saved = temporary.get(key);
    try {
      saved = localStorage.getItem(key) || saved;
    } catch {}
    picker.replaceChildren(...voices.map((v) => new Option(v.name + (v.localService ? '' : ' · online'), voiceId(v))));
    if (!voices.length) picker.add(new Option('Voz do navegador', ''));
    if (locale(lang).startsWith('pt')) {
      const group = document.createElement('optgroup');
      group.label = 'Azure Speech · Brasil';
      for (const name of azureNames) group.append(new Option(name + ' · Azure online', 'azure:pt-BR-' + name + 'Neural'));
      picker.append(group);
      picker.value = 'azure:pt-BR-YaraNeural';
    }
    if ([...picker.options].some((o) => o.value === saved)) picker.value = saved;
    picker.disabled = picker.options.length < 2;
  }
  function configure(line) {
    if (picker.value.startsWith('azure:')) return neuralSpeech(line, picker.value.slice(6), speed);
    const u = new SpeechSynthesisUtterance(line);
    const voice = voices.find((v) => voiceId(v) === picker.value);
    u.lang = voice?.lang || lang;
    if (voice) u.voice = voice;
    u.rate = Number(speed.value);
    return u;
  }
  function stopSample() {
    if (!preview) return;
    preview.onend = preview.onerror = null;
    if (preview.cancel) preview.cancel();
    else synth.cancel();
    preview = null;
    sample.textContent = 'Testar voz';
  }
  if (supported) {
    refreshVoices();
    synth.addEventListener?.('voiceschanged', refreshVoices);
    changes.addEventListener('change', refreshVoices);
  }
  picker.onchange = () => {
    stopSample();
    if (state === 'paused') silence();
    const key = storageKey();
    temporary.set(key, picker.value);
    try {
      localStorage.setItem(key, picker.value);
    } catch {}
    changes.dispatchEvent(new Event('change'));
    if (state === 'playing') speak();
  };
  sample.onclick = () => {
    if (preview) return stopSample();
    pause();
    const examples = {
      pt: 'Olá! Vamos aprender a jogar? Primeiro, vamos preparar a mesa.',
      en: 'Hello! Let’s set up the game.',
      es: '¡Hola! Vamos a preparar la partida.',
      fr: 'Bonjour ! Préparons la partie.',
      it: 'Ciao! Prepariamo la partita.',
      de: 'Hallo! Wir bereiten das Spiel vor.',
    };
    preview = configure(examples[locale(lang).split('-')[0]] || examples.pt);
    sample.textContent = 'Parar teste';
    preview.onend = () => {
      preview = null;
      sample.textContent = 'Testar voz';
    };
    preview.onerror = () => {
      preview.cancel?.();
      preview.onend();
      status.textContent = 'Voz indisponível. Experimente outra.';
    };
    try {
      if (preview.start) void preview.start();
      else synth.speak(preview);
    } catch {
      preview.onerror();
    }
  };
  function silence() {
    stopSample();
    if (!utterance) return;
    utterance.onend = utterance.onerror = null;
    if (utterance.cancel) utterance.cancel();
    else synth.cancel();
    utterance = null;
  }
  function reset(message = '') {
    silence();
    queue = [];
    state = 'idle';
    mark('');
    status.textContent = supported ? message : 'Voz indisponível neste navegador.';
    control.textContent = 'Ouvir';
    control.disabled = speed.disabled = !supported;
    sample.disabled = !supported;
  }
  function speak() {
    if (!supported) return reset();
    silence();
    state = 'playing';
    control.disabled = false;
    control.textContent = 'Pausar';
    status.textContent = label;
    const line = queue[position];
    mark(line);
    const current = (utterance = configure(line));
    if (!current.voice && !current.start) status.textContent = label + ' · Voz do navegador';
    current.onerror = () => {
      if (utterance === current) reset(current.start ? 'Azure indisponível. Tente outra voz ou confira a conexão.' : 'Não foi possível falar. Confira as vozes instaladas e tente novamente.');
    };
    current.onend = () => {
      if (utterance !== current) return;
      utterance = null;
      if (++position < queue.length) return speak();
      reset('Concluído');
      finish();
    };
    try {
      if (current.start) void current.start();
      else synth.speak(current);
    } catch {
      current.onerror();
    }
  }
  function pause() {
    if (state !== 'playing') return;
    if (utterance?.pause) utterance.pause();
    else silence();
    state = 'paused';
    control.textContent = 'Continuar';
    status.textContent = label + ' · Em pausa';
  }
  control.onclick = () => {
    if (state === 'playing') pause();
    else if (state === 'paused' && utterance?.resume) {
      stopSample();
      state = 'playing';
      control.textContent = 'Pausar';
      status.textContent = label;
      utterance.resume();
    } else if (state === 'paused') speak();
    else start();
  };
  speed.onchange = () => {
    if (utterance?.setRate) utterance.setRate();
    else if (state === 'playing') speak();
  };
  reset();
  return {
    reset,
    pause,
    supported,
    get active() {
      return state !== 'idle';
    },
    loading(message) {
      reset(message);
      state = 'loading';
      control.disabled = sample.disabled = true;
    },
    play(text, description, language = 'pt-BR') {
      if (!supported) return reset();
      queue = phrases(text);
      position = 0;
      label = description;
      lang = language;
      refreshVoices();
      sample.disabled = false;
      if (!queue.length) return reset('Sem texto disponível para ouvir.');
      speak();
    },
  };
}
