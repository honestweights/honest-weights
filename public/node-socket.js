// A node's WebSocket to the coordinator, for the lending page and the native
// app alike (browsers and Node 22 and later both have WebSocket). The node
// joins over HTTP first, as it always has, then opens the socket, says hello
// with its node id and token, and is sent one task at a time whenever there
// is work. One open socket replaces a long-poll every 20 seconds, which on a
// hosted coordinator is the difference between a handful of requests a day
// and thousands. See the message list in lib/protocol.mjs.

// Close codes the coordinator uses.
export const UNKNOWN_NODE = 4001; // join again over HTTP
export const BANNED = 4003;

const encoder = new TextEncoder();

// An embedding result is one binary message: four bytes giving the length of
// a JSON header, the header, then the vectors as float32.
function pack(header, vectors) {
  const head = encoder.encode(JSON.stringify(header));
  const bytes = new Uint8Array(4 + head.length + vectors.byteLength);
  new DataView(bytes.buffer).setUint32(0, head.length);
  bytes.set(head, 4);
  bytes.set(new Uint8Array(vectors.buffer, vectors.byteOffset, vectors.byteLength), 4 + head.length);
  return bytes;
}

// Resolves once the coordinator has said the node is ready, and rejects if
// the socket cannot be opened or the hello is refused (the error then has a
// `code`: UNKNOWN_NODE or BANNED). The session it resolves to:
//   next()       -> the next task, or null once the socket has closed
//   send(task, result, ms)   result is a Float32Array for embeddings, or an
//                            object for language work
//   partial(task, text)      the answer so far, for a task marked `stream`
//   setKinds(kinds)          after a language model finishes loading
//   close()
//   closed       a promise of { code, reason }; code is NO_ANSWER if the line went dead
// onOutcome(message) is called with each { taskId, status, balance? } the
// coordinator sends back, so a page can show credits without asking.
// A ping goes every 30 seconds. If nothing at all has come back for two
// minutes the line is taken as dead (a router dropped it without a word) and
// the session ends, so the node reconnects.
const PING_EVERY_MS = 30_000;
const SILENT_FOR_MS = 120_000;
export const NO_ANSWER = 4008;

export function openNodeSocket(url, { nodeId, token, kinds }, { timeoutMs = 10_000, onError, onOutcome } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const tasks = [];
    let waiting = null;
    let ready = false;
    let refused = null;
    let markClosed;
    const closed = new Promise((done) => (markClosed = done));
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('the coordinator did not answer on its WebSocket'));
    }, timeoutMs);
    let heardAt = Date.now();
    let tickedAt = Date.now();
    let heartbeat = null;
    function ended(code, reason) {
      clearInterval(heartbeat);
      markClosed({ code, reason });
      waiting?.(null);
      waiting = null;
    }
    function beat() {
      const now = Date.now();
      // If this timer itself ran late, the machine was busy or asleep and
      // replies may still be queued: judge the silence on the next beat.
      const onTime = now - tickedAt < PING_EVERY_MS * 1.5;
      tickedAt = now;
      if (onTime && now - heardAt > SILENT_FOR_MS) {
        ended(NO_ANSWER, 'no answer from the coordinator');
        ws.close();
        return;
      }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
    }

    const session = {
      closed,
      next() {
        if (tasks.length) return Promise.resolve(tasks.shift());
        if (ws.readyState >= WebSocket.CLOSING) return Promise.resolve(null);
        return new Promise((done) => (waiting = done));
      },
      send(task, result, ms) {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (result instanceof Float32Array) ws.send(pack({ taskId: task.taskId, ms }, result));
        else ws.send(JSON.stringify({ type: 'result', taskId: task.taskId, ms, payload: result }));
      },
      // What has been written so far of an answer someone is watching.
      partial(task, text) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'partial', taskId: task.taskId, text }));
      },
      setKinds(list) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'kinds', kinds: list }));
      },
      close() {
        ws.close(1000, 'node stopped');
      },
    };

    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'hello', nodeId, token, kinds })));
    ws.addEventListener('message', ({ data }) => {
      heardAt = Date.now();
      if (typeof data !== 'string') return;
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      if (message.type === 'ready') {
        ready = true;
        clearTimeout(timer);
        heartbeat = setInterval(beat, PING_EVERY_MS);
        resolve(session);
      } else if (message.type === 'outcome') {
        onOutcome?.(message);
      } else if (message.type === 'task') {
        const { type, ...task } = message;
        if (waiting) {
          waiting(task);
          waiting = null;
        } else tasks.push(task);
      } else if (message.type === 'error') {
        if (!ready) refused = message;
        onError?.(message);
      }
    });
    ws.addEventListener('close', ({ code, reason }) => {
      clearTimeout(timer);
      ended(code, reason);
      if (!ready) {
        const error = new Error(refused?.error ?? `the coordinator closed the WebSocket (${code})`);
        error.code = code;
        reject(error);
      }
    });
    ws.addEventListener('error', () => {
      // A 'close' event always follows, which settles everything.
    });
  });
}
