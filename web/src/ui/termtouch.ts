// Dragging a finger over the terminal scrolls it, a line of text per line of travel, and it glides
// on after a flick. The terminal library's own touch handling only moves its own history, which
// does nothing for a full-screen CLI, so touches here are handled in full and kept from it.

const START = 8; // px of travel before a touch counts as a drag rather than a tap

export function touchScroll(pane: HTMLElement, scroll: (lines: number) => void, lineHeight: () => number): void {
  let touch: { y: number; time: number; travelled: number; dragging: boolean } | null = null;
  let carry = 0; // travel not yet turned into whole lines
  let speed = 0; // px per ms; positive moves towards later lines
  let glide = 0;
  const scrollBy = (px: number) => {
    carry += px;
    const height = lineHeight() || 15;
    const lines = Math.trunc(carry / height);
    if (lines) {
      scroll(lines);
      carry -= lines * height;
    }
  };
  pane.addEventListener('touchstart', event => {
    event.stopPropagation();
    cancelAnimationFrame(glide);
    carry = 0;
    speed = 0;
    const t = event.touches[0];
    touch = event.touches.length === 1 && t ? { y: t.clientY, time: event.timeStamp, travelled: 0, dragging: false } : null;
  }, { passive: true, capture: true });
  pane.addEventListener('touchmove', event => {
    event.stopPropagation();
    const t = event.touches[0];
    if (!touch || event.touches.length !== 1 || !t) return;
    const px = touch.y - t.clientY;
    speed = 0.7 * (px / Math.max(event.timeStamp - touch.time, 1)) + 0.3 * speed;
    touch.y = t.clientY;
    touch.time = event.timeStamp;
    touch.travelled += px;
    if (!touch.dragging && Math.abs(touch.travelled) < START) return;
    if (!touch.dragging) {
      touch.dragging = true;
      scrollBy(touch.travelled); // the travel that decided it was a drag
    } else {
      scrollBy(px);
    }
    event.preventDefault();
  }, { passive: false, capture: true });
  const end = (event: TouchEvent) => {
    event.stopPropagation();
    const ended = touch;
    touch = null;
    if (!ended?.dragging) return; // a tap: it focuses the terminal and opens the keyboard
    event.preventDefault();
    if (event.type === 'touchcancel' || event.timeStamp - ended.time > 80 || Math.abs(speed) < 0.3) return;
    let previous = performance.now();
    const step = (now: number) => {
      scrollBy(speed * (now - previous));
      speed *= 0.996 ** (now - previous);
      previous = now;
      if (Math.abs(speed) > 0.05) glide = requestAnimationFrame(step);
    };
    glide = requestAnimationFrame(step);
  };
  pane.addEventListener('touchend', end, { capture: true });
  pane.addEventListener('touchcancel', end, { capture: true });
}
