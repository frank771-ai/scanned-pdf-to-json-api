import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker, OEM } from 'tesseract.js';
import { maxPages } from './limits.js';

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'));
const maxPageSide = 2400;
function resourceDirectory(name) {
  return join(pdfjsRoot, name).split(sep).join('/') + '/';
}

async function readTextLayer(page) {
  const { items } = await page.getTextContent();
  return items.map((item) => {
    if (!('str' in item)) return '';
    return item.str + (item.hasEOL ? '\n' : '');
  }).join('').trim();
}

async function recognizePage(page, ocr) {
  const size = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({
    scale: Math.min(2.5, maxPageSide / Math.max(size.width, size.height)),
  });
  const canvas = createCanvas(
    Math.max(1, Math.ceil(viewport.width)),
    Math.max(1, Math.ceil(viewport.height)),
  );
  try {
    await page.render({ canvas, viewport, background: '#ffffff' }).promise;
    const { data } = await ocr.recognize(canvas.toBuffer('image/png'));
    const text = data.text.trim();
    return { text, confidence: text ? data.confidence : null };
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}

async function extractPdf(data, options) {
  const task = getDocument({
    data,
    cMapUrl: resourceDirectory('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: resourceDirectory('standard_fonts'),
    wasmUrl: resourceDirectory('wasm'),
    useWorkerFetch: false,
    isEvalSupported: false,
    stopAtErrors: true,
    maxImageSize: 30_000_000,
  });
  let ocr;
  try {
    let pdf;
    try {
      pdf = await task.promise;
    } catch (error) {
      if (error.name === 'PasswordException') return { error: 'encrypted_pdf' };
      return { error: 'invalid_pdf' };
    }
    if (pdf.numPages > maxPages) return { error: 'too_many_pages' };
    if (options.page > pdf.numPages) return { error: 'page_out_of_range' };

    const pages = [];
    const firstPage = options.page ?? 1;
    const lastPage = options.page ?? pdf.numPages;
    for (let number = firstPage; number <= lastPage; number++) {
      const page = await pdf.getPage(number);
      try {
        let text = options.ocr === 'force' ? '' : await readTextLayer(page);
        let method = text ? 'text' : 'none';
        let confidence = null;
        if (!text && options.ocr !== 'off') {
          ocr ??= await createWorker(options.lang, OEM.LSTM_ONLY, {
            langPath: workerData.modelsPath,
            cacheMethod: 'none',
          });
          ({ text, confidence } = await recognizePage(page, ocr));
          method = 'ocr';
        }
        const reviewReasons = [];
        if (!text) reviewReasons.push('no_text');
        if (confidence !== null && confidence < options.min_confidence) {
          reviewReasons.push('low_ocr_confidence');
        }
        pages.push({
          page: number,
          method,
          text,
          confidence,
          needs_review: reviewReasons.length > 0,
          review_reasons: reviewReasons,
        });
      } finally {
        page.cleanup();
      }
    }

    const reviewPages = pages.filter((page) => page.needs_review).map((page) => page.page);
    return {
      page_count: pdf.numPages,
      needs_review: reviewPages.length > 0,
      review_pages: reviewPages,
      pages,
    };
  } finally {
    await Promise.allSettled([task.destroy(), ocr?.terminate()]);
  }
}

try {
  parentPort.postMessage(await extractPdf(workerData.data, workerData.options));
} catch {
  parentPort.postMessage({ error: 'extraction_failed' });
}
