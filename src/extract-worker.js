import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { maxPages } from './limits.js';
import { collectImageRegions, readTaggedTables } from './pdf-layout.js';

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'));
const maxPageSide = 2400;
function resourceDirectory(name) {
  return join(pdfjsRoot, name).split(sep).join('/') + '/';
}

function readTextLayer(items) {
  return items.map((item) => {
    if (!('str' in item)) return '';
    return item.str + (item.hasEOL ? '\n' : '');
  }).join('').trim();
}

async function recognizePage(page, ocr, region, segmentation, minConfidence) {
  const size = page.getViewport({ scale: 1 });
  const source = region ?? size;
  const scale = Math.min(region ? 4 : 2.5, maxPageSide / Math.max(source.width, source.height));
  const viewport = page.getViewport({
    scale,
    offsetX: -(region?.left ?? 0) * scale,
    offsetY: -(region?.top ?? 0) * scale,
  });
  const canvas = createCanvas(
    Math.max(1, Math.ceil(source.width * scale)),
    Math.max(1, Math.ceil(source.height * scale)),
  );
  try {
    await page.render({ canvas, viewport, background: '#ffffff' }).promise;
    const pixels = canvas.toBuffer('image/png');
    async function read(mode) {
      const { data } = await ocr.recognize(pixels, { tessedit_pageseg_mode: mode });
      const text = data.text.trim();
      return { text, confidence: text ? data.confidence : null };
    }
    const primary = await read(segmentation);
    if (region && (primary.confidence ?? 0) < minConfidence) {
      try {
        const alternate = await read(PSM.AUTO);
        if (alternate.confidence > (primary.confidence ?? 0) &&
          alternate.text.length >= primary.text.length * .85) return alternate;
      } catch {
        // The first reading is still available for manual review.
      }
    }
    return primary;
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}

async function readPage(page, number, options, getOcr) {
  const hybrid = options.ocr === 'hybrid';
  const { items } = options.ocr === 'force'
    ? { items: [] } : await page.getTextContent({ includeMarkedContent: hybrid });
  let text = readTextLayer(items);
  let method = text ? 'text' : 'none';
  let confidence = null;
  const reviewReasons = [];
  const additional = {};
  if (hybrid && text) {
    let supplementalFailure = false;
    try {
      const tables = readTaggedTables(await page.getStructTree(), items);
      if (tables.length) additional.tables = tables;
    } catch {
      supplementalFailure = true;
    }
    try {
      const regions = collectImageRegions(await page.getOperatorList(), page.getViewport({ scale: 1 }));
      if (regions.length) {
        const ocr = await getOcr();
        const imageText = [];
        for (const region of regions) {
          try {
            imageText.push(await recognizePage(page, ocr, region, PSM.SPARSE_TEXT, options.min_confidence));
          } catch {
            supplementalFailure = true;
          }
        }
        if (imageText.length) {
          additional.image_text = imageText;
          reviewReasons.push('image_text_unverified');
        }
      }
    } catch {
      supplementalFailure = true;
    }
    if (supplementalFailure) reviewReasons.push('supplemental_extraction_failed');
  }
  if (!text && options.ocr !== 'off') {
    ({ text, confidence } = await recognizePage(
      page, await getOcr(), null, hybrid ? PSM.AUTO : PSM.SINGLE_BLOCK,
    ));
    method = 'ocr';
  }
  if (!text) reviewReasons.push('no_text');
  if (confidence !== null && confidence < options.min_confidence) reviewReasons.push('low_ocr_confidence');
  if (hybrid && text.includes('\ufffd')) reviewReasons.push('invalid_text_characters');
  return {
    page: number, method, text, confidence,
    needs_review: reviewReasons.length > 0,
    review_reasons: reviewReasons,
    ...additional,
  };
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
  function getOcr() {
    ocr ??= createWorker(options.lang, OEM.LSTM_ONLY, {
      langPath: workerData.modelsPath,
      cacheMethod: 'none',
    });
    return ocr;
  }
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
    const total = lastPage - firstPage + 1;
    parentPort.postMessage({ progress: { page: firstPage, completed: 0, total } });
    for (let number = firstPage; number <= lastPage; number++) {
      let page;
      try {
        page = await pdf.getPage(number);
        pages.push(await readPage(page, number, options, getOcr));
      } catch {
        pages.push({ page: number, method: 'none', text: '', confidence: null, needs_review: true,
          review_reasons: ['extraction_failed'] });
      } finally {
        page?.cleanup();
      }
      parentPort.postMessage({ progress: { page: number, completed: pages.length, total } });
    }

    const reviewPages = pages.filter((page) => page.needs_review).map((page) => page.page);
    return {
      page_count: pdf.numPages,
      needs_review: reviewPages.length > 0,
      review_pages: reviewPages,
      pages,
    };
  } finally {
    await Promise.allSettled([task.destroy(), ocr?.then((worker) => worker.terminate())]);
  }
}

try {
  parentPort.postMessage(await extractPdf(workerData.data, workerData.options));
} catch {
  parentPort.postMessage({ error: 'extraction_failed' });
}
