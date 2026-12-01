export function createPreview({ canvas, viewport, stage, message, onReady }) {
  let library;
  let loadingTask;
  let document;
  let rendering;
  let fileVersion = 0;
  let drawVersion = 0;
  let pageNumber = 1;
  let zoom = 1;
  let rotation = 0;

  function displayMessage(text) {
    stage.hidden = true;
    message.textContent = text;
    message.hidden = false;
  }

  async function draw() {
    if (!document) return;
    const currentDocument = document;
    const version = ++drawVersion;
    const previous = rendering;
    previous?.cancel();
    try {
      await previous?.promise.catch(() => {});
      if (version !== drawVersion || currentDocument !== document) return;
      const page = await currentDocument.getPage(pageNumber);
      if (version !== drawVersion || currentDocument !== document) return;

      const angle = (page.rotate + rotation) % 360;
      const original = page.getViewport({ scale: 1, rotation: angle });
      const fit = Math.min(
        Math.max(160, viewport.clientWidth - 34) / original.width,
        Math.max(200, viewport.clientHeight - 34) / original.height,
      );
      const view = page.getViewport({ scale: fit * zoom, rotation: angle });
      const density = Math.min(devicePixelRatio, 2, 2600 / Math.max(view.width, view.height));
      canvas.width = Math.max(1, Math.floor(view.width * density));
      canvas.height = Math.max(1, Math.floor(view.height * density));
      canvas.style.width = Math.floor(view.width) + 'px';
      canvas.style.height = Math.floor(view.height) + 'px';
      canvas.setAttribute('aria-label', 'Página original ' + pageNumber);
      rendering = page.render({
        canvas,
        viewport: view,
        transform: [density, 0, 0, density, 0, 0],
        background: '#ffffff',
      });
      await rendering.promise;
      if (version !== drawVersion || currentDocument !== document) return;
      message.hidden = true;
      stage.hidden = false;
    } catch {
      if (version === drawVersion && currentDocument === document) {
        displayMessage('No se pudo mostrar esta página del PDF.');
      }
    }
  }

  async function open(file, initialPage) {
    const version = ++fileVersion;
    drawVersion++;
    rendering?.cancel();
    rendering = undefined;
    const previous = loadingTask;
    loadingTask = undefined;
    document = undefined;
    zoom = 1;
    rotation = 0;
    pageNumber = initialPage;
    viewport.scrollTo(0, 0);
    displayMessage(file ? 'Abriendo el PDF…' : 'Abre un PDF para ver sus páginas.');
    await previous?.destroy().catch(() => {});
    if (version !== fileVersion) return;
    canvas.width = 1;
    canvas.height = 1;
    if (!file) return;
    try {
      library ??= import('/pdfjs/pdf.min.mjs');
      const [pdfjs, buffer] = await Promise.all([library, file.arrayBuffer()]);
      if (version !== fileVersion) return;
      pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
      loadingTask = pdfjs.getDocument({
        data: new Uint8Array(buffer),
        cMapUrl: '/pdfjs/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: '/pdfjs/standard_fonts/',
        iccUrl: '/pdfjs/iccs/',
        wasmUrl: '/pdfjs/wasm/',
        isEvalSupported: false,
      });
      const pdf = await loadingTask.promise;
      if (version !== fileVersion) return;
      document = pdf;
      pageNumber = Math.min(pageNumber, pdf.numPages);
      onReady(pdf.numPages);
      await draw();
    } catch {
      if (version === fileVersion) {
        displayMessage('No se pudo abrir la vista previa de este PDF.');
        onReady(0);
      }
    }
  }

  function showPage(number) {
    pageNumber = number;
    viewport.scrollTo(0, 0);
    void draw();
  }

  function setZoom(value) {
    zoom = Math.max(.75, Math.min(2.5, value));
    void draw();
  }

  const observer = new ResizeObserver(() => { void draw(); });
  observer.observe(viewport);
  function rotate() {
    rotation = (rotation + 90) % 360;
    viewport.scrollTo(0, 0);
    void draw();
  }

  return { open, showPage, setZoom, rotate, get zoom() { return zoom; } };
}
