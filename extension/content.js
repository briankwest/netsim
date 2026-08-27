// NetSim Bridge — content script.
// Relays messages between the page's NetSim panel (window.postMessage) and the
// extension service worker (chrome.runtime messaging). No page code can reach
// chrome.debugger directly; this is the only crossing point.

const SOURCE_PAGE = 'sw-netsim';      // messages FROM the page panel
const SOURCE_EXT = 'sw-netsim-ext';   // messages TO the page panel

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const msg = event.data;
  if (!msg || msg.source !== SOURCE_PAGE || !msg.type) return;

  chrome.runtime
    .sendMessage({ type: msg.type, conditions: msg.conditions })
    .then((resp) => {
      window.postMessage({ source: SOURCE_EXT, id: msg.id, ...(resp || { ok: false, error: 'Empty response from extension' }) }, '*');
    })
    .catch((err) => {
      window.postMessage({ source: SOURCE_EXT, id: msg.id, ok: false, error: String((err && err.message) || err) }, '*');
    });
});

// Push events from the service worker (e.g. debugger detached) through to the page.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.source === SOURCE_EXT) {
    window.postMessage(msg, '*');
  }
});

// Announce presence so a panel that mounts later can also detect us passively.
window.postMessage({ source: SOURCE_EXT, type: 'hello' }, '*');
