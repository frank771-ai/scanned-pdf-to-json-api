import { createPreview } from './preview.js';
import './appearance.js';

const element = (id) => document.getElementById(id);
const jobs = [];
const fileLimit = 10;
let config;
let sequence = 0;
let selected;
let running = false;
let extractionController;
let loadingDemo = false;
let view = 'text';
let dragDepth = 0;

const queue = element('queue');
const files = element('files');
const dropOverlay = element('drop-overlay');
const status = element('queue-status');
const settings = element('settings');
const exportMenu = element('export-menu');
const jobProgress = element('job-progress');
const progressBar = element('progress-bar');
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
  page_out_of_range: 'Esta página no está en el documento.',
  extraction_timeout: 'La extracción tardó demasiado. Puedes reintentar.',
  extraction_failed: 'No se pudo leer esta página. Puedes volver a intentarlo.',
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
  const pending = jobs.filter((job) => job.state === 'queued').length;
  element('process').textContent = pending > 1 ? 'Extraer ' + pending + ' PDFs' : 'Extraer texto';
  element('process').disabled = running || loadingDemo || !pending;
  element('demo').disabled = !config || running || loadingDemo;
  files.disabled = !config || loadingDemo || running;
  for (const id of ['language', 'mode', 'threshold', 'token']) element(id).disabled = running;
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
  retry.textContent = selected?.state === 'failed' ? 'Reintentar documento' : 'Volver a extraer';
  exportMenu.hidden = !selected?.result;
  if (exportMenu.hidden) exportMenu.open = false;
  element('export-actions').hidden = retry.hidden && exportMenu.hidden;
  element('download-batch').hidden = jobs.filter((job) => job.result).length < 2;
}

