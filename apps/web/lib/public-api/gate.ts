/*
 * The API's share of the database (owner, 9 December 2026: the API must never put the site's load at risk). At most
 * `max` of its reads run at once; a few more wait a short while; beyond that a request is told to come back, at once.
 * The site's own pages never stand behind an API read.
 */

export class ApiBusyError extends Error {}

export interface Gate { run<T>(task: () => Promise<T>): Promise<T>; running(): number; waiting(): number }

export function createGate(max: number, maxWaiting: number, waitMs: number): Gate {
  let running = 0;
  const queue: { start: () => void; timer: ReturnType<typeof setTimeout> }[] = [];
  const release = () => {
    running -= 1;
    const next = queue.shift();
    if (next) { clearTimeout(next.timer); next.start(); }
  };
  return {
    running: () => running,
    waiting: () => queue.length,
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (running >= max) {
        if (queue.length >= maxWaiting) throw new ApiBusyError();
        await new Promise<void>((resolve, reject) => {
          const entry = { start: resolve, timer: setTimeout(() => { queue.splice(queue.indexOf(entry), 1); reject(new ApiBusyError()); }, waitMs) };
          queue.push(entry);
        });
      }
      running += 1;
      try { return await task(); } finally { release(); }
    },
  };
}
