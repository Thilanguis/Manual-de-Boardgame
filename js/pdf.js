import { linesFromItems, titleCandidates, extractMetadata } from './recognition.js';
import { MAX_PDF_BYTES } from './pdf-limits.js';
import { MAX_PDF_READ_BYTES } from './pdf-limits.js';

let library;
export async function pdfLibrary() {
  if (!library)
    library = import('../vendor/pdfjs/pdf.mjs').then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.mjs', import.meta.url).href;
      return pdfjs;
    });
  return library;
}

export async function loadPdf(blob, { signal, chunkSize = 256 * 1024, initial, onFailure } = {}) {
  signal?.throwIfAborted();
  const pdfjs = await pdfLibrary();
  // Ler somente os trechos pedidos pelo PDF.js evita copiar o arquivo inteiro
  // para o worker durante a leitura, análise e OCR de manuais grandes.
  let stopped = false,
    task;
  const range = new pdfjs.PDFDataRangeTransport(blob.size, initial || new Uint8Array(), true);
  range.requestDataRange = (begin, end) => {
    void blob
      .slice(begin, end)
      .arrayBuffer()
      .then((buffer) => {
        if (!stopped) range.onDataRange(begin, new Uint8Array(buffer));
      })
      .catch((error) => {
        if (!stopped && !signal?.aborted) {
          onFailure?.(error);
          void task.destroy();
        }
      });
  };
  range.abort = () => {
    stopped = true;
  };
  task = pdfjs.getDocument({
    range,
    rangeChunkSize: chunkSize,
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: new URL('../vendor/pdfjs/cmaps/', import.meta.url).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href,
    wasmUrl: new URL('../vendor/pdfjs/wasm/', import.meta.url).href,
    isEvalSupported: false,
  });
  const abort = () => void task.destroy();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    return await task.promise;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
// Cache limitado por sessão. Os buffers transferidos ao worker são cópias dos Blobs.
const sessionCaches = new WeakMap();
const blockSize = 4 * 1024 * 1024;
function sessionCache(signal) {
  if (!signal || signal.aborted) return new Map();
  if (!sessionCaches.has(signal)) {
    const cache = new Map();
    sessionCaches.set(signal, cache);
    signal.addEventListener('abort', () => cache.clear(), { once: true });
  }
  return sessionCaches.get(signal);
}
function retain(cache, key, blob) {
  const limit = (navigator.deviceMemory <= 4 || globalThis.innerWidth < 600 ? 20 : 48) * 1024 * 1024;
  if (blob.size > limit) return;
  cache.delete(key);
  cache.set(key, blob);
  let bytes = 0;
  for (const [id, data] of [...cache].reverse()) {
    bytes += data.size;
    if (bytes > limit) cache.delete(id);
  }
}
async function readBlock(response, begin, end, size, signal) {
  if (response.status !== 206 || response.headers.get('Content-Range') !== 'bytes ' + begin + '-' + (end - 1) + '/' + size) {
    await response.body?.cancel();
    throw Object.assign(new Error('O arquivo mudou ou a resposta do Drive está incompleta.'), { status: response.status });
  }
  let length = 0;
  const blob = await new Response(
    response.body.pipeThrough(
      new TransformStream({
        transform(chunk, stream) {
          length += chunk.byteLength;
          if (length > end - begin) throw new Error('Trecho maior que o solicitado.');
          stream.enqueue(chunk);
        },
      }),
    ),
  ).blob();
  signal.throwIfAborted();
  if (length !== end - begin) throw new Error('Trecho incompleto do PDF.');
  return blob;
}

export function denseManual({ pages, size }) {
  return Number.isSafeInteger(pages) && pages > 0 && size / pages >= blockSize && size <= 64 * 1024 * 1024;
}

export async function loadRemotePdf(source, { signal, onProgress, onFailure, progressive = false } = {}) {
  const hash = source.headers?.['X-Document-Hash'];
  const cache = sessionCache(source.signal);
  const key = source.url + ':' + hash + ':' + source.size + ':' + !!navigator.connection?.saveData;
  const size = source.size;
  // Em manuais curtos com páginas pesadas, o PDF.js pode solicitar quase
  // todos os blocos na abertura. Evite repetir a autenticação de cada faixa.
  const dense = denseManual(source);
  const ranged = progressive && !dense && hash && Number.isSafeInteger(size) && size > 3 * blockSize && size <= MAX_PDF_READ_BYTES;
  const session = AbortSignal.any([signal, source.signal].filter(Boolean));
  session.throwIfAborted();
  if (hash && cache.has(key)) return loadPdf(cache.get(key), { signal: session });
  if (ranged) {
    const pending = new Map();
    const request = async (begin, end) => {
      const headers = { ...source.headers, Range: 'bytes=' + begin + '-' + (end - 1) };
      if (source.refreshToken) {
        const token = await source.refreshToken();
        if (!token) throw new Error('Entre novamente para ler o PDF.');
        headers.Authorization = 'Bearer ' + token;
      }
      session.throwIfAborted();
      const response = await fetch(source.url, { headers, signal: session, cache: 'no-store' });
      source.onResponse?.(response.status);
      return response;
    };
    // O final contém a tabela de referências e pode conter recursos da capa.
    // Agregue a última faixa curta em vez de fazer uma requisição só para ela.
    const tail = (Math.floor(size / blockSize) - (navigator.connection?.saveData ? 1 : 2)) * blockSize;
    const firstKey = key + ':0';
    const cachedFirst = cache.get(firstKey);
    const firstRequest = cachedFirst ? null : request(0, blockSize);
    // A tabela de referências pode ser lida em paralelo com o cabeçalho.
    if (!navigator.connection?.saveData && firstRequest) void block(tail).catch(() => {});
    const response = await firstRequest;
    if (response && response.status !== 206) {
      if (response.status === 416) {
        await response.body?.cancel();
        return downloadPdf(source, session, onProgress, cache, key, hash);
      }
      return downloadPdf(source, session, onProgress, cache, key, hash, response);
    }
    const first = response ? await readBlock(response, 0, blockSize, size, session) : cachedFirst;
    session.throwIfAborted();
    retain(cache, firstKey, first);
    source.onSuccess?.();
    async function block(offset) {
      const start = Math.min(offset, tail);
      const id = key + ':' + start;
      if (cache.has(id)) return cache.get(id).slice(offset - start, offset - start + blockSize);
      if (!pending.has(id)) {
        const end = start === tail ? size : start + blockSize;
        pending.set(
          id,
          request(start, end)
            .then((res) => readBlock(res, start, end, size, session))
            .then((data) => {
              session.throwIfAborted();
              retain(cache, id, data);
              return data;
            })
            .finally(() => pending.delete(id)),
        );
      }
      return (await pending.get(id)).slice(offset - start, offset - start + blockSize);
    }
    const file = {
      size,
      slice(begin, end) {
        return {
          async arrayBuffer() {
            const parts = [];
            for (let start = Math.floor(begin / blockSize) * blockSize; start < end; start += blockSize) {
              parts.push(block(start).then((data) => data.slice(Math.max(0, begin - start), Math.min(data.size, end - start))));
              if (parts.length % 3 === 0) await Promise.all(parts);
            }
            const chunks = await Promise.all(parts);
            session.throwIfAborted();
            return new Blob(chunks).arrayBuffer();
          },
        };
      },
    };
    return loadPdf(file, { signal: session, initial: new Uint8Array(await first.arrayBuffer()), chunkSize: blockSize, onFailure });
  }
  return downloadPdf(source, session, onProgress, cache, key, hash);
}
async function downloadPdf(source, signal, onProgress, cache, key, hash, provided) {
  const control = new AbortController();
  const combined = AbortSignal.any([control.signal, ...[source.signal, signal].filter(Boolean)]);
  combined.throwIfAborted();
  // Uma transferência autenticada por abertura. O Blob é efêmero; as faixas
  // seguintes são locais, sem guardar permissões ou copiar o PDF para um ArrayBuffer.
  try {
    const response = provided || (await fetch(source.url, { headers: source.headers, signal: combined, cache: 'no-store' }));
    if (!provided) source.onResponse?.(response.status);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const error = Object.assign(new Error(data.error || 'Não foi possível abrir o manual.'), { status: response.status, code: data.code, retryAfter: data.retryAfter });
      source.onError?.(error);
      throw error;
    }
    source.onSuccess?.();
    const limit = MAX_PDF_READ_BYTES;
    const total = Number(response.headers.get('Content-Length'));
    if (total > limit) throw new Error('Arquivo maior que o permitido.');
    if (!response.body) throw new Error('O manual não foi recebido.');
    let received = 0;
    const bounded = response.body.pipeThrough(
      new TransformStream({
        transform(chunk, target) {
          received += chunk.byteLength;
          if (received > limit) throw new Error('Arquivo maior que o permitido.');
          onProgress?.(received, total);
          target.enqueue(chunk);
        },
      }),
    );
    const blob = await new Response(bounded, { headers: { 'Content-Type': 'application/pdf' } }).blob();
    combined.throwIfAborted();
    source.onDownloaded?.();
    if (hash) retain(cache, key, blob);
    return await loadPdf(blob, { signal: combined });
  } finally {
    control.abort();
  }
}
export async function imageToJpeg(blob) {
  const bitmap = await createImageBitmap(blob),
    canvas = document.createElement('canvas'),
    scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.ceil(bitmap.width * scale);
  canvas.height = Math.ceil(bitmap.height * scale);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const image = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  canvas.width = canvas.height = 0;
  if (!image) throw new Error('Não foi possível preparar esta capa. Escolha outra imagem.');
  return image;
}

