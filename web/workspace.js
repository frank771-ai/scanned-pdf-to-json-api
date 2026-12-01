import { createPreview } from './preview.js';

const element = (id) => document.getElementById(id);
const jobs = [];
const fileLimit = 10;
let config;
let sequence = 0;
let selected;
let running = false;
let loadingDemo = false;
let view = 'text';

const queue = element('queue');
const files = element('files');
const dropZone = element('drop-zone');
const status = element('queue-status');
const search = element('search');
const filter = element('filter');
const pageList = element('page-list');
const preview = createPreview({
  canvas: element('pdf-canvas'),
  viewport: element('paper-viewport'),
  stage: element('paper-stage'),
  message: element('preview-message'),
  onReady(pageCount) {
    if (!selected) return;
    selected.previewPages = pageCount;
    renderNavigation();
    renderHeader();
  },
});

const stateLabels = {
  queued: 'En cola',
  processing: 'Procesando',
  done: 'Completado',
  failed: 'Error',
};
const errors = {
  encrypted_pdf: 'El PDF está protegido con contraseña.',
  invalid_pdf: 'El archivo no contiene un PDF válido.',
  too_many_pages: 'Este PDF supera el límite de páginas.',
  extraction_timeout: 'La extracción tardó demasiado. Puedes reintentar.',
  unauthorized: 'Verifica el token en Ajustes de OCR.',
  busy: 'La API está procesando otro documento. Puedes reintentar.',
  FST_ERR_CTP_BODY_TOO_LARGE: 'El PDF supera el tamaño permitido.',
};
const numberFormat = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });

function announce(text, error = false) {
  status.textContent = text;
  status.toggleAttribute('data-error', error);
}

function fileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  const unit = bytes < 1024 * 1024 ? 1024 : 1024 * 1024;
  return numberFormat.format(bytes / unit) + (unit === 1024 ? ' KiB' : ' MiB');
}

function pageCount(job = selected) {
  return job?.result?.page_count ?? job?.previewPages ?? 0;
}

function unreviewed(job) {
  return job.result.review_pages.filter((page) => !job.reviewed.has(page));
}

function documentResult(job) {
  const reviewed = [...job.reviewed].sort((a, b) => a - b);
  return reviewed.length ? { ...job.result, reviewed_pages: reviewed } : job.result;
}

function renderQueue() {
  const focused = document.activeElement?.dataset.queueControl;
  const rows = jobs.map((job) => {
    const row = document.createElement('li');
    const choose = document.createElement('button');
    const remove = document.createElement('button');
    const name = document.createElement('strong');
    const caption = document.createElement('small');
    row.className = 'queue-row' + (selected === job ? ' selected' : '');
    choose.type = 'button';
    choose.className = 'queue-select';
    choose.dataset.state = job.state;
    choose.dataset.queueControl = 'choose-' + job.id;
    choose.setAttribute('aria-pressed', String(selected === job));
    name.textContent = job.file.name;
    name.title = job.file.name;
    caption.textContent = fileSize(job.file.size) + ' · ' + stateLabels[job.state];
    choose.append(name, caption);
    choose.addEventListener('click', () => select(job));

    remove.type = 'button';
    remove.className = 'queue-remove';
    remove.dataset.queueControl = 'remove-' + job.id;
    remove.setAttribute('aria-label', 'Quitar ' + job.file.name);
    remove.textContent = '×';
    remove.disabled = job.state === 'processing';
    remove.addEventListener('click', () => removeJob(job));
    row.append(choose, remove);
    return row;
  });
  queue.replaceChildren(...rows);
  if (focused) queue.querySelector('[data-queue-control="' + focused + '"]')?.focus();
  element('queue-count').textContent = String(jobs.length);
  element('process').disabled = running || loadingDemo || !jobs.some((job) => job.state === 'queued');
  element('demo').disabled = !config || running || loadingDemo;
  files.disabled = !config || loadingDemo || running;
}

function renderHeader() {
  element('active-title').textContent = selected ? selected.file.name : 'Selecciona un PDF';
  let info = 'La vista previa y el texto extraído aparecen aquí.';
  if (selected) {
    const labels = [fileSize(selected.file.size)];
    const total = pageCount();
    if (total) labels.push(total + (total === 1 ? ' página' : ' páginas'));
    if (selected.result) {
      labels.push(unreviewed(selected).length + ' por revisar');
      const reviewed = selected.reviewed.size;
      if (reviewed) labels.push(reviewed + (reviewed === 1 ? ' revisada' : ' revisadas'));
    }
    if (selected.error) labels.push(selected.error);
    else if (selected.state !== 'done') labels.push(stateLabels[selected.state]);
    info = labels.join(' · ');
  }
  element('active-info').textContent = info;
  const retry = element('retry');
  retry.hidden = !(selected?.result || selected?.state === 'failed');
  retry.disabled = running || loadingDemo;
  retry.textContent = selected?.state === 'failed' ? 'Reintentar' : 'Reprocesar';
  element('download-txt').disabled = !selected?.result;
  element('download-json').disabled = !selected?.result;
}

