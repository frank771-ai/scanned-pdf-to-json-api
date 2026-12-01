import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'));
const web = new URL('../web/', import.meta.url);
const example = new URL('../examples/mixed.pdf', import.meta.url);
const javascript = 'text/javascript; charset=utf-8';
const binaries = {
  cmaps: { '.bcmap': 'application/octet-stream' },
  iccs: { '.icc': 'application/octet-stream' },
  standard_fonts: { '.pfb': 'application/octet-stream', '.ttf': 'font/ttf' },
  wasm: { '.wasm': 'application/wasm', '.js': javascript },
};

async function sendFile(reply, path, type) {
  try {
    return reply.type(type).send(await readFile(path));
  } catch (error) {
    if (error.code === 'ENOENT') return reply.callNotFound();
    throw error;
  }
}

export function registerWorkspace(app, config) {
  app.get('/', async (_request, reply) => {
    reply.header('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "worker-src 'self' blob:",
      "font-src 'self' blob: data:",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "object-src 'none'",
    ].join('; '));
    reply.header('X-Content-Type-Options', 'nosniff');
    return sendFile(reply, new URL('index.html', web), 'text/html; charset=utf-8');
  });

  for (const [name, type] of [
    ['workspace.css', 'text/css; charset=utf-8'],
    ['workspace.js', javascript],
    ['preview.js', javascript],
    ['appearance.js', javascript],
  ]) {
    app.get('/workspace/' + name, async (_request, reply) => {
      return sendFile(reply, new URL(name, web), type);
    });
  }

  app.get('/workspace/config', async () => config);
  app.get('/workspace/example.pdf', async (_request, reply) => {
    return sendFile(reply, example, 'application/pdf');
  });

  for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    app.get('/pdfjs/' + name, async (_request, reply) => {
      return sendFile(reply, join(pdfjsRoot, 'build', name), javascript);
    });
  }

  for (const [directory, types] of Object.entries(binaries)) {
    app.get('/pdfjs/' + directory + '/:name', async (request, reply) => {
      const name = request.params.name;
      const extension = name.slice(name.lastIndexOf('.'));
      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(name) || !Object.hasOwn(types, extension)) {
        return reply.callNotFound();
      }
      return sendFile(reply, join(pdfjsRoot, directory, name), types[extension]);
    });
  }
}
