/**
 * Nitro boot hook: starts the background worker when the server process
 * starts, so accepted takeoffs keep processing with no browser attached.
 */
import { definePlugin } from "nitro";

export default definePlugin(() => {
  void import("./worker")
    .then((m) => m.ensureWorker())
    .catch((e) => console.error("[background-worker] failed to start", e));
});
