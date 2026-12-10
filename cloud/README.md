# Link online services

Everything Link needs online for **Connect over the internet**. Only the rendezvous service exists today; the
relay is a written-down plan for later.

## How a connection is made

1. While the setting is on, each device keeps one WebSocket to the rendezvous service. It takes its address
   there (the SHA-256 of its TLS certificate) by signing a fresh challenge with that certificate's key.
2. A device that misses a paired device sends it a WebRTC offer through the service, and gets an answer back.
   The offer lists every address the device can be reached at: its LAN addresses, its IPv6 addresses and its
   public IPv4 address as seen by the STUN server (`stun.cloudflare.com`).
3. WebRTC tries the address pairs and opens a direct path: IPv6 (no NAT on most mobile networks), or IPv4
   through both NATs (hole punching).
4. Link's ordinary TLS connection runs inside a data channel on that path, with the pinned certificates. The
   service never sees it.

When no direct path exists (both ends behind strict NATs, or a firewall that blocks UDP), the connection fails
and the device tries again later. There is no relay.

## Rendezvous service (`rendezvous/`)

A Cloudflare Worker with one Durable Object per device address. It keeps no records: no accounts, no device
list, nothing written to storage except a timer that closes sockets which never prove their address.

### Deploy

```bash
cd cloud/rendezvous
npx wrangler login
npx wrangler deploy
```

This prints the Worker's address (`https://link-rendezvous.<account>.workers.dev`). Using your own domain is
better: some offices block `workers.dev`. In the Cloudflare dashboard, Workers > link-rendezvous > Settings >
Domains & Routes > Add a custom domain such as `link.example.com`.

### Build the apps against it

Both apps take a default address at build time. Users can always enter another server in Settings
(Connect over the internet > Server), so a build without one works too.

```bash
LINK_RENDEZVOUS_URL=wss://link.example.com npm run build:windows
LINK_RENDEZVOUS_URL=wss://link.example.com npm run build:android:phone
```

### Test

```bash
cd cloud/rendezvous
npm test
```

### Limits and cost

On the Workers free plan (check Cloudflare's current numbers, they change):

| What | Free allowance | Link's use |
| --- | --- | --- |
| Requests | 100,000 a day | A device connecting is one; WebSocket messages count 20 to a request. Keep-alive pings are answered without waking the Worker and are not billed. Setting up one connection is a few messages. Roughly 2,000 to 4,000 daily users. |
| Durable Object storage | 5 GB | One alarm per device connection; nothing else. |
| Bandwidth | Not billed for Workers | Only small setup messages. Files and video never pass through. |

Past that, the Workers paid plan is about $5 a month with 10 million requests. If the free daily limit runs out,
new connections are refused until it resets (midnight UTC); devices already connected and devices on the same
Wi-Fi keep working.

## Relay (not built)

About 10 to 20% of attempts are expected to find no direct path. A relay would carry those. Plan, for when
measurements show it is needed:

- **Cloudflare TURN** (Cloudflare Realtime): the first 1,000 GB a month free, then about $0.05 per GB, reachable
  on port 443 so it works on networks that only allow web traffic. The Worker would hand each connected device
  short-lived TURN credentials (from the TURN API key, kept as a Worker secret), and both apps add them to the
  ICE servers next to STUN. WebRTC uses the relay only when no direct pair works, and Link's TLS still runs
  inside, so the relay cannot read anything.
- **Keep costs down:** let light traffic (clipboard, notifications, small files) use the relay freely and cap
  video and large transfers on it, or make relayed video part of a paid plan.
- **Free alternatives to try first:** opening a port on the home router automatically (UPnP or NAT-PMP), so a
  home PC is reachable from any network; and letting a reachable paired device (an always-on PC) forward for
  the others, over its owner's own connection.

## Plan

Done:

1. Rendezvous service, the tunnel for the main connection, the setting (off by default) and a server of the
   user's own. The rendezvous connection is open only while a paired device is missing.
2. Screen and camera over the internet: STUN in their peer connections when the peer is remote (the viewer
   adds it when the offer carries a public address). Latency settings were already in place: real-time
   encoder with no frames that wait on later ones, keyframes only on request, no jitter buffer on the viewer.

Next, in order:

3. **Friend invites**: a one-time code or link from a tool; the friend joins through the service as a guest
   of that one tool, confirmed with the code Link already shows, and nothing is kept afterwards.
4. **Files and transfers**: one data channel per connection those features open, limited to Link's ports.
5. **Audio and input**: unordered, unreliable data channels for audio frames and pointer moves; key and click
   events stay reliable.
6. **Reach more networks without a relay**: open a port on the home router (UPnP, NAT-PMP, PCP); port
   prediction for strict NATs; trickle ICE for faster connects.
7. **Survive network changes**: keep the session through a change, ICE restart instead of reconnecting,
   continual gathering on the phone, and bring up mobile data before Wi-Fi drops.
8. Anonymous count of how many attempts connect directly, to decide on the relay.
