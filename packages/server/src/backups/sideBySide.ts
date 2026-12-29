/** The most files a backup or a restore works on at a time. */
const AT_ONCE = 8;

/**
 * The most bytes it works on at a time, so a larger file goes by itself. Small
 * files spend their time being opened and closed, which goes well together.
 * Large ones are held to the disk's speed whichever way they go, and a server
 * running beside them waits for that disk: with eight of 100 MB at once,
 * downloads and sign-ins waited over four seconds.
 */
const BYTES_AT_ONCE = 4 * 1024 * 1024;

/**
 * Runs `work` on every item, several at a time, starting them in order.
 *
 * It settles only once nothing it started is still running, so whoever called
 * it may remove or publish what was written. After a failure no more are
 * started, and the failure thrown is the one of the earliest item that failed.
 * Every item before that one has finished, so it is the failure that going one
 * at a time would have met.
 */
export async function sideBySide<T>(
  items: readonly T[],
  bytesOf: (item: T) => number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const running = new Set<Promise<void>>();
  const failures: { at: number; error: unknown }[] = [];
  let bytes = 0;
  const start = async (item: T, at: number) => {
    try {
      await work(item);
    } catch (error) {
      failures.push({ at, error });
    }
  };
  for (const [at, item] of items.entries()) {
    const size = bytesOf(item);
    while (running.size === AT_ONCE || (running.size > 0 && bytes + size > BYTES_AT_ONCE))
      await Promise.race(running);
    if (failures.length > 0) break;
    bytes += size;
    const job: Promise<void> = start(item, at).finally(() => {
      running.delete(job);
      bytes -= size;
    });
    running.add(job);
  }
  await Promise.all(running);
  const [first] = failures.sort((a, b) => a.at - b.at);
  if (first) throw first.error;
}
