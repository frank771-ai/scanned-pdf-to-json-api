import { writeFile } from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const doc = await PDFDocument.create();
doc.setTitle('Synthetic invoice with digital, scanned, and blank pages');

const digital = doc.addPage([612, 792]);
digital.drawText('Invoice 1042 - digital page', {
  x: 52, y: 710, size: 20, font: await doc.embedFont(StandardFonts.Helvetica),
});

const image = createCanvas(1224, 1584);
const context = image.getContext('2d');
context.fillStyle = '#ffffff';
context.fillRect(0, 0, image.width, image.height);
context.fillStyle = '#111111';
context.font = 'bold 54px sans-serif';
context.fillText('Factura 1042', 100, 150);
context.font = '40px sans-serif';
context.fillText('Descripción: cuaderno', 100, 248);
context.fillText('Total: 42.00 USD', 100, 318);

const scanned = doc.addPage([612, 792]);
scanned.drawImage(await doc.embedPng(image.toBuffer('image/png')), {
  x: 0, y: 0, width: 612, height: 792,
});
doc.addPage([612, 792]);

await writeFile(new URL('../examples/mixed.pdf', import.meta.url), await doc.save());
