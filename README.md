# Scanned PDF to JSON API

Extract text from scanned and digital PDFs with local OCR. Get JSON per page and send only pages that need a second look to a review step in n8n or your own script.

- Reuses the PDF's text layer when present and runs OCR on image-only pages. Hybrid mode also reads text inside large embedded images and extracts tagged table rows.
- Includes English and Spanish OCR models. Once installed, the API processes files offline on a CPU.
- Returns the extraction method, OCR confidence, and review reasons for each page. The API keeps no document history.

## Run and try it

~~~sh
git clone https://github.com/frank771-ai/scanned-pdf-to-json-api.git
cd scanned-pdf-to-json-api
docker compose up --build -d
~~~

If you have Node.js 22.13+ or 24+, you can run `npm ci` and `npm start` instead.

Open [the local workspace](http://127.0.0.1:8080/) to try the demo or drop PDFs anywhere in the window. Follow extraction progress by page, jump to a page by number, or stop an extraction. The browser uses hybrid mode by default. Use the OCR settings to change the method, language, and confidence threshold. The workspace can export one document as TXT or JSON and the processed queue as a single JSON file. Manual review decisions appear as `reviewed_pages` in the browser's JSON export.

The workspace runs in Spanish and keeps the current documents and review state in the active browser tab. It serves the preview renderer and OCR dependencies locally.

To call the API directly, send the PDF as a binary request body.

~~~sh
curl --fail-with-body -H "Content-Type: application/pdf" \
  --data-binary @examples/mixed.pdf http://127.0.0.1:8080/v1/extract
~~~

On PowerShell use `curl.exe` and put the request on one line.

The [synthetic sample](examples/mixed.pdf) includes a digital invoice page, a Spanish page embedded as an image, and a blank page. The API reads the first two and flags page 3 with `no_text`. [See the full JSON response](examples/response.json).

## Use it in n8n

1. Import [the example workflow](examples/n8n-pdf-ocr.json). It downloads the synthetic sample, calls the API, splits the result into pages, and branches on `needs_review`.
2. Set the URL in **Extract PDF** to an address the n8n server can reach. Use `http://127.0.0.1:8080/v1/extract` when both services run on the same host, or `http://pdf-ocr:8080/v1/extract` when n8n shares the API's Docker network.
3. For your own documents, replace the demo download with a source such as an email attachment. In **Extract PDF**, keep **Body Content Type** set to **n8n Binary File** and set **Input Data Field Name** to the source's binary property, usually `data`.

If you configured a token, attach an n8n Header Auth credential for `Authorization: Bearer <your-token>`. Configure n8n's execution retention separately if your workflow handles sensitive files. [HTTP Request node documentation](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/)

## HTTP API

`GET /health` returns `{"status":"ok"}`.

`POST /v1/extract` accepts the PDF as the raw request body with `Content-Type: application/pdf` or `application/octet-stream`.

| Query parameter | Default | Options |
| --- | --- | --- |
| `ocr` | `auto` | `auto` uses existing text first. `hybrid` adds tagged tables and OCR on large embedded images. `force` runs OCR on all pages. `off` reads the text layer only. |
| `lang` | `eng+spa` | `eng`, `spa`, or `eng%2Bspa` in a URL. |
| `min_confidence` | `75` | Integer from 0 to 100. Pages with a lower OCR score are flagged for review. |
| `page` | All pages | A 1-based page number to extract individually. |

The response contains `page_count`, `needs_review`, `review_pages` and `pages`. When you specify `page`, `page_count` still describes the whole PDF and `pages` and review fields describe the requested page. The OCR score helps prioritize human review. It represents the engine's confidence, and accuracy can vary with image quality. The score is `null` for digital text and when no text was found. A page with a text layer that covers only part of the page can be retried with `ocr=force`.

In hybrid mode, each page keeps its native `text`. It can also include `tables` with `rows` arrays and `image_text` with the text and OCR confidence for each large detected image. Image readings are flagged for verification against the original. Tagged tables carry cell text and row order. Merged cells, untagged tables, and small labels may still need manual review.

PDFs may contain up to 250 pages and 50 MiB. The instance processes one document at a time and returns `429` with `Retry-After` while busy. Extraction times out after 90 seconds without page progress. A page that cannot be read is returned with `extraction_failed` as a review reason; other readable pages remain available. Password-protected and invalid PDFs return `422`.

Send `Accept: application/x-ndjson` for long jobs. The server sends `progress` events with `page`, `completed`, and `total`, followed by a `result` event with the normal JSON payload or an `error` event if processing fails after the stream starts. Closing the connection stops the extraction.

## Configuration

The service listens on `127.0.0.1:8080` by default and Docker Compose publishes the port on loopback. Set `OCR_API_KEY` to require a bearer token on `/v1/extract`. `HOST` and `PORT` are available for native deployments. Keep the endpoint on a trusted network or put it behind TLS and authentication for remote access.

When `OCR_API_KEY` is set, the workspace prompts for the token in its OCR settings. It keeps the token in the current tab for API calls.

## Develop

~~~sh
npm ci
npm test
~~~

To regenerate the synthetic demo PDF, run `node scripts/make-demo.js` on a system with a sans-serif font installed. Found a scan that comes back empty or garbled? Open an issue with a small synthetic or redacted sample and the expected result.

Built with [PDF.js](https://github.com/mozilla/pdf.js) and [Tesseract.js](https://github.com/naptha/tesseract.js). Released under the [MIT license](LICENSE).
