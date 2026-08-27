// NetSim Bridge — service worker.
// Attaches the debugger to the requesting tab and applies
// Network.emulateNetworkConditions (latency, throughput, and the Chrome 124+
// WebRTC packet loss / queue / reordering parameters).

const SOURCE_EXT = 'sw-netsim-ext';
const CDP_VERSION = '1.3';

function attach(tabId) {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, CDP_VERSION, () => {
      const err = chrome.runtime.lastError;
      // "Already attached" may be us (fine — commands will work) or DevTools
      // (commands will fail with a clear error we map below).
      if (!err || /already attached/i.test(err.message)) resolve();
      else reject(new Error(err.message));
    });
  });
}

function detach(tabId) {
  return new Promise((resolve) => {
    chrome.debugger.detach({ tabId }, () => {
      void chrome.runtime.lastError; // ignore "not attached"
      resolve();
    });
  });
}

function send(tabId, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params || {}, (result) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(result);
    });
  });
}

function friendly(err) {
  const m = String((err && err.message) || err);
  if (/already attached|is not attached/i.test(m)) {
    return 'Another debugger is attached to this tab (probably DevTools). Close DevTools on this tab and try again.';
  }
  return m;
}

async function applyConditions(tabId, c) {
  await attach(tabId);
  await send(tabId, 'Network.enable');

  const base = {
    offline: false,
    latency: Math.max(0, Number(c.latency) || 0),
    downloadThroughput: c.downloadThroughput > 0 ? c.downloadThroughput : -1,
    uploadThroughput: c.uploadThroughput > 0 ? c.uploadThroughput : -1,
  };

  // Packet params are experimental (Chrome 124+) and apply to WebRTC only.
  // Omit them when unset so older Chromes don't reject the whole call.
  const params = { ...base };
  if (c.packetLoss > 0) params.packetLoss = Math.min(100, Number(c.packetLoss));
  if (c.packetQueueLength > 0) params.packetQueueLength = Number(c.packetQueueLength);
  if (c.packetReordering) params.packetReordering = true;

  try {
    await send(tabId, 'Network.emulateNetworkConditions', params);
    return { ok: true, applied: params };
  } catch (e) {
    if (/invalid parameter/i.test(String(e.message)) && params !== base) {
      await send(tabId, 'Network.emulateNetworkConditions', base);
      return {
        ok: true,
        applied: base,
        warning: 'This Chrome does not support packet loss/reorder (needs 124+). Applied latency/throughput only.',
      };
    }
    throw e;
  }
}

async function reset(tabId) {
  try {
    await send(tabId, 'Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  } catch (e) {
    // If we were never attached there is nothing to clear.
  }
  await detach(tabId); // detaching also clears emulation and removes the infobar
  return { ok: true, reset: true };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  if (!tabId) {
    sendResponse({ ok: false, error: 'Message did not come from a tab' });
    return false;
  }
  (async () => {
    try {
      if (msg.type === 'ping') {
        sendResponse({ ok: true, type: 'pong' });
      } else if (msg.type === 'apply') {
        sendResponse(await applyConditions(tabId, msg.conditions || {}));
      } else if (msg.type === 'reset') {
        sendResponse(await reset(tabId));
      } else {
        sendResponse({ ok: false, error: 'Unknown message type: ' + msg.type });
      }
    } catch (e) {
      sendResponse({ ok: false, error: friendly(e) });
    }
  })();
  return true; // keep the message channel open for the async response
});

// User clicked "Cancel" on the debugging infobar, or the target went away —
// emulation is cleared by Chrome; tell the panel so its UI can reflect that.
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId) {
    chrome.tabs
      .sendMessage(source.tabId, { source: SOURCE_EXT, type: 'detached', reason })
      .catch(() => {});
  }
});
