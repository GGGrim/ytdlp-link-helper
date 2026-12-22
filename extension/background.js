// Records every .m3u8 request per tab, together with its Referer.
const key = (tabId) => `tab_${tabId}`;
let queue = Promise.resolve(); // serialise storage writes so no entry gets lost

function enqueue(fn) {
  queue = queue.then(fn).catch((e) => console.error(e));
  return queue;
}

function addEntry(tabId, entry) {
  return enqueue(async () => {
    const k = key(tabId);
    const list = (await chrome.storage.session.get(k))[k] || [];
    if (list.some((e) => e.url === entry.url)) return;
    list.push(entry);
    await chrome.storage.session.set({ [k]: list });
    const masters = list.filter((e) => e.master).length;
    chrome.action.setBadgeText({ tabId, text: String(masters || list.length) });
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#2e7d32" });
  });
}

function clearTab(tabId) {
  return enqueue(async () => {
    await chrome.storage.session.remove(key(tabId));
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
  });
}

chrome.webRequest.onSendHeaders.addListener(
  (d) => {
    if (d.tabId < 0) return;
    let path;
    try { path = new URL(d.url).pathname; } catch { return; }
    if (!/\.m3u8$/i.test(path)) return;
    const ref = (d.requestHeaders || []).find((h) => h.name.toLowerCase() === "referer");
    const referer = ref?.value || (d.initiator ? d.initiator + "/" : "");
    addEntry(d.tabId, {
      url: d.url,
      referer,
      master: /master\.m3u8$/i.test(path),
      time: Date.now(),
    });
  },
  { urls: ["<all_urls>"] },
  ["requestHeaders", "extraHeaders"]
);

// New page in the tab -> forget the old entries
chrome.webRequest.onBeforeRequest.addListener(
  (d) => { if (d.tabId >= 0) clearTab(d.tabId); },
  { urls: ["<all_urls>"], types: ["main_frame"] }
);

chrome.tabs.onRemoved.addListener((tabId) => clearTab(tabId));
