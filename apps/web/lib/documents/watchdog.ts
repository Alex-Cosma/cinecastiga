/*
 * The document worker's watch over its own loop (owner, 2 December 2026). On 1 December the supervisor's loop stopped
 * while the process stayed alive: it was waiting, with no bound, for something that never came. A container that is
 * up is not restarted by Docker, so requests for documents waited in the queue for 17 hours and nothing said so.
 *
 * The loop calls `beat` at every turn. When no turn has come for `limitMs`, `onStall` runs: the worker script logs it
 * and exits, and the container's restart policy starts it again (queued jobs are kept, running ones are recovered at
 * start). `rest` stops the count while the worker does something that has its own deadline.
 */
export const STALL_LIMIT_MS = 10 * 60_000;

export interface StallWatchdog { beat(): void; rest(): void; stop(): void }

export function stallWatchdog(onStall: (silentMs: number) => void, limitMs = STALL_LIMIT_MS, checkMs = 15_000, now: () => number = () => performance.now()): StallWatchdog {
  let last: number | null = null;
  const timer = setInterval(() => {
    if (last === null) return;
    const silent = now() - last;
    if (silent < limitMs) return;
    last = null;
    onStall(silent);
  }, checkMs);
  // The watch never keeps the process alive by itself.
  timer.unref();
  return { beat() { last = now(); }, rest() { last = null; }, stop() { clearInterval(timer); } };
}
