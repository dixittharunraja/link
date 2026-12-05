/* global WebSocketPair, WebSocketRequestResponsePair */
// Link rendezvous: introduces a person's paired devices to each other over the internet so they can
// open a direct connection (WebRTC with STUN). It only forwards a few small setup messages per
// connection; files, screens and everything else go straight between the devices, end-to-end
// encrypted with the TLS keys they paired with. It keeps no records: no accounts, no device list.
//
// A device is addressed by the SHA-256 of its TLS certificate (64 hex characters), which its paired
// devices already know. To take that address it must sign a fresh challenge with the certificate's
// key, so nobody else can sit on it. Each address is one Durable Object holding that device's
// WebSocket, hibernated while idle so a connected device costs nothing between messages.

import { hex, verifyHello } from './verify.js';

const ADDRESS = /^[0-9a-f]{64}$/;
// Bigger than any offer or answer (an SDP with a handful of candidates is a few kB).
const MAX_MESSAGE = 16 * 1024;
// A device sets up a handful of connections a minute at most; this only stops a runaway client.
const SIGNALS_PER_MINUTE = 60;
// A socket that has not proved its address by then is closed.
const HELLO_TIMEOUT_MS = 15_000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/v1/ws') return new Response('Link rendezvous\n', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket\n', { status: 426 });
    const address = url.searchParams.get('address') ?? '';
    if (!ADDRESS.test(address)) return new Response('Bad address\n', { status: 400 });
    return env.DEVICES.get(env.DEVICES.idFromName(address)).fetch(request);
  },
};

export class Device {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    // Keep-alives are answered without waking the object (and without billing a request).
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/deliver') return this.deliver(request);
    const address = url.searchParams.get('address');
    const [client, server] = Object.values(new WebSocketPair());
    const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ address, nonce, authed: false, openedAt: Date.now(), window: 0, count: 0 });
    server.send(JSON.stringify({ t: 'challenge', nonce }));
    await this.state.storage.setAlarm(Date.now() + HELLO_TIMEOUT_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    for (const ws of this.state.getWebSockets()) {
      const meta = ws.deserializeAttachment();
      if (!meta.authed && Date.now() - meta.openedAt >= HELLO_TIMEOUT_MS) ws.close(1008, 'no hello');
    }
  }

  async webSocketMessage(ws, message) {
    const meta = ws.deserializeAttachment();
    if (typeof message !== 'string' || message.length > MAX_MESSAGE) return ws.close(1009, 'too big');
    let msg;
    try {
      msg = JSON.parse(message);
    } catch {
      return ws.close(1003, 'bad message');
    }
    if (!meta.authed) {
      if (msg?.t !== 'hello' || !(await verifyHello(meta, msg))) return ws.close(1008, 'not verified');
      // The newest connection from a device wins (the old one is usually a dead network).
      for (const other of this.state.getWebSockets()) {
        if (other !== ws && other.deserializeAttachment().authed) other.close(1000, 'replaced');
      }
      meta.authed = true;
      ws.serializeAttachment(meta);
      return ws.send(JSON.stringify({ t: 'ready' }));
    }
    if (msg?.t !== 'signal' || typeof msg.to !== 'string' || !ADDRESS.test(msg.to) || msg.data === undefined) return;
    const now = Date.now();
    if (now - meta.window > 60_000) {
      meta.window = now;
      meta.count = 0;
    }
    meta.count += 1;
    ws.serializeAttachment(meta);
    if (meta.count > SIGNALS_PER_MINUTE) return ws.send(JSON.stringify({ t: 'error', reason: 'rate' }));
    const target = this.env.DEVICES.get(this.env.DEVICES.idFromName(msg.to));
    const res = await target.fetch('https://device/deliver', {
      method: 'POST',
      body: JSON.stringify({ from: meta.address, data: msg.data }),
    });
    if (res.status !== 200) ws.send(JSON.stringify({ t: 'offline', to: msg.to }));
  }

  async deliver(request) {
    const target = this.state.getWebSockets().find((ws) => ws.deserializeAttachment().authed);
    if (!target) return new Response('offline', { status: 404 });
    const { from, data } = JSON.parse(await request.text());
    target.send(JSON.stringify({ t: 'signal', from, data }));
    return new Response('ok');
  }

  webSocketClose(ws, code) {
    try {
      ws.close(code, 'closed');
    } catch {
      // Already closed.
    }
  }

  webSocketError(ws) {
    try {
      ws.close(1011, 'error');
    } catch {
      // Already closed.
    }
  }
}
