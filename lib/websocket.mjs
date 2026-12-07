// A small WebSocket server for the Node coordinator (RFC 6455), so nodes can
// hold one connection open instead of long-polling. No dependencies. It
// handles what browsers and Node's own WebSocket send: text and binary
// messages, fragments, ping, and close. Extensions such as compression are
// not offered, so clients never use them.

import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// Takes over the socket of an HTTP upgrade request. Returns null, after
// answering 400, if the request is not a WebSocket handshake. Otherwise returns
// { send(text | Uint8Array), close(code, reason) } and calls
// onMessage(string | Uint8Array) and onClose() as things happen.
export function acceptWebSocket(req, socket, head, { onMessage, onClose, maxBytes = 32 * 1024 * 1024 }) {
  const key = req.headers['sec-websocket-key'];
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n');
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);

  let buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  let fragments = [];
  let fragmentType = 0;
  let fragmentBytes = 0;
  let closed = false;

  function frame(opcode, payload) {
    const length = payload.length;
    const header = length < 126 ? Buffer.alloc(2) : length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    if (length < 126) header[1] = length;
    else if (length < 65536) {
      header[1] = 126;
      header.writeUInt16BE(length, 2);
    } else {
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(length), 2);
    }
    return Buffer.concat([header, payload]);
  }

  function finish() {
    if (closed) return;
    closed = true;
    onClose?.();
  }

  const connection = {
    send(data) {
      if (closed || socket.destroyed) return;
      const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      socket.write(frame(typeof data === 'string' ? 0x1 : 0x2, payload));
    },
    close(code = 1000, reason = '') {
      if (closed) return;
      const body = Buffer.alloc(2 + Buffer.byteLength(reason));
      body.writeUInt16BE(code, 0);
      body.write(reason, 2);
      if (!socket.destroyed) socket.end(frame(0x8, body));
      finish();
    },
  };

  function fail(code, reason) {
    connection.close(code, reason);
    socket.destroy();
  }

  function read() {
    while (buffer.length >= 2) {
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        const big = buffer.readBigUInt64BE(2);
        if (big > BigInt(maxBytes)) return fail(1009, 'message too big');
        length = Number(big);
        offset = 10;
      }
      if (!masked) return fail(1002, 'client frames must be masked');
      if (length > maxBytes) return fail(1009, 'message too big');
      if (buffer.length < offset + 4 + length) return;
      const mask = buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buffer = buffer.subarray(offset + 4 + length);

      if (opcode === 0x8) {
        // Answer a close with a close, then hang up.
        if (!closed && !socket.destroyed) socket.end(frame(0x8, payload.subarray(0, 2)));
        return finish();
      }
      if (opcode === 0x9) {
        if (!socket.destroyed) socket.write(frame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x2) {
        if (fragments.length) return fail(1002, 'a new message started inside a fragmented one');
        fragmentType = opcode;
      } else if (opcode !== 0x0 || !fragments.length) {
        return fail(1002, 'unexpected frame');
      }
      fragments.push(payload);
      fragmentBytes += payload.length;
      if (fragmentBytes > maxBytes) return fail(1009, 'message too big');
      if (!fin) continue;
      const whole = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments);
      fragments = [];
      fragmentBytes = 0;
      const message = fragmentType === 0x1 ? whole.toString('utf8') : new Uint8Array(whole.buffer, whole.byteOffset, whole.byteLength);
      try {
        onMessage?.(message);
      } catch (error) {
        console.error(error);
      }
      if (closed) return;
    }
  }

  socket.on('data', (chunk) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    read();
  });
  socket.on('close', finish);
  socket.on('end', finish);
  socket.on('error', finish);
  if (buffer.length) queueMicrotask(read);
  return connection;
}
