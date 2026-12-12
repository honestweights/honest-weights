// Asking the coordinator again, sparingly. A hosted coordinator counts every
// request against one daily allowance shared by everyone, so a page asks
// again only while someone can see it, and only as often as what it shows
// needs.
//
// Nothing here touches a page, so the tests run it under Node.

// How long each page waits between requests while it is in view.
export const BOARD_EVERY_MS = 30_000; // the board, against a hosted coordinator
export const BOARD_LOCAL_EVERY_MS = 1000; // beside a coordinator on this machine, where a request costs nothing
export const ACCOUNT_EVERY_MS = 60_000; // a lender's account: the balance already arrives with each result
export const JOBS_EVERY_MS = 5000; // the job page, and only while one of the visitor's own jobs is running

// A job that is still being worked on. One that is complete or has failed
// will not change again while the page is open.
export const stillRunning = (jobs) => jobs.some((job) => job.status === 'running');

// Calls `run` every `everyMs` for as long as the page is in view and
// `wanted()` says there is something to wait for. While the page is hidden
// there is no timer at all. When it comes back into view `onReturn` is called
// straight away, because what the page shows is by then as old as the time
// away. The wait is counted from the end of one call to the start of the next,
// so a coordinator that is slow to answer is never asked twice at once.
//
//   start({ now })  begin; with `now`, call `run` first if the page is in view
//   check()         call when what `wanted()` reads may have changed
//   stop()
export function pollWhileVisible({ run, everyMs, wanted = () => true, onReturn = run, page = globalThis.document, timers = globalThis }) {
  let timer = null;
  let started = false;
  let busy = false;

  function clear() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  function schedule() {
    clear();
    if (started && !page.hidden && wanted()) timer = timers.setTimeout(() => call(run), everyMs);
  }

  async function call(what) {
    clear();
    if (busy) return; // the call in hand sets the next wait when it ends
    busy = true;
    try {
      await what();
    } catch {
      // Whatever was asked for could not be had. Try again after the usual wait.
    }
    busy = false;
    schedule();
  }

  function visibilityChanged() {
    if (!started) return;
    if (page.hidden) clear();
    else call(onReturn);
  }

  return {
    start({ now = false } = {}) {
      if (started) return;
      started = true;
      page.addEventListener('visibilitychange', visibilityChanged);
      if (now && !page.hidden) call(run);
      else schedule();
    },
    check() {
      if (timer === null && !busy) schedule();
      else if (timer !== null && !wanted()) clear();
    },
    stop() {
      started = false;
      clear();
      page.removeEventListener('visibilitychange', visibilityChanged);
    },
  };
}