export async function verifyPdf(file, maxBytes = MAX_PDF_BYTES) {
  maxBytes = Math.min(MAX_PDF_BYTES, maxBytes || MAX_PDF_BYTES);
  if (!file || file.size === 0 || file.size > maxBytes) throw new Error(`Selecione um PDF de até ${Math.round(maxBytes / 1024 / 1024)} MiB.`);
  const header = new TextDecoder().decode(await file.slice(0, 1024).arrayBuffer());
  if (!header.includes('%PDF-')) throw new Error('Este arquivo não parece ser um PDF válido.');
}

export async function inspectPdf(file, { maxBytes, onProgress = () => {}, signal } = {}) {
  await verifyPdf(file, maxBytes);
  signal?.throwIfAborted();
  // Web Crypto exige o conteúdo inteiro: terminar o hash antes de abrir o
  // documento evita manter esse buffer junto das imagens decodificadas.
  onProgress('Conferindo o arquivo…');
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  signal?.throwIfAborted();
  onProgress('Abrindo o PDF…');
  const pdf = await loadPdf(file);
  try {
    const metadata = await pdf.getMetadata().catch(() => ({ info: {} }));
    let firstLines = [],
      text = '';
    const pageTexts = [];
    const count = Math.min(pdf.numPages, 12);
    for (let pageNumber = 1; pageNumber <= count; pageNumber++) {
      signal?.throwIfAborted();
      onProgress(`Lendo página ${pageNumber} de ${count}…`);
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const lines = linesFromItems(content.items);
      if (pageNumber === 1) firstLines = lines;
      const pageText = lines.map((line) => line.text).join('\n');
      pageTexts.push(pageText);
      text += '\n' + pageText;
      page.cleanup();
      if (text.length > 80000) break;
    }
    signal?.throwIfAborted();
    onProgress('Preparando a capa do manual…');
    const page = await pdf.getPage(1);
    const original = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(1.5, 900 / original.width, Math.sqrt(2_000_000 / (original.width * original.height))) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff' }).promise;
    const coverBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.87));
    canvas.width = canvas.height = 0;
    const candidates = titleCandidates({ metadataTitle: metadata.info?.Title, filename: file.name, lines: firstLines });
    const fields = extractMetadata(text);
    if (fields.sources.originalTitle) fields.sources.originalTitle.sourceHash = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
    if (fields.language === 'other' && /(?:^|[_\s\[])pt[-_ ]?br(?:\b|_)/i.test(metadata.info?.Title + ' ' + file.name)) {
      fields.language = 'pt-BR';
      fields.sources.language = { source: 'PDF · idioma explícito no nome/metadados; confirmar', excerpt: file.name };
    }
    for (const value of Object.values(fields.sources)) {
      const found = pageTexts.findIndex((page) =>
        page
          .replace(/[‐‑–—]/g, '-')
          .replace(/\s+/g, ' ')
          .includes(value.excerpt.replace(/\s+/g, ' ')),
      );
      if (found >= 0) value.page = found + 1;
    }
    if (fields.sources.originalTitle && !candidates.some((c) => c.text === fields.sources.originalTitle.excerpt)) candidates.push({ text: fields.sources.originalTitle.excerpt, source: 'PDF · título original explícito' });
    return {
      ...fields,
      title: candidates[0]?.text || '',
      candidates,
      coverBlob,
      cover: { kind: 'pdf', url: '' },
      sources: { ...fields.sources, title: { source: candidates[0]?.source || 'Revisão necessária', excerpt: candidates[0]?.text || '' }, cover: { source: 'Primeira página do PDF', excerpt: 'Imagem renderizada do seu manual.' } },
      manual: { name: file.name, size: file.size, pages: pdf.numPages, sha256: Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join(''), type: 'application/pdf' },
      textFound: text.trim().length > 40,
    };
  } finally {
    await pdf.destroy();
  }
}
