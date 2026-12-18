import { loadPdf, pdfLibrary } from './pdf.js';
import { extractMetadata } from './recognition.js';
import { readablePage } from './text-quality.js';
import { metadataOcrLines } from './ocr-metadata.js';

export const COVER_OCR_VERSION = 1;
// Folhas digitalizadas com várias cartas independentes. Aceita somente imagens
// alinhadas, sem rotação, de tamanho semelhante e sem sobreposição.
export async function cardRegions(page, viewport) {
  const { OPS, Util } = await pdfLibrary();
  const { fnArray, argsArray } = await page.getOperatorList();
  const boxes = [],
    stack = [];
  let matrix = viewport.transform;
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i];
    if (op === OPS.save) stack.push(matrix);
    if (op === OPS.restore) matrix = stack.pop() || viewport.transform;
    if (op === OPS.transform) matrix = Util.transform(matrix, argsArray[i]);
    if (op !== OPS.paintImageXObject) continue;
    const [w, b, c, h, x, bottom] = matrix;
    const y = bottom + h;
    if (b || c || w < viewport.width * 0.18 || w > viewport.width * 0.55 || -h < w * 1.2 || -h > w * 2.4 || x < 0 || y < 0 || x + w > viewport.width + 1 || bottom > viewport.height + 1) return [];
    if (boxes.some((r) => Math.abs(r.width - w) > w * 0.04 || Math.abs(r.height + h) > -h * 0.04 || (Math.abs(r.x - x) < w - 1 && Math.abs(r.y - y) < -h - 1))) return [];
    boxes.push({ x, y, width: w, height: -h });
    if (boxes.length > 6) return [];
  }
  return boxes.length >= 2 ? boxes.sort((a, b) => (Math.abs(a.y - b.y) < 4 ? a.x - b.x : a.y - b.y)) : [];
}
async function readCards(worker, canvas, boxes, signal) {
  const texts = [];
  let confidence = 100;
  for (const { x, y, width, height } of boxes) {
    signal.throwIfAborted();
    const crop = document.createElement('canvas');
    crop.width = Math.round(width * 1.8);
    crop.height = Math.round(height * 1.8);
    const ctx = crop.getContext('2d');
    ctx.drawImage(canvas, x + width * 0.065, y + height * 0.07, width * 0.87, height * 0.86, 0, 0, crop.width, crop.height);
    const pixels = ctx.getImageData(0, 0, crop.width, crop.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const gray = Math.max(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]);
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = (gray - 70) * 4;
    }
    ctx.putImageData(pixels, 0, 0);
    const { data } = await worker.recognize(crop);
    crop.width = crop.height = 0;
    if (data.confidence < 65 || !readablePage({ text: data.text })) return null;
    texts.push(data.text.trim());
    confidence = Math.min(confidence, data.confidence);
  }
  return { text: texts.join('\n\n'), confidence };
}
export async function recoverCoverMetadata(worker, canvas, signal) {
  const lines = [];
  for (let i = 0; i < 8; i++) {
    signal?.throwIfAborted();
    const strip = document.createElement('canvas');
    strip.width = canvas.width;
    strip.height = Math.min(Math.ceil(canvas.height * 0.16), canvas.height - Math.floor(i * canvas.height * 0.12));
    try {
      const ctx = strip.getContext('2d');
      ctx.drawImage(canvas, 0, Math.floor(i * canvas.height * 0.12), canvas.width, strip.height, 0, 0, strip.width, strip.height);
      const pixels = ctx.getImageData(0, 0, strip.width, strip.height);
      for (let n = 0; n < pixels.data.length; n += 4) {
        const value = 255 - (0.299 * pixels.data[n] + 0.587 * pixels.data[n + 1] + 0.114 * pixels.data[n + 2]);
        pixels.data[n] = pixels.data[n + 1] = pixels.data[n + 2] = value;
      }
      ctx.putImageData(pixels, 0, 0);
      await worker.setParameters({ tessedit_pageseg_mode: '11' });
      const { data } = await worker.recognize(strip, {}, { tsv: true });
      lines.push(...metadataOcrLines(data.tsv));
    } finally {
      strip.width = strip.height = 0;
    }
  }
  await worker.setParameters({ tessedit_pageseg_mode: '3' });
  const found = [...new Map(lines.map((line) => [line.text, line])).values()];
  return found.length ? { text: found.map((line) => line.text).join('\n'), confidence: Math.min(...found.map((line) => line.confidence)) } : null;
}

