/**
 * One global pointer source for every "light" effect in the app.
 *
 * A single passive `pointermove` listener feeds all subscribers through one
 * `requestAnimationFrame`, so the lamp pool, the wick's eyes and the dynamic
 * card shadows cost one listener and one frame callback in total — no matter
 * how many components are mounted.
 */

type Subscriber = (x: number, y: number) => void;

const subscribers = new Set<Subscriber>();
let bound = false;
let frame = 0;
let x = typeof window === 'undefined' ? 0 : window.innerWidth / 2;
let y = typeof window === 'undefined' ? 0 : window.innerHeight / 3;

function flush() {
  frame = 0;
  subscribers.forEach((fn) => fn(x, y));
}

function onMove(e: PointerEvent) {
  x = e.clientX;
  y = e.clientY;
  if (!frame) frame = requestAnimationFrame(flush);
}

export function subscribeLamp(fn: Subscriber): () => void {
  subscribers.add(fn);
  if (!bound && typeof window !== 'undefined') {
    bound = true;
    window.addEventListener('pointermove', onMove, { passive: true });
  }
  // Deliver the current position immediately so nothing pops in at (0,0).
  fn(x, y);
  return () => {
    subscribers.delete(fn);
    if (subscribers.size === 0 && bound) {
      bound = false;
      window.removeEventListener('pointermove', onMove);
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    }
  };
}

export function getLamp(): { x: number; y: number } {
  return { x, y };
}
