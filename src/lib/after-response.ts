import { after } from "next/server";

/**
 * Run `task` after the response is sent, with Next's `after()`, so Vercel keeps the function
 * alive until it finishes. A floating `void promise` is not tracked: once the response is out
 * the platform may freeze or end the function and the work is cut off silently.
 *
 * `after()` throws when there is no request scope (a script or a test). Then the task runs now
 * and is awaited, so it is never dropped. The task must not throw; the ecosystem notifiers
 * catch and log their own failures.
 */
export async function afterResponse(task: () => Promise<void>): Promise<void> {
  try {
    after(task);
  } catch {
    await task();
  }
}