function renderNavigation() {
  const total = pageCount();
  const page = selected?.page ?? 1;
  element('page-position').textContent = total ? 'Página ' + page + ' de ' + total : 'Página —';
  element('prev-page').disabled = !total || page <= 1;
  element('next-page').disabled = !total || page >= total;
  const canZoom = Boolean(selected?.previewPages);
  element('zoom-reset').disabled = !canZoom;
  element('zoom-reset').textContent = Math.round(preview.zoom * 100) + ' %';
  element('zoom-out').disabled = !canZoom || preview.zoom <= .75;
  element('zoom-in').disabled = !canZoom || preview.zoom >= 2.5;
  element('rotate').disabled = !canZoom;
  element('paper-viewport').classList.toggle('scanning', selected?.state === 'processing');
}

function normalize(text) {
  return text.toLocaleLowerCase('es').normalize('NFD').replace(/\p{Mark}/gu, '');
}

function includedPages(job) {
  const term = normalize(search.value.trim());
  return job.result.pages.filter((page) => {
    const reviewed = job.reviewed.has(page.page);
    if (filter.value === 'review' && (!page.needs_review || reviewed)) return false;
    if (filter.value === 'reviewed' && !reviewed) return false;
    return !term || normalize(page.text).includes(term);
  });
}

function renderPageList(job, available) {
  const focused = document.activeElement?.dataset.pageNumber;
  pageList.replaceChildren(...available.map((page) => {
    const button = document.createElement('button');
    const reviewed = job.reviewed.has(page.page);
    const needsReview = page.needs_review && !reviewed;
    button.type = 'button';
    button.dataset.pageNumber = String(page.page);
    button.className = 'page-chip';
    button.classList.toggle('needs-review', needsReview);
    button.classList.toggle('reviewed', reviewed);
    button.textContent = String(page.page);
    button.setAttribute('aria-label', 'Página ' + page.page +
      (reviewed ? ', revisada' : needsReview ? ', por revisar' : ''));
    if (job.page === page.page) button.setAttribute('aria-current', 'page');
    button.addEventListener('click', () => goTo(page.page));
    return button;
  }));
  if (focused) pageList.querySelector('[data-page-number="' + focused + '"]')?.focus();
}

function renderResults() {
  const job = selected;
  const result = job?.result;
  const copy = element('copy');
  const review = element('review');
  const resultMessage = element('result-message');
  element('result-text').hidden = !result || view !== 'text';
  const json = element('result-json');
  json.hidden = !result || view !== 'json';
  if (json.hidden) json.textContent = '';
  resultMessage.hidden = Boolean(result);
  resultMessage.classList.toggle('error', Boolean(job?.error));
  const processing = job?.state === 'processing';
  resultMessage.textContent = job?.error || (processing
    ? 'Extrayendo el texto del documento…' : 'Procesa un PDF para extraer su texto.');
  element('show-text').disabled = !result;
  element('show-json').disabled = !result;
  element('show-text').setAttribute('aria-pressed', String(view === 'text'));
  element('show-json').setAttribute('aria-pressed', String(view === 'json'));
  copy.textContent = view === 'json' ? 'Copiar JSON' : 'Copiar texto';
  copy.disabled = true;
  review.hidden = true;
  if (!result) {
    pageList.replaceChildren();
    element('extracted').textContent = '';
    return;
  }
  if (view === 'json') {
    json.textContent = JSON.stringify(documentResult(job), null, 2);
    copy.disabled = false;
    return;
  }

  const available = includedPages(job);
  renderPageList(job, available);
  element('page-result').hidden = !available.length;
  element('no-matches').hidden = Boolean(available.length);
  const page = result.pages[job.page - 1];
  if (!available.length || !page) return;
  const reviewed = job.reviewed.has(page.page);
  const needsReview = page.needs_review && !reviewed;
  const method = element('method');
  method.textContent = page.method === 'text' ? 'Texto digital' :
    page.method === 'ocr' ? 'OCR' : 'Sin extracción';
  method.toggleAttribute('data-review', needsReview);
  element('text-title').textContent = 'Página ' + page.page;
  element('confidence').hidden = page.confidence == null;
  element('confidence-value').textContent = page.confidence == null ? '' : page.confidence + ' %';
  element('confidence-bar').value = page.confidence ?? 0;
  element('extracted').textContent = page.text || 'Sin texto detectado.';
  const note = element('review-note');
  note.hidden = !page.needs_review;
  note.textContent = reviewed ? 'Página revisada manualmente.' : page.review_reasons.includes('no_text')
    ? 'Por revisar · No se detectó texto.' : 'Por revisar · La confianza está por debajo del límite.';
  copy.disabled = !page.text;
  review.hidden = !page.needs_review;
  review.textContent = reviewed ? 'Deshacer revisión' : 'Marcar revisada';
}

