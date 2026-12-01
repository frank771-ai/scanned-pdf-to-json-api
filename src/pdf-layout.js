import { OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';

const identity = [1, 0, 0, 1, 0, 0];
const imageOperations = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject]);

export function collectImageRegions(operators, viewport) {
  const stack = [];
  const regions = [];
  let matrix = identity;
  for (const [index, operator] of operators.fnArray.entries()) {
    const args = operators.argsArray[index];
    if (operator === OPS.save) stack.push(matrix);
    if (operator === OPS.restore) matrix = stack.pop() ?? identity;
    if (operator === OPS.transform) matrix = Util.transform(matrix, args);
    if (operator === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (args[0]) matrix = Util.transform(matrix, args[0]);
    }
    if (operator === OPS.paintFormXObjectEnd) matrix = stack.pop() ?? identity;
    if (!imageOperations.has(operator)) continue;
    const transform = Util.transform(viewport.transform, matrix);
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]];
    for (const point of corners) Util.applyTransform(point, transform);
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    const left = Math.max(0, Math.min(...xs));
    const top = Math.max(0, Math.min(...ys));
    const width = Math.min(viewport.width, Math.max(...xs)) - left;
    const height = Math.min(viewport.height, Math.max(...ys)) - top;
    const area = width * height;
    if (width < 35 || height < 35 || area < viewport.width * viewport.height * .1) continue;
    if (regions.some((region) => Math.abs(region.left - left) < 1 && Math.abs(region.top - top) < 1 &&
      Math.abs(region.width - width) < 1 && Math.abs(region.height - height) < 1)) continue;
    regions.push({ left, top, width, height, area });
  }
  return regions.sort((a, b) => b.area - a.area).slice(0, 4).sort((a, b) => a.top - b.top || a.left - b.left);
}

export function readTaggedTables(tree, items) {
  if (!tree) return [];
  const markedText = new Map();
  const markedStack = [];
  for (const item of items) {
    if (item.type === 'beginMarkedContent' || item.type === 'beginMarkedContentProps') markedStack.push(item.id ?? markedStack.at(-1));
    if (item.type === 'endMarkedContent') markedStack.pop();
    const id = markedStack.at(-1);
    if (id && 'str' in item) {
      markedText.set(id, (markedText.get(id) ?? '') + item.str + (item.hasEOL ? '\n' : ''));
    }
  }

  function collect(node, roles) {
    if (roles.has(node.role)) return [node];
    return (node.children ?? []).flatMap((child) => collect(child, roles));
  }

  function text(node) {
    if (node.id) return markedText.get(node.id)?.trim() ?? '';
    return (node.children ?? []).map(text).filter(Boolean).join(' ');
  }

  const tables = [];
  for (const table of collect(tree, new Set(['Table']))) {
    const rows = collect(table, new Set(['TR']))
      .map((row) => collect(row, new Set(['TH', 'TD'])).map((cell) => text(cell)))
      .filter((row) => row.some(Boolean));
    if (rows.length) tables.push({ rows });
  }
  return tables;
}
