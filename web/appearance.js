const pointerMotion = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
const ambient = document.querySelector('.ambient');
let pendingFrame = 0;
let pointer;

window.addEventListener('pointermove', (event) => {
  if (!pointerMotion.matches || event.pointerType !== 'mouse') return;
  pointer = event;
  if (pendingFrame) return;
  pendingFrame = requestAnimationFrame(() => {
    const horizontal = Math.max(0, Math.min(pointer.clientX / innerWidth, 1));
    const vertical = Math.max(0, Math.min(pointer.clientY / innerHeight, 1));
    const red = Math.round(83 + 125 * horizontal);
    const green = Math.round(165 - 56 * horizontal + 61 * vertical);
    ambient.style.setProperty('--aura-x', pointer.clientX + 'px');
    ambient.style.setProperty('--aura-y', pointer.clientY + 'px');
    ambient.style.setProperty('--aura-rgb', [red, green, 255].join(', '));
    ambient.classList.add('tracking');
    pendingFrame = 0;
  });
}, { passive: true });

function resetPointer() {
  cancelAnimationFrame(pendingFrame);
  pendingFrame = 0;
  ambient.classList.remove('tracking');
}

document.documentElement.addEventListener('pointerleave', resetPointer);
window.addEventListener('blur', resetPointer);
pointerMotion.addEventListener('change', resetPointer);