function render() {
  renderQueue();
  renderHeader();
  renderNavigation();
  renderResults();
}

function select(job) {
  if (selected === job) return;
  selected = job;
  search.value = '';
  filter.value = 'all';
  view = 'text';
  element('copy-status').textContent = '';
  void preview.open(job?.file, job?.page ?? 1);
  render();
}

function removeJob(job) {
  if (job.state === 'processing') return;
  jobs.splice(jobs.indexOf(job), 1);
  if (selected === job) select(jobs[0]);
  else renderQueue();
  if (document.activeElement === document.body) {
    (queue.querySelector('.selected .queue-select') ?? files).focus();
  }
  announce('Documento quitado de la cola.');
}

function addFiles(incoming) {
  if (!config) return [];
  const added = [];
  const rejected = [];
  for (const file of incoming) {
    if (jobs.length >= fileLimit) {
      rejected.push('La cola admite hasta ' + fileLimit + ' PDFs.');
      break;
    }
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      rejected.push('Elige archivos PDF.');
      continue;
    }
    if (file.size > config.maxUploadBytes) {
      rejected.push(file.name + ' supera el tamaño máximo.');
      continue;
    }
    if (jobs.some((job) => job.file.name === file.name && job.file.size === file.size &&
        job.file.lastModified === file.lastModified)) {
      rejected.push(file.name + ' ya está en la cola.');
      continue;
    }
    const job = { id: ++sequence, file, state: 'queued', page: 1, previewPages: 0, reviewed: new Set() };
    jobs.push(job);
    added.push(job);
  }
  if (added.length && !selected) select(added[0]);
  else renderQueue();
  announce([
    added.length ? added.length + (added.length === 1 ? ' PDF en cola.' : ' PDFs en cola.') : '',
    ...new Set(rejected),
  ].filter(Boolean).join(' '), Boolean(rejected.length));
  return added;
}

function goTo(number) {
  if (!selected || number < 1 || number > pageCount()) return;
  selected.page = number;
  element('copy-status').textContent = '';
  preview.showPage(number);
  renderNavigation();
  renderResults();
}

function applyFilter() {
  if (!selected?.result) return;
  const pages = includedPages(selected);
  if (pages.length && !pages.some((page) => page.page === selected.page)) goTo(pages[0].page);
  else renderResults();
}

async function processDocuments(documents) {
  if (running || !documents.length) return;
  const tokenInput = element('token');
  const token = tokenInput.value.trim();
  if (config.tokenRequired && !token) {
    announce('Introduce el token en Ajustes de OCR para continuar.', true);
    tokenInput.focus();
    return;
  }
  running = true;
  const options = new URLSearchParams({
    ocr: element('mode').value,
    lang: element('language').value,
    min_confidence: element('threshold').value,
  });
  const headers = { 'Content-Type': 'application/pdf' };
  if (config.tokenRequired && token) headers.Authorization = 'Bearer ' + token;
  let completed = 0;
  let failed = 0;
  try {
    for (const job of documents) {
      if (!jobs.includes(job)) continue;
      job.state = 'processing';
      job.error = '';
      render();
      announce('Procesando ' + job.file.name + '…');
      try {
        const response = await fetch('/v1/extract?' + options, { method: 'POST', headers, body: job.file });
        const data = await response.json();
        if (!response.ok) throw new Error(errors[data.error] || errors[data.code] || 'No se pudo extraer el texto.');
        job.result = data;
        job.page = Math.min(job.page, data.page_count);
        job.reviewed.clear();
        job.state = 'done';
        completed++;
        if (selected === job) preview.showPage(job.page);
      } catch (error) {
        job.state = 'failed';
        job.error = error.message;
        failed++;
      }
      render();
    }
  } finally {
    running = false;
    render();
    announce(completed + (completed === 1 ? ' documento procesado.' : ' documentos procesados.') +
      (failed ? ' ' + failed + (failed === 1 ? ' con error.' : ' con errores.') : ''), Boolean(failed));
  }
}

