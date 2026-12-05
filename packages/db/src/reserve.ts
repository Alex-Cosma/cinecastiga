/**
 * `sql.reserve()` that asks again. postgres.js 3.4.9 can lose a request for a reserved connection that arrives while a
 * pool connection is reaching the end of its lifetime (each one does, every 30 to 60 minutes): the promise never
 * settles and nothing else fails. On 1 and 3 December 2026 the document worker's loop stopped on it. On a local
 * database with the lifetime shortened to a second the loss comes within seconds; the lost request never returns and
 * the next one is answered at once.
 *
 * A request not answered within `waitMs` is asked again, and again after each further wait. The first answer is the
 * one returned; any other is released as it arrives, so a caller waiting on a full pool keeps its place in the queue.
 */
export const RESERVE_ASK_AGAIN_MS = 10_000;

export function reserveAskingAgain<C extends { release(): void }>(reserve: () => Promise<C>, waitMs = RESERVE_ASK_AGAIN_MS): () => Promise<C> {
  return () => new Promise<C>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      reserve().then(
        (connection) => {
          if (settled) { connection.release(); return; }
          settled = true; clearTimeout(timer); resolve(connection);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true; clearTimeout(timer); reject(error);
        },
      );
      timer = setTimeout(ask, waitMs);
    };
    ask();
  });
}
