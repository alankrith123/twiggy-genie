/** This long without a click or a key press counts as gone. */
const IDLE_AFTER_MS = 10 * 60 * 1000;

/**
 * Calls `start` while someone is using this page, and `stop` once the tab is hidden or left alone.
 * An open event stream keeps the server and the database awake, and free plans count those hours.
 */
export function whileInUse(start: () => void, stop: () => void): () => void {
  let running = false;
  let idle: ReturnType<typeof setTimeout> | undefined;

  const run = (inUse: boolean) => {
    if (inUse === running) return;
    running = inUse;
    if (inUse) start();
    else stop();
  };
  const update = () => {
    clearTimeout(idle);
    if (!document.hidden) idle = setTimeout(() => run(false), IDLE_AFTER_MS);
    run(!document.hidden);
  };

  const signs = ['visibilitychange', 'pointerdown', 'keydown'];
  for (const sign of signs) document.addEventListener(sign, update);
  update();
  return () => {
    for (const sign of signs) document.removeEventListener(sign, update);
    clearTimeout(idle);
    run(false);
  };
}
