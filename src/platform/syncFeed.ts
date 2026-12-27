import type { Snapshot } from "../domain/syncModel";
import type { SyncClient } from "./sync";

/** WebSocket messages are hints. Only a successfully applied snapshot advances the cursor. */
export function watchSnapshots(
  client: Pick<SyncClient, "snapshot" | "openEvents">,
  apply: (snapshot: Snapshot) => void | Promise<void>,
  onFailure: (error: unknown) => void,
) {
  let cursor: number | undefined;
  let disposed = false;
  let pulling = false;
  let requested = false;
  let closeStream: (() => void) | undefined;
  let retryTimer: number | undefined;
  let retryDelay = 1_000;

  function retry(error: unknown) {
    if (disposed || retryTimer !== undefined) return;
    onFailure(error);
    retryTimer = window.setTimeout(() => {
      retryTimer = undefined;
      void pull();
    }, retryDelay);
    retryDelay = Math.min(30_000, retryDelay * 2);
  }

  async function subscribe(after: number) {
    let closed = false;
    const close = await client.openEvents(after, event => {
      if (disposed || closed) return;
      if (event.type === "closed") {
        closed = true;
        closeStream?.();
        closeStream = undefined;
        retry(new Error("Sync event stream disconnected"));
      } else if (event.type === "changes") {
        void pull();
      } else if (event.type === "ready") {
        retryDelay = 1_000;
      }
    });
    if (disposed || closed) close();
    else closeStream = close;
  }

  async function pull() {
    if (disposed) return;
    requested = true;
    if (pulling) return;
    pulling = true;
    try {
      while (requested && !disposed) {
        requested = false;
        const snapshot = await client.snapshot(cursor);
        if (disposed) return;
        await apply(snapshot);
        if (disposed) return;
        cursor = snapshot.cursor;
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
        if (!closeStream) await subscribe(cursor);
      }
    } catch (error) {
      retry(error);
    } finally {
      pulling = false;
    }
  }

  // A sleeping machine or a silent network drop may never deliver a close frame.
  const poll = window.setInterval(() => void pull(), 60_000);
  window.addEventListener("online", pull);
  void pull();
  return () => {
    disposed = true;
    window.removeEventListener("online", pull);
    window.clearInterval(poll);
    window.clearTimeout(retryTimer);
    closeStream?.();
  };
}