function renderNavigation() {
  const total = pageCount();
  const page = selected?.page ?? 1;
  element('page-position').textContent = total ? 'Página ' + page + ' de ' + total : 'Página —';
  element('prev-page').disabled = !total || page <= 1;
  element('next-page').disabled = !total || page >= total;
  element('jump-page').hidden = total < 2;
  const input = element('page-input');
  input.max = total || 1;
  input.value = page;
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

function pageText(page) {
  const images = (page.image_text ?? []).map((image) => image.text).filter(Boolean);
  return [page.text, ...images.map((text) => ['Texto en imagen', text].join('\n'))].filter(Boolean).join('\n\n');
}

function includedPages(job) {
  const term = normalize(search.value.trim());
  return job.result.pages.filter((page) => {
    const reviewed = job.reviewed.has(page.page);
    if (filter.value === 'review' && (!page.needs_review || reviewed)) return false;
    if (filter.value === 'reviewed' && !reviewed) return false;
    return !term || normalize(pageText(page)).includes(term);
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

function renderSupplement(job, page) {
  const panel = element('page-supplement');
  const content = element('supplement-content');
  const images = page?.image_text ?? [];
  const tables = page?.tables ?? [];
  panel.hidden = !images.length && !tables.length;
  const key = page ? job.id + '-' + page.page : '';
  if (panel.dataset.page !== key) panel.open = false;
  panel.dataset.page = key;
  content.replaceChildren();
  element('supplement-title').textContent = [
    images.length && (images.length === 1 ? '1 imagen con OCR' : images.length + ' imágenes con OCR'),
    tables.length && (tables.length === 1 ? '1 tabla estructurada' : tables.length + ' tablas estructuradas'),
  ].filter(Boolean).join(' · ');
  for (const [index, region] of images.entries()) {
    const heading = document.createElement('h4');
    heading.textContent = 'Imagen ' + (index + 1) + (region.confidence == null ? '' : ' · ' + region.confidence + ' %');
    const text = document.createElement('pre');
    text.textContent = region.text || 'No se detectó texto en la imagen.';
    content.append(heading, text);
  }
  for (const [index, data] of tables.entries()) {
    const table = document.createElement('table');
    table.setAttribute('aria-label', 'Tabla extraída ' + (index + 1));
    const body = table.createTBody();
    for (const cells of data.rows) {
      const row = body.insertRow();
      for (const value of cells) row.insertCell().textContent = value;
    }
    content.append(table);
  }
}

function reviewMessage(page, reviewed) {
  if (reviewed) return 'Página revisada manualmente.';
  const reason = {
    extraction_failed: errors.extraction_failed,
    supplemental_extraction_failed: 'No se pudieron extraer todos los datos adicionales.',
    no_text: 'No se detectó texto.',
    invalid_text_characters: 'Se detectaron caracteres ilegibles en la capa digital.',
    image_text_unverified: 'Comprueba los rótulos, las cifras y las cotas de las imágenes en el original.',
    low_ocr_confidence: 'La confianza del OCR está por debajo del umbral.',
  };
  return page.review_reasons.map((code) => reason[code]).filter(Boolean).join(' ');
}

function renderResults() {
  const job = selected;
  const result = job?.result;
  const copy = element('copy');
  const reocr = element('reocr');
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
  reocr.hidden = true;
  review.hidden = true;
  if (!result) {
    pageList.replaceChildren();
    element('extracted').textContent = '';
    renderSupplement(job);
    return;
  }
  if (view === 'json') {
    json.textContent = JSON.stringify(documentResult(job), null, 2);
    copy.disabled = false;
    return;
  }

  const available = includedPages(job);
  const pending = unreviewed(job);
  element('review-strip').hidden = !pending.length;
  element('review-count').textContent = pending.length +
    (pending.length === 1 ? ' página por revisar' : ' páginas por revisar');
  element('next-review').disabled = pending.length === 1 && pending[0] === job.page;
  renderPageList(job, available);
  element('page-result').hidden = !available.length;
  element('no-matches').hidden = Boolean(available.length);
  const page = result.pages[job.page - 1];
  renderSupplement(job, available.length ? page : undefined);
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
  note.textContent = reviewMessage(page, reviewed);
  copy.disabled = !pageText(page);
  reocr.hidden = false;
  reocr.disabled = running;
  reocr.textContent = page.image_text?.length ? 'Releer imágenes' : 'Releer con OCR';
  review.hidden = !page.needs_review;
  review.disabled = processing;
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
  exportMenu.open = false;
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
  else {
    renderQueue();
    renderHeader();
  }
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
  if (!selected || !Number.isInteger(number) || number < 1 || number > pageCount()) return;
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

function replacePage(job, page) {
  const pages = job.result.pages.map((previous) => previous.page === page.page ? page : previous);
  const reviewPages = pages.filter((item) => item.needs_review).map((item) => item.page);
  job.result = { ...job.result, pages, review_pages: reviewPages, needs_review: reviewPages.length > 0 };
  job.reviewed.delete(page.page);
}

function updateProgress(progress) {
  const label = element('progress-label');
  if (!progress) {
    label.textContent = 'Abriendo PDF…';
    progressBar.removeAttribute('value');
    return;
  }
  progressBar.max = progress.total;
  progressBar.value = progress.completed;
  label.textContent = progress.completed + ' de ' + progress.total +
    (progress.total === 1 ? ' página lista' : ' páginas listas');
}

async function readExtraction(response) {
  if (!response.ok) {
    const error = await response.json();
    throw new Error(errors[error.error] || errors[error.code] || 'No se pudo extraer el texto.');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('La conexión terminó antes de que llegara el resultado.');
      buffer += chunk.value;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === 'progress') updateProgress(event);
        if (event.type === 'result') return event.result;
        if (event.type === 'error') {
          throw new Error(errors[event.error] || 'No se pudo extraer el texto.');
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function processDocuments(documents, page) {
  if (running || !documents.length) return;
  const tokenInput = element('token');
  const token = tokenInput.value.trim();
  if (config.tokenRequired && !token) {
    announce('Introduce el token en Ajustes de OCR para continuar.', true);
    settings.open = true;
    tokenInput.focus();
    return;
  }
  running = true;
  const controller = new AbortController();
  extractionController = controller;
  jobProgress.hidden = false;
  element('stop').disabled = false;
  const previousPage = page && documents[0].result.pages[page - 1];
  const hybridRetry = previousPage?.image_text?.length ||
    previousPage?.review_reasons.includes('supplemental_extraction_failed');
  const options = new URLSearchParams({
    ocr: page ? (hybridRetry ? 'hybrid' : 'force') : element('mode').value,
    lang: element('language').value,
    min_confidence: element('threshold').value,
  });
  if (page) options.set('page', String(page));
  const headers = { 'Content-Type': 'application/pdf', Accept: 'application/x-ndjson' };
  if (config.tokenRequired && token) headers.Authorization = 'Bearer ' + token;
  let completed = 0;
  let failed = 0;
  try {
    for (const [index, job] of documents.entries()) {
      if (!jobs.includes(job)) continue;
      job.state = 'processing';
      job.error = '';
      updateProgress();
      render();
      const position = documents.length > 1 ? (index + 1) + ' de ' + documents.length + ' · ' : '';
      announce(page ? 'Releyendo la página ' + page + '…' : position + 'Extrayendo ' + job.file.name + '…');
      try {
        const response = await fetch('/v1/extract?' + options, {
          method: 'POST', headers, body: job.file, signal: controller.signal,
        });
        const data = await readExtraction(response);
        if (page) {
          if (!data.pages[0] || data.pages[0].review_reasons.includes('extraction_failed')) {
            throw new Error(errors.extraction_failed);
          }
          if (hybridRetry && data.pages[0].review_reasons.includes('supplemental_extraction_failed')) {
            throw new Error('No se pudieron releer todas las imágenes.');
          }
          replacePage(job, data.pages[0]);
        } else {
          job.result = data;
          job.page = Math.min(job.page, data.page_count);
          job.reviewed.clear();
        }
        job.state = 'done';
        completed++;
        if (selected === job) preview.showPage(job.page);
      } catch (error) {
        if (controller.signal.aborted) {
          job.state = job.result ? 'done' : 'queued';
          break;
        }
        job.state = 'failed';
        job.error = error.message;
        failed++;
      }
      render();
    }
  } finally {
    running = false;
    extractionController = undefined;
    jobProgress.hidden = true;
    render();
    if (controller.signal.aborted) {
      announce('Extracción detenida.');
    } else if (page) {
      announce(failed ? 'No se pudo releer la página ' + page + '.' : 'Página ' + page + ' actualizada.', Boolean(failed));
    } else announce(completed + (completed === 1 ? ' documento procesado.' : ' documentos procesados.') +
      (failed ? ' ' + failed + (failed === 1 ? ' con error.' : ' con errores.') : ''), Boolean(failed));
  }
}

function downloadFile(name, type, content) {
  const url = URL.createObjectURL(new Blob([content + '\n'], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  exportMenu.open = false;
  exportMenu.querySelector('summary').focus();
}

function downloadDocument(extension) {
  const job = selected;
  if (!job?.result) return;
  const name = job.file.name.replace(/\.pdf$/i, '') + '.' + extension;
  if (extension === 'json') {
    downloadFile(name, 'application/json', JSON.stringify(documentResult(job), null, 2));
    return;
  }
  const text = job.result.pages.map((page) => 'Página ' + page.page + '\n\n' + pageText(page)).join('\n\n\f\n\n');
  downloadFile(name, 'text/plain;charset=utf-8', text);
}

function updateSettingsSummary() {
  const threshold = element('threshold').value + ' %';
  element('threshold-value').value = threshold;
  const language = element('language').selectedOptions[0].label;
  element('settings-summary').textContent = language + ' · ' + threshold;
}

files.addEventListener('change', () => {
  addFiles(files.files);
  files.value = '';
});
window.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  dragDepth++;
  dropOverlay.hidden = !config || running || loadingDemo;
});
window.addEventListener('dragover', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = running || loadingDemo ? 'none' : 'copy';
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropOverlay.hidden = true;
});
window.addEventListener('drop', (event) => {
  dragDepth = 0;
  dropOverlay.hidden = true;
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  if (!running && !loadingDemo) addFiles(event.dataTransfer.files);
});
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
element('stop').addEventListener('click', () => {
  element('stop').disabled = true;
  extractionController?.abort();
});
element('retry').addEventListener('click', () => selected && processDocuments([selected]));
element('reocr').addEventListener('click', () => selected?.result && processDocuments([selected], selected.page));
element('threshold').addEventListener('input', updateSettingsSummary);
element('language').addEventListener('change', updateSettingsSummary);
element('prev-page').addEventListener('click', () => goTo(selected.page - 1));
element('next-page').addEventListener('click', () => goTo(selected.page + 1));
element('jump-page').addEventListener('submit', (event) => {
  event.preventDefault();
  goTo(element('page-input').valueAsNumber);
});
element('paper-viewport').addEventListener('keydown', (event) => {
  if (!selected || !pageCount() || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || preview.zoom > 1) return;
  event.preventDefault();
  goTo(selected.page + (event.key === 'ArrowLeft' ? -1 : 1));
});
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
  const content = format === 'json' ? JSON.stringify(documentResult(job), null, 2) : pageText(job.result.pages[page - 1]);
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
element('next-review').addEventListener('click', () => {
  const pending = unreviewed(selected);
  if (!pending.length) return;
  search.value = '';
  filter.value = 'review';
  goTo(pending.find((page) => page > selected.page) ?? pending[0]);
  if (element('next-review').disabled) element('review').focus();
});
element('download-txt').addEventListener('click', () => downloadDocument('txt'));
element('download-json').addEventListener('click', () => downloadDocument('json'));
element('download-batch').addEventListener('click', () => {
  const documents = jobs.filter((job) => job.result).map((job) => ({
    filename: job.file.name,
    ...documentResult(job),
  }));
  downloadFile('lote-ocr.json', 'application/json', JSON.stringify({ documents }, null, 2));
});
document.addEventListener('click', (event) => {
  if (exportMenu.open && !exportMenu.contains(event.target)) exportMenu.open = false;
});
exportMenu.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !exportMenu.open) return;
  exportMenu.open = false;
  exportMenu.querySelector('summary').focus();
});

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
