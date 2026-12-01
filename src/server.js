import { timingSafeEqual } from 'node:crypto';
import { copyFile, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import Fastify from 'fastify';
import { maxPages, maxUploadBytes } from './limits.js';
import { registerWorkspace } from './workspace.js';

const require = createRequire(import.meta.url);
const bundledModels = ['eng', 'spa'];
const querySchema = {
  type: 'object',
  properties: {
    ocr: { type: 'string', enum: ['auto', 'hybrid', 'force', 'off'], default: 'auto' },
    lang: { type: 'string', enum: ['eng', 'spa', 'eng+spa'], default: 'eng+spa' },
    min_confidence: { type: 'integer', minimum: 0, maximum: 100, default: 75 },
    page: { type: 'integer', minimum: 1 },
  },
};

const extractionErrors = {
  encrypted_pdf: [422, 'Password-protected PDFs cannot be processed.'],
  invalid_pdf: [422, 'The request must contain a valid PDF.'],
  too_many_pages: [422, 'PDFs must have at most ' + maxPages + ' pages.'],
  page_out_of_range: [422, 'The requested page is outside this PDF.'],
  extraction_failed: [422, 'Could not extract text from this PDF.'],
  extraction_timeout: [504, 'Extraction exceeded its time limit.'],
  extraction_cancelled: [499, 'The client closed the extraction request.'],
};

async function runExtraction(data, options, modelsPath, signal, onProgress) {
  const worker = new Worker(new URL('./extract-worker.js', import.meta.url), {
    workerData: { data, options, modelsPath },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 256 },
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let timeout;
  let abort;
  try {
    return await new Promise((resolve) => {
      function resetTimeout() {
        clearTimeout(timeout);
        timeout = setTimeout(() => resolve({ error: 'extraction_timeout' }), 90_000);
      }
      abort = () => resolve({ error: 'extraction_cancelled' });
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      resetTimeout();
      worker.on('message', (message) => {
        if (!message.progress) return resolve(message);
        resetTimeout();
        if (!signal.aborted) onProgress?.(message.progress);
      });
      worker.once('error', () => resolve({ error: 'extraction_failed' }));
      worker.once('exit', () => resolve({ error: 'extraction_failed' }));
    });
  } finally {
    clearTimeout(timeout);
    if (abort) signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}

export function buildServer({ apiKey = process.env.OCR_API_KEY ?? '' } = {}) {
  const app = Fastify({ bodyLimit: maxUploadBytes, requestTimeout: 30_000 });
  const expectedToken = apiKey ? Buffer.from('Bearer ' + apiKey) : null;
  let modelsPath;
  let processing = false;

  app.addHook('onReady', async () => {
    modelsPath = await mkdtemp(join(tmpdir(), 'pdf-ocr-models-'));
    for (const lang of bundledModels) {
      const filename = lang + '.traineddata.gz';
      const model = require.resolve('@tesseract.js-data/' + lang + '/4.0.0_best_int/' + filename);
      await copyFile(model, join(modelsPath, filename));
    }
  });
  app.addHook('onClose', async () => {
    if (!modelsPath) return;
    for (const lang of bundledModels) {
      await rm(join(modelsPath, lang + '.traineddata.gz'), { force: true });
    }
    await rmdir(modelsPath);
  });
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.addContentTypeParser(
    ['application/pdf', 'application/octet-stream'],
    { parseAs: 'buffer' },
    (_request, body, done) => done(null, body),
  );

  app.get('/health', async () => ({ status: 'ok' }));
  registerWorkspace(app, { maxUploadBytes, maxPages, tokenRequired: Boolean(expectedToken) });
  app.post('/v1/extract', {
    schema: { querystring: querySchema },
    onRequest: async (request, reply) => {
      if (!expectedToken) return;
      const supplied = Buffer.from(request.headers.authorization ?? '');
      if (supplied.length !== expectedToken.length || !timingSafeEqual(supplied, expectedToken)) {
        return reply.header('WWW-Authenticate', 'Bearer').code(401).send({
          error: 'unauthorized',
          message: 'A valid bearer token is required.',
        });
      }
    },
  }, async (request, reply) => {
    const { body, query } = request;
    if (!Buffer.isBuffer(body) || !body.subarray(0, 1024).includes('%PDF-')) {
      return reply.code(422).send({ error: 'invalid_pdf', message: extractionErrors.invalid_pdf[1] });
    }
    if (processing) {
      return reply.header('Retry-After', '5').code(429).send({
        error: 'busy',
        message: 'This instance is processing another document.',
      });
    }

    processing = true;
    const controller = new AbortController();
    const disconnect = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.once('close', disconnect);
    async function extract(onProgress) {
      try {
        return await runExtraction(body, query, modelsPath, controller.signal, onProgress);
      } catch {
        return { error: 'extraction_failed' };
      } finally {
        reply.raw.removeListener('close', disconnect);
        processing = false;
      }
    }

    if (request.headers.accept?.includes('application/x-ndjson')) {
      const stream = new PassThrough();
      reply.header('X-Accel-Buffering', 'no').type('application/x-ndjson; charset=utf-8').send(stream);
      const line = (event) => JSON.stringify(event) + '\n';
      void extract((progress) => stream.write(line({ type: 'progress', ...progress }))).then((result) => {
        if (controller.signal.aborted) return stream.destroy();
        const event = result.error
          ? { type: 'error', error: result.error, message: extractionErrors[result.error][1] }
          : { type: 'result', result };
        stream.end(line(event));
      });
      return reply;
    }

    const result = await extract();
    if (controller.signal.aborted) return reply;
    if (result.error) {
      const [status, message] = extractionErrors[result.error];
      return reply.code(status).send({ error: result.error, message });
    }
    return result;
  });
  return app;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const app = buildServer();
  const address = await app.listen({
    host: process.env.HOST ?? '127.0.0.1',
    port: Number(process.env.PORT ?? 8080),
  });
  process.once('SIGINT', () => app.close());
  process.once('SIGTERM', () => app.close());
  console.log('Scanned PDF to JSON API listening at ' + address);
}
