# NetSim — in-app network condition sliders for Chrome

Dev/QA tool: sliders inside your web app for **latency, download/upload speed,
packet loss %, packet queue length, and packet reordering**, applied live to the
current tab. Two pieces:

- `extension/` — **NetSim Bridge**, an unpacked MV3 extension. The only thing it
  does is attach the Chrome debugger to the tab that asks and call
  `Network.emulateNetworkConditions`.
- `panel/netsim-panel.js` — a self-contained, framework-agnostic slider panel
  (shadow DOM, no dependencies). Drop it into any page; it talks to the bridge
  via `window.postMessage`.

## Install

1. Open `chrome://extensions`, enable **Developer mode** (top right).
2. **Load unpacked** → select the `extension/` folder.
3. Serve the demo and open it:

   ```sh
   cd netsim && python3 -m http.server 8080
   # open http://localhost:8080/demo/demo.html
   ```

   The panel's status dot turns blue ("Bridge connected") when the extension is
   reachable. Chrome shows a "NetSim Bridge started debugging this browser"
   infobar while conditions are applied — that's expected; **Reset** detaches
   and removes it.

## Integrate into your app

Dev builds only — add the script and you're done (it auto-mounts bottom-right):

```html
<script src="/dev/netsim-panel.js"></script>
```

To control mounting yourself:

```html
<script>window.NETSIM_NO_AUTOMOUNT = true;</script>
<script src="/dev/netsim-panel.js"></script>
<script>
  NetSim.mount();               // show the panel
  NetSim.setPreset('Lossy Wi-Fi');
  NetSim.apply();               // apply current slider state
  NetSim.reset();               // clear throttling + detach debugger
</script>
```

Presets: `Off`, `4G`, `3G`, `Lossy Wi-Fi`, `Satellite`, `Awful`. Edit the
`PRESETS` array at the top of `netsim-panel.js` to add your own scenarios.

## Caveats (read before trusting results)

- **Packet loss / queue / reordering apply to WebRTC media only** (Chrome 124+).
  They do not touch HTTP or WebSockets.
- **Emulation only attaches to sockets created AFTER conditions are applied**
  (verified empirically). A call that's already up will not feel slider changes
  until its transport gets new sockets — either set conditions *before* dialing,
  or trigger an **ICE restart** on the live call (that's enough; a full teardown
  isn't needed). The panel fires a `netsim:applied` event for exactly this:

  ```js
  window.addEventListener('netsim:applied', () => {
    pc.restartIce(); // or createOffer({ iceRestart: true }) + renegotiate
  });
  ```

  The demo page does this automatically, which is why its sliders feel live.
- **Latency/throughput throttling does not affect WebSockets** (long-standing
  Chromium limitation), so Relay/signaling over WSS is unaffected. For loss on
  *everything* (signaling, SIP, DNS), use macOS Network Link Conditioner.
- One debugger per tab: close DevTools on the tab, or the bridge can't attach
  (the panel shows a clear error for this).
- Conditions persist across page reloads until you hit **Reset**, close the
  tab, or click "Cancel" on the infobar (the panel updates if that happens).
- The content script currently matches `<all_urls>` for convenience. Consider
  scoping `matches` in `extension/manifest.json` to your dev domains, e.g.
  `["http://localhost/*", "https://*.yourdev.example/*"]`.
- This is inherently a development capability — don't ship the panel or the
  extension to end users.

## Loss recovery (NACK/RTX, FEC)

Browsers expose **no runtime API** for loss-recovery mechanisms — they are
negotiated in SDP at call setup. The demo's toggles work by filtering the offer
before it reaches the answerer (the answer can only contain what was offered):

- **NACK / RTX** — removes the plain `a=rtcp-fb:* nack` lines and the `rtx`
  codecs. `nack pli` (keyframe requests) is deliberately kept, or video would
  never recover after loss.
- **FEC** — removes the `red` / `ulpfec` (and `flexfec-03`) codecs.

Verified behavior (Chrome, this tool's demo):

- With recovery ON at 5% emulated loss, NACK/retransmission repairs most of it:
  `packetsLost` stays low while `nackCount` and `retransmittedPacketsReceived`
  climb. With NACK off, `packetsLost` sticks at the raw rate and recovery falls
  back to PLI keyframes.
- **Recovery can be removed mid-call but not restored**: once a transceiver's
  negotiated state narrows, Chrome builds later answers from the narrowed state
  (a re-offered `nack` never returns in the answer). The demo therefore restarts
  the call on toggle changes — counters reset.
- **Negotiating FEC does not mean Chrome sends FEC.** `red`/`ulpfec` show up in
  the negotiated codecs, but the sender engages FEC adaptively (loss estimate,
  bitrate, RTT). On a low-RTT path with NACK available, expect
  `fecPacketsReceived` to stay empty — FEC matters on high-latency paths where
  retransmission arrives too late. FlexFEC needs a field trial:
  `--force-fieldtrials=WebRTC-FlexFEC-03-Advertised/Enabled/WebRTC-FlexFEC-03/Enabled/`.
- **Audio**: Opus in-band FEC is the deterministic one — `useinbandfec=1` in the
  fmtp line (Chrome default is on; set `useinbandfec=0` to disable). The demo is
  video-only.

## Verifying it works

`demo/demo.html` has an HTTP fetch timer (shows latency/throughput biting) and
a WebRTC loopback call rendered from a canvas, with live `getStats()` readouts
(packets received/lost, loss %, jitter, decoded FPS). Set loss to 10–20% and
watch the counters climb and the video degrade.

## How it works

```
your app (sliders)                 content script              service worker
NetSim panel ── window.postMessage ──> content.js ── runtime ──> background.js
                                                                 chrome.debugger.attach
                                                                 Network.emulateNetworkConditions
                                                                   { latency, downloadThroughput,
                                                                     uploadThroughput, packetLoss,
                                                                     packetQueueLength, packetReordering }
```

On Chromes older than 124 the bridge retries without the packet parameters and
the panel shows a warning that only latency/throughput were applied.
