import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { buildServer } from '../src/server.js';

const sample = await readFile(new URL('../examples/mixed.pdf', import.meta.url));

function setup(context, options) {
  const app = buildServer({ apiKey: '', ...options });
  context.after(() => app.close());
  return app;
}

function extract(app, { query = '', body = sample, headers = {} } = {}) {
  return app.inject({
    method: 'POST',
    url: '/v1/extract' + query,
    headers: { 'content-type': 'application/pdf', ...headers },
    payload: body,
  });
}

test('extracts a real mixed PDF, preserves page order, and flags the blank page', async (context) => {
  const app = setup(context);
  const response = await extract(app);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers['cache-control'], 'no-store');
  const result = response.json();
  assert.equal(result.page_count, 3);
  assert.equal(result.needs_review, true);
  assert.deepEqual(result.review_pages, [3]);
  assert.deepEqual(result.pages[0], {
    page: 1, method: 'text', text: 'Invoice 1042 - digital page',
    confidence: null, needs_review: false, review_reasons: [],
  });
  assert.equal(result.pages[1].method, 'ocr');
  assert.match(result.pages[1].text, /Descripción: cuaderno/);
  assert.match(result.pages[1].text, /42\.00 USD/);
  assert.ok(result.pages[1].confidence >= 75 && result.pages[1].confidence <= 100);
  assert.deepEqual(result.pages[2], {
    page: 3, method: 'ocr', text: '', confidence: null,
    needs_review: true, review_reasons: ['no_text'],
  });
});

test('can skip OCR and accepts an n8n binary upload with a generic MIME type', async (context) => {
  const app = setup(context);
  const response = await extract(app, {
    query: '?ocr=off', headers: { 'content-type': 'application/octet-stream' },
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().review_pages, [2, 3]);
  assert.deepEqual(response.json().pages.map((page) => page.method), ['text', 'none', 'none']);
});

test('can force OCR and route pages with confidence below the chosen threshold', async (context) => {
  const app = setup(context);
  const response = await extract(app, { query: '?ocr=force&min_confidence=100&lang=spa' });
  assert.equal(response.statusCode, 200, response.body);
  const { pages, review_pages } = response.json();
  assert.deepEqual(pages.map((page) => page.method), ['ocr', 'ocr', 'ocr']);
  assert.match(pages[0].text, /Invoice 1042/);
  const subThreshold = pages.filter((page) => page.text && page.confidence < 100);
  assert.ok(subThreshold.length > 0);
  for (const page of subThreshold) {
    assert.ok(review_pages.includes(page.page));
    assert.deepEqual(page.review_reasons, ['low_ocr_confidence']);
  }
});

test('rejects unsupported options, non-PDF data, and corrupt PDFs', async (context) => {
  const app = setup(context);
  assert.equal((await extract(app, { query: '?lang=unknown' })).statusCode, 400);
  assert.equal((await extract(app, { query: '?min_confidence=101' })).statusCode, 400);
  for (const body of ['not a PDF', '%PDF-1.7\nbroken']) {
    const response = await extract(app, { body });
    assert.equal(response.statusCode, 422);
    assert.equal(response.json().error, 'invalid_pdf');
  }
});

test('can extract one PDF page and keeps its original number and document size', async (context) => {
  const app = setup(context);
  const response = await extract(app, { query: '?page=2&ocr=force&lang=spa' });
  assert.equal(response.statusCode, 200, response.body);
  const { page_count, pages, review_pages } = response.json();
  assert.equal(page_count, 3);
  assert.deepEqual(pages.map((page) => page.page), [2]);
  assert.equal(pages[0].method, 'ocr');
  assert.match(pages[0].text, /Descripción: cuaderno/);
  assert.deepEqual(review_pages, []);

  const missing = await extract(app, { query: '?page=4' });
  assert.equal(missing.statusCode, 422);
  assert.equal(missing.json().error, 'page_out_of_range');
  assert.equal((await extract(app, { query: '?page=0' })).statusCode, 400);
});

test('enforces both the upload and page limits', async (context) => {
  const app = setup(context);
  const oversized = await extract(app, { body: Buffer.alloc(10 * 1024 * 1024 + 1) });
  assert.equal(oversized.statusCode, 413);
  const pdf = await PDFDocument.create();
  for (let page = 0; page < 21; page++) pdf.addPage();
  const tooMany = await extract(app, { body: Buffer.from(await pdf.save()) });
  assert.equal(tooMany.statusCode, 422);
  assert.equal(tooMany.json().error, 'too_many_pages');
});

test('honors an optional bearer token without restricting health checks', async (context) => {
  const app = setup(context, { apiKey: 'example-test-token' });
  assert.equal((await app.inject('/health')).statusCode, 200);
  assert.equal((await extract(app)).statusCode, 401);
  assert.equal((await extract(app, {
    headers: { authorization: 'Bearer example-test-wrong' },
  })).statusCode, 401);
  assert.equal((await extract(app, {
    query: '?ocr=off', headers: { authorization: 'Bearer example-test-token' },
  })).statusCode, 200);
});

test('serves the offline workspace and its own example without revealing the API key', async (context) => {
  const app = setup(context, { apiKey: 'example-test-token' });
  const workspace = await app.inject('/');
  assert.equal(workspace.statusCode, 200);
  assert.match(workspace.headers['content-type'], /text\/html/);
  assert.match(workspace.headers['content-security-policy'], /default-src 'self'/);
  assert.match(workspace.body, /Probar PDF de ejemplo/);
  const config = (await app.inject('/workspace/config')).json();
  assert.deepEqual(config, { maxUploadBytes: 10 * 1024 * 1024, maxPages: 20, tokenRequired: true });
  const pdf = await app.inject('/workspace/example.pdf');
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.deepEqual(pdf.rawPayload, sample);
  const worker = await app.inject('/pdfjs/pdf.worker.min.mjs');
  assert.equal(worker.statusCode, 200);
  assert.match(worker.headers['content-type'], /text\/javascript/);
});