function download(extension) {
  const job = selected;
  if (!job?.result) return;
  const json = extension === 'json';
  const content = json ? JSON.stringify(documentResult(job), null, 2) :
    job.result.pages.map((page) => 'Página ' + page.page + '\n\n' + page.text).join('\n\n\f\n\n');
  const url = URL.createObjectURL(new Blob([content + '\n'], {
    type: json ? 'application/json' : 'text/plain;charset=utf-8',
  }));
  const link = document.createElement('a');
  link.href = url;
  link.download = job.file.name.replace(/\.pdf$/i, '') + '.' + extension;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

files.addEventListener('change', () => {
  addFiles(files.files);
  files.value = '';
});
for (const eventName of ['dragenter', 'dragover', 'dragleave', 'drop']) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    if (eventName === 'dragleave' && dropZone.contains(event.relatedTarget)) return;
    const over = !running && !loadingDemo && (eventName === 'dragenter' || eventName === 'dragover');
    dropZone.classList.toggle('dragging', over);
    if (eventName === 'drop' && !running && !loadingDemo) addFiles(event.dataTransfer.files);
  });
}
element('demo').addEventListener('click', async () => {
  let demo = jobs.find((job) => job.example);
  if (!demo) {
    loadingDemo = true;
    renderQueue();
    try {
      const response = await fetch('/workspace/example.pdf');
      if (!response.ok) throw new Error('No se pudo cargar el PDF de ejemplo.');
      const file = new File([await response.blob()], 'Factura de ejemplo.pdf', {
        type: 'application/pdf', lastModified: 0,
      });
      [demo] = addFiles([file]);
      if (demo) demo.example = true;
    } catch (error) {
      announce(error.message, true);
    } finally {
      loadingDemo = false;
      renderQueue();
    }
  }
  if (!demo) return;
  select(demo);
  if (demo.state !== 'done') await processDocuments([demo]);
});

element('process').addEventListener('click', () => processDocuments(jobs.filter((job) => job.state === 'queued')));
element('retry').addEventListener('click', () => selected && processDocuments([selected]));
element('threshold').addEventListener('input', (event) => {
  element('threshold-value').value = event.target.value + ' %';
});
element('prev-page').addEventListener('click', () => goTo(selected.page - 1));
element('next-page').addEventListener('click', () => goTo(selected.page + 1));
element('zoom-out').addEventListener('click', () => { preview.setZoom(preview.zoom - .25); renderNavigation(); });
element('zoom-in').addEventListener('click', () => { preview.setZoom(preview.zoom + .25); renderNavigation(); });
element('zoom-reset').addEventListener('click', () => { preview.setZoom(1); renderNavigation(); });
element('rotate').addEventListener('click', () => preview.rotate());
search.addEventListener('input', applyFilter);
filter.addEventListener('change', applyFilter);
for (const format of ['text', 'json']) {
  element('show-' + format).addEventListener('click', () => {
    view = format;
    element('copy-status').textContent = '';
    renderResults();
  });
}
element('copy').addEventListener('click', async () => {
  const job = selected;
  const format = view;
  const page = job.page;
  const content = format === 'json' ? JSON.stringify(documentResult(job), null, 2) : job.result.pages[page - 1].text;
  try {
    await navigator.clipboard.writeText(content);
    if (job === selected && format === view && page === job.page) {
      element('copy-status').textContent = format === 'json' ? 'JSON copiado.' : 'Texto copiado.';
    }
  } catch {
    if (job === selected) element('copy-status').textContent = 'No se pudo copiar.';
  }
});
element('review').addEventListener('click', () => {
  const { page, reviewed } = selected;
  if (reviewed.has(page)) reviewed.delete(page);
  else reviewed.add(page);
  renderHeader();
  applyFilter();
  if (element('review').hidden) filter.focus();
});
element('download-txt').addEventListener('click', () => download('txt'));
element('download-json').addEventListener('click', () => download('json'));

render();
try {
  const response = await fetch('/workspace/config');
  if (!response.ok) throw new Error();
  config = await response.json();
  element('token-setting').hidden = !config.tokenRequired;
  element('file-limits').textContent = fileSize(config.maxUploadBytes) + ' y ' + config.maxPages + ' páginas por PDF';
  renderQueue();
} catch {
  announce('No se pudo conectar a la API. Recarga la página.', true);
}