// PDF e imagens ficam no dispositivo. Somente código/modelos públicos são baixados.
export async function recognizePdfImages(blob, { language = 'pt-BR', signal, onProgress = () => {}, pages = [1, 2, 3], timeoutMs = 18000, onPage = async () => {}, continueOnError = false } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs),
    combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let worker, pdf, renderTask, abort;
  const job = (async () => {
    try {
      const { default: Tesseract } = await import('../vendor/tesseract/tesseract.esm.min.js');
      const createWorker = Tesseract.createWorker;
      combined.throwIfAborted();
      onProgress('Preparando leitura local de imagens…');
      worker = await createWorker(language === 'fr' ? 'fra' : language === 'en' ? 'eng' : 'por', 1, {
        workerPath: new URL('../vendor/tesseract/worker.min.js', import.meta.url).href,
        corePath: new URL('../vendor/tesseract/core/', import.meta.url).href,
        langPath: new URL('../vendor/tesseract/lang/', import.meta.url).href,
        legacyCore: false,
        legacyLang: false,
        workerBlobURL: false,
        logger: () => {},
      });
      await worker.setParameters({ tessedit_pageseg_mode: '3' });
      combined.throwIfAborted();
      pdf = await loadPdf(blob);
      const evidence = [];
      for (const number of [...new Set(pages)].filter((p) => Number.isInteger(p) && p >= 1 && p <= pdf.numPages).slice(0, 3)) {
        combined.throwIfAborted();
        onProgress(`Lendo a página ${number} como imagem neste dispositivo…`);
        const page = await pdf.getPage(number),
          original = page.getViewport({ scale: 1 }),
          viewport = page.getViewport({ scale: Math.min(1800 / original.width, 2600 / original.height) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        try {
          renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#fff' });
          await renderTask.promise;
          const boxes = await cardRegions(page, viewport);
          let data = boxes.length ? await readCards(worker, canvas, boxes, combined) : null;
          if (!data) data = (await worker.recognize(canvas)).data;
          const needsCover = number === 1 && !(data.confidence >= 50 && readablePage({ text: data.text }));
          if (needsCover) data = (await recoverCoverMetadata(worker, canvas, combined)) || data;
          combined.throwIfAborted();
          const usable = data.confidence >= 50 && readablePage({ text: data.text });
          if (usable) evidence.push({ page: number, text: data.text.slice(0, 30000), confidence: Math.round(data.confidence) });
          await onPage({ page: number, text: usable ? data.text.slice(0, 30000) : '', confidence: Math.round(data.confidence), status: usable ? 'done' : 'low-confidence', ...(number === 1 ? { coverOcrVersion: COVER_OCR_VERSION } : {}) });
          onProgress(`Página ${number} lida; ${evidence.length} página(s) com texto utilizável.`);
        } catch (error) {
          combined.throwIfAborted();
          if (!continueOnError) throw error;
          await onPage({ page: number, text: '', status: 'failed', confidence: 0 });
        } finally {
          canvas.width = canvas.height = 0;
        }
      }
      const combinedText = evidence.map((p) => p.text).join('\n\f\n'),
        metadata = extractMetadata(combinedText);
      for (const value of Object.values(metadata.sources)) {
        const found = evidence.find((p) =>
          p.text
            .replace(/[‐‑–—]/g, '-')
            .replace(/\s+/g, ' ')
            .includes(String(value.excerpt).replace(/\s+/g, ' ')),
        );
        value.source = 'PDF · OCR local · confirmar com a página';
        if (found) value.page = found.page;
      }
      return { metadata, evidence, pages: evidence.map(({ page, confidence }) => ({ page, confidence })), characters: combinedText.length };
    } finally {
      void worker?.terminate().catch(() => {});
      void pdf?.destroy().catch(() => {});
    }
  })();
  try {
    return await Promise.race([
      job,
      new Promise((_, reject) => {
        abort = () => {
          renderTask?.cancel();
          void worker?.terminate().catch(() => {});
          reject(combined.reason);
        };
        if (combined.aborted) abort();
        else combined.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } catch (error) {
    if (timeout.aborted)
      throw new Error(
        continueOnError ? 'A leitura atingiu o prazo. As páginas concluídas foram guardadas; continue para ler as restantes.' : 'A leitura local atingiu o prazo. Nenhum dado foi aplicado; você pode tentar novamente ou preencher pelo PDF.',
      );
    throw error;
  } finally {
    if (abort) combined.removeEventListener('abort', abort);
    void worker?.terminate().catch(() => {});
    void pdf?.destroy().catch(() => {});
  }
}
