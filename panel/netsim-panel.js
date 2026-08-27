// NetSim panel — drop-in network-condition sliders for any web app.
// Requires the NetSim Bridge extension (../extension) to be installed; the
// panel talks to it via window.postMessage. Include this script in DEV builds
// only. API: window.NetSim.{mount, unmount, apply, reset, setPreset}.
(function () {
  'use strict';
  if (window.NetSim) return;

  const SOURCE_PAGE = 'sw-netsim';
  const SOURCE_EXT = 'sw-netsim-ext';

  // Throughput sliders pick from curated steps (linear bandwidth sliders are
  // useless at the low end, which is where testing happens). Values: bytes/sec.
  const STEPS = [
    { label: 'Unlimited', bps: -1 },
    { label: '100 Mbps', bps: 100e6 / 8 },
    { label: '50 Mbps', bps: 50e6 / 8 },
    { label: '20 Mbps', bps: 20e6 / 8 },
    { label: '10 Mbps', bps: 10e6 / 8 },
    { label: '5 Mbps', bps: 5e6 / 8 },
    { label: '2 Mbps', bps: 2e6 / 8 },
    { label: '1 Mbps', bps: 1e6 / 8 },
    { label: '750 kbps', bps: 750e3 / 8 },
    { label: '500 kbps', bps: 500e3 / 8 },
    { label: '250 kbps', bps: 250e3 / 8 },
    { label: '100 kbps', bps: 100e3 / 8 },
  ];

  const PRESETS = [
    { name: 'Off', reset: true },
    { name: '4G', latency: 60, down: 10e6 / 8, up: 5e6 / 8, loss: 0, queue: 0, reorder: false },
    { name: '3G', latency: 150, down: 750e3 / 8, up: 250e3 / 8, loss: 0, queue: 0, reorder: false },
    { name: 'Lossy Wi-Fi', latency: 30, down: -1, up: -1, loss: 5, queue: 10, reorder: false },
    { name: 'Satellite', latency: 600, down: 2e6 / 8, up: 1e6 / 8, loss: 1, queue: 20, reorder: false },
    { name: 'Awful', latency: 400, down: 500e3 / 8, up: 250e3 / 8, loss: 15, queue: 25, reorder: true },
  ];

  const state = {
    latency: 0,
    downIdx: 0,
    upIdx: 0,
    loss: 0,
    queue: 0,
    reorder: false,
  };

  let host = null;
  let ui = null;
  let bridgeDetected = false;
  let applyTimer = null;
  let seq = 0;
  const pending = new Map();

  function nearestStep(bps) {
    if (!bps || bps < 0) return 0;
    let best = 1;
    for (let i = 1; i < STEPS.length; i++) {
      if (Math.abs(STEPS[i].bps - bps) < Math.abs(STEPS[best].bps - bps)) best = i;
    }
    return best;
  }

  function sendToExt(type, conditions) {
    return new Promise((resolve) => {
      const id = 'ns' + ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, error: 'No response from NetSim Bridge — is the extension installed and enabled for this site?' });
      }, 2500);
      pending.set(id, { resolve, timer });
      window.postMessage({ source: SOURCE_PAGE, type, conditions, id }, '*');
    });
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const m = e.data;
    if (!m || m.source !== SOURCE_EXT) return;
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      clearTimeout(p.timer);
      pending.delete(m.id);
      p.resolve(m);
      return;
    }
    if (m.type === 'hello' && !bridgeDetected) {
      bridgeDetected = true;
      setStatus('idle', 'Bridge connected');
    }
    if (m.type === 'detached') {
      setStatus('off', 'Debugger detached — throttling cleared');
    }
  });

  function conditions() {
    return {
      latency: state.latency,
      downloadThroughput: STEPS[state.downIdx].bps,
      uploadThroughput: STEPS[state.upIdx].bps,
      packetLoss: state.loss,
      packetQueueLength: state.queue,
      packetReordering: state.reorder,
    };
  }

  function isNeutral() {
    return state.latency === 0 && state.downIdx === 0 && state.upIdx === 0
      && state.loss === 0 && state.queue === 0 && !state.reorder;
  }

  async function apply() {
    if (isNeutral()) return reset();
    setStatus('busy', 'Applying…');
    const resp = await sendToExt('apply', conditions());
    if (resp.ok) {
      bridgeDetected = true;
      setStatus(resp.warning ? 'warn' : 'on', resp.warning || 'Applied');
      // Chrome attaches packet emulation only to sockets created AFTER this
      // point. Apps listen for this event and ICE-restart live calls so the
      // new conditions take effect immediately.
      window.dispatchEvent(new CustomEvent('netsim:applied', { detail: conditions() }));
    } else {
      setStatus('err', resp.error);
    }
    return resp;
  }

  async function reset() {
    setStatus('busy', 'Resetting…');
    const resp = await sendToExt('reset');
    if (resp.ok) {
      bridgeDetected = true;
      setStatus('idle', 'No throttling');
      window.dispatchEvent(new CustomEvent('netsim:reset'));
    } else {
      setStatus('err', resp.error);
    }
    return resp;
  }

  function scheduleApply() {
    clearTimeout(applyTimer);
    applyTimer = setTimeout(apply, 180); // live-ish while dragging, without spamming CDP
  }

  function setPreset(name) {
    const p = PRESETS.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
    if (!p) throw new Error('Unknown preset: ' + name);
    if (p.reset) {
      Object.assign(state, { latency: 0, downIdx: 0, upIdx: 0, loss: 0, queue: 0, reorder: false });
      syncUI();
      return reset();
    }
    Object.assign(state, {
      latency: p.latency,
      downIdx: nearestStep(p.down),
      upIdx: nearestStep(p.up),
      loss: p.loss,
      queue: p.queue,
      reorder: p.reorder,
    });
    syncUI();
    return apply();
  }

  function setStatus(kind, text) {
    if (!ui) return;
    ui.dot.dataset.kind = kind;
    ui.status.textContent = text;
  }

  function syncUI() {
    if (!ui) return;
    ui.latency.value = state.latency;
    ui.latencyVal.textContent = state.latency + ' ms';
    ui.down.value = state.downIdx;
    ui.downVal.textContent = STEPS[state.downIdx].label;
    ui.up.value = state.upIdx;
    ui.upVal.textContent = STEPS[state.upIdx].label;
    ui.loss.value = state.loss;
    ui.lossVal.textContent = state.loss + ' %';
    ui.queue.value = state.queue;
    ui.queueVal.textContent = state.queue ? state.queue + ' pkts' : 'default';
    ui.reorder.checked = state.reorder;
  }

  const CSS = `
    :host { all: initial; }
    .panel {
      position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
      width: 300px; box-sizing: border-box;
      font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #e6e8ee; background: #1b1e26; border: 1px solid #333846;
      border-radius: 10px; box-shadow: 0 8px 28px rgba(0,0,0,.45);
      user-select: none;
    }
    .hdr {
      display: flex; align-items: center; gap: 8px;
      padding: 9px 12px; cursor: pointer; border-bottom: 1px solid #2a2f3b;
    }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #6b7280; flex: none; }
    .dot[data-kind="idle"] { background: #60a5fa; }
    .dot[data-kind="on"]   { background: #34d399; }
    .dot[data-kind="warn"] { background: #fbbf24; }
    .dot[data-kind="err"]  { background: #f87171; }
    .dot[data-kind="busy"] { background: #a78bfa; }
    .title { font-weight: 600; letter-spacing: .02em; flex: 1; }
    .chev { color: #8b93a7; }
    .body { padding: 10px 12px 12px; }
    .panel.collapsed .body { display: none; }
    .presets { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
    .presets button {
      font: inherit; font-size: 11px; color: #cdd3e0; background: #262b37;
      border: 1px solid #363c4b; border-radius: 6px; padding: 3px 8px; cursor: pointer;
    }
    .presets button:hover { background: #303748; }
    .row { display: flex; align-items: center; gap: 8px; margin: 7px 0; }
    .row label { width: 62px; flex: none; color: #a5adc0; }
    .row input[type=range] { flex: 1; min-width: 0; accent-color: #60a5fa; }
    .row .val {
      width: 70px; flex: none; text-align: right;
      font-variant-numeric: tabular-nums; color: #e6e8ee;
    }
    .row input[type=checkbox] { accent-color: #60a5fa; }
    .foot { display: flex; align-items: flex-start; gap: 8px; margin-top: 10px; }
    .status { flex: 1; color: #8b93a7; font-size: 11px; word-break: break-word; }
    .foot .resetBtn {
      font: inherit; font-size: 11px; color: #fca5a5; background: transparent;
      border: 1px solid #4b3038; border-radius: 6px; padding: 3px 10px; cursor: pointer; flex: none;
    }
    .foot .resetBtn:hover { background: #2b2026; }
  `;

  function mount() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'sw-netsim-root';
    const root = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.innerHTML = `
      <div class="hdr">
        <span class="dot"></span>
        <span class="title">NetSim</span>
        <span class="chev">▾</span>
      </div>
      <div class="body">
        <div class="presets"></div>
        <div class="row"><label>Latency</label><input type="range" data-k="latency" min="0" max="2000" step="10"><span class="val" data-v="latency"></span></div>
        <div class="row"><label>Down</label><input type="range" data-k="down" min="0" max="${STEPS.length - 1}" step="1"><span class="val" data-v="down"></span></div>
        <div class="row"><label>Up</label><input type="range" data-k="up" min="0" max="${STEPS.length - 1}" step="1"><span class="val" data-v="up"></span></div>
        <div class="row"><label>Loss</label><input type="range" data-k="loss" min="0" max="50" step="1"><span class="val" data-v="loss"></span></div>
        <div class="row"><label>Queue</label><input type="range" data-k="queue" min="0" max="200" step="5"><span class="val" data-v="queue"></span></div>
        <div class="row"><label>Reorder</label><input type="checkbox" data-k="reorder"><span class="val"></span></div>
        <div class="foot">
          <span class="status">Looking for NetSim Bridge…</span>
          <button class="resetBtn">Reset</button>
        </div>
      </div>
    `;
    root.appendChild(panel);

    const q = (sel) => panel.querySelector(sel);
    ui = {
      panel,
      dot: q('.dot'),
      status: q('.status'),
      latency: q('[data-k=latency]'), latencyVal: q('[data-v=latency]'),
      down: q('[data-k=down]'), downVal: q('[data-v=down]'),
      up: q('[data-k=up]'), upVal: q('[data-v=up]'),
      loss: q('[data-k=loss]'), lossVal: q('[data-v=loss]'),
      queue: q('[data-k=queue]'), queueVal: q('[data-v=queue]'),
      reorder: q('[data-k=reorder]'),
    };

    const presetsEl = q('.presets');
    for (const p of PRESETS) {
      const b = document.createElement('button');
      b.textContent = p.name;
      b.addEventListener('click', () => setPreset(p.name));
      presetsEl.appendChild(b);
    }

    q('.hdr').addEventListener('click', () => panel.classList.toggle('collapsed'));
    q('.resetBtn').addEventListener('click', () => {
      Object.assign(state, { latency: 0, downIdx: 0, upIdx: 0, loss: 0, queue: 0, reorder: false });
      syncUI();
      reset();
    });

    const onInput = (key, read) => (e) => {
      state[key] = read(e.target);
      syncUI();
      scheduleApply();
    };
    ui.latency.addEventListener('input', onInput('latency', (t) => +t.value));
    ui.down.addEventListener('input', onInput('downIdx', (t) => +t.value));
    ui.up.addEventListener('input', onInput('upIdx', (t) => +t.value));
    ui.loss.addEventListener('input', onInput('loss', (t) => +t.value));
    ui.queue.addEventListener('input', onInput('queue', (t) => +t.value));
    ui.reorder.addEventListener('change', onInput('reorder', (t) => t.checked));

    syncUI();
    document.documentElement.appendChild(host);

    // Detect the bridge (the content script's 'hello' fires at document_start,
    // usually before this panel mounts, so actively ping instead).
    sendToExt('ping').then((resp) => {
      if (resp.ok) {
        bridgeDetected = true;
        setStatus('idle', 'Bridge connected — no throttling');
      } else {
        setStatus('off', resp.error);
      }
    });
  }

  function unmount() {
    clearTimeout(applyTimer);
    if (host) { host.remove(); host = null; ui = null; }
  }

  window.NetSim = { mount, unmount, apply, reset, setPreset, state, PRESETS, STEPS };

  if (!window.NETSIM_NO_AUTOMOUNT) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', mount);
    } else {
      mount();
    }
  }
})();
