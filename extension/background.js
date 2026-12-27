// Records playlists and video files per tab, together with their Referer.
const key = (tabId) => `tab_${tabId}`;
let queue = Promise.resolve(); // serialise storage writes so no entry gets lost

function enqueue(fn) {
  queue = queue.then(fn).catch((e) => console.error(e));
  return queue;
}

// What a response is: "hls", "dash", "video" (a complete file) or "".
function mediaKind(url, contentType = "", isMediaElement = false) {
  let path;
  try { path = new URL(url).pathname; } catch { return ""; }
  if (/\.m3u8$/i.test(path) || /mpegurl/i.test(contentType)) return "hls";
  if (/\.mpd$/i.test(path) || /dash\+xml/i.test(contentType)) return "dash";
  // Only what a <video> element loads itself. Files fetched by scripts are
  // usually segments of a stream.
  if (isMediaElement && !/\.(ts|m4s|aac|vtt)$/i.test(path)
      && (/^video\/(?!mp2t)/i.test(contentType) || /\.(mp4|m4v|webm|mov|mkv)$/i.test(path))) return "video";
  return "";
}

// First guess by name; classify() looks into the playlist later.
const isMaster = (url) => /master\.m3u8$/i.test(new URL(url).pathname);
const isMain = (e) => e.master || e.kind !== "hls";

// Adds entries to the tab's list, which is kept in the order of last use. A
// known URL that is loaded again (e.g. after switching the language back)
// moves to the end.
function addEntries(tabId, entries) {
  return enqueue(async () => {
    const k = key(tabId);
    const list = (await chrome.storage.session.get(k))[k] || [];
    for (const entry of entries) {
      const known = list.find((e) => e.url === entry.url);
      if (known) known.time = Math.max(known.time, entry.time);
      else list.push(entry);
    }
    if (!list.length) return;
    list.sort((x, y) => x.time - y.time);
    await chrome.storage.session.set({ [k]: list });
    const masters = list.filter(isMain).length;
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

const referers = new Map(); // requestId -> Referer, until the response starts
const ownRequests = new Set(); // URLs that classify() is about to load, one request each
const ownIds = new Set(); // requestIds of these requests

chrome.webRequest.onSendHeaders.addListener(
  (d) => {
    if (d.tabId < 0) return;
    if (ownIds.has(d.requestId)) return; // redirect of an own request
    if (ownRequests.delete(d.url)) { // the player's own requests still count
      ownIds.add(d.requestId);
      return;
    }
    const ref = (d.requestHeaders || []).find((h) => h.name.toLowerCase() === "referer");
    const referer = ref?.value || (d.initiator?.startsWith("http") ? d.initiator + "/" : "");
    referers.set(d.requestId, referer);
    // Known by its address: do not wait for the response.
    const kind = mediaKind(d.url);
    if (kind) addEntries(d.tabId, [{ url: d.url, referer, kind, frameId: d.frameId, master: kind === "hls" && isMaster(d.url), time: Date.now() }]);
  },
  { urls: ["<all_urls>"] },
  ["requestHeaders", "extraHeaders"]
);

chrome.webRequest.onResponseStarted.addListener(
  (d) => {
    const referer = referers.get(d.requestId) ?? (d.initiator?.startsWith("http") ? d.initiator + "/" : "");
    referers.delete(d.requestId);
    if (ownIds.delete(d.requestId) || d.tabId < 0 || d.statusCode >= 400 || mediaKind(d.url)) return;
    const type = (d.responseHeaders || []).find((h) => h.name.toLowerCase() === "content-type")?.value;
    const kind = mediaKind(d.url, type, d.type === "media");
    if (kind) addEntries(d.tabId, [{ url: d.url, referer, kind, frameId: d.frameId, master: false, time: Date.now() }]);
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

chrome.webRequest.onErrorOccurred.addListener((d) => { referers.delete(d.requestId); ownIds.delete(d.requestId); }, { urls: ["<all_urls>"] });

// New page in the tab -> forget the old entries
chrome.webRequest.onBeforeRequest.addListener(
  (d) => { if (d.tabId >= 0) clearTab(d.tabId); },
  { urls: ["<all_urls>"], types: ["main_frame"] }
);

// Fires when the extension is installed, updated or reloaded, which also
// empties the stored lists, see popup.js.
chrome.runtime.onInstalled.addListener(() => { chrome.storage.session.set({ loadedAt: Date.now() }); });

chrome.tabs.onRemoved.addListener((tabId) => clearTab(tabId));

// Runs in every frame of the page: lists what the frame has loaded so far.
function collectResources() {
  performance.setResourceTimingBufferSize(5000); // see prepare.js
  const own = globalThis.ownFetches || []; // see readMedia()
  const found = performance.getEntriesByType("resource")
    .filter((r) => !own.some((o) => o.url === r.name && r.startTime >= o.start && r.startTime <= o.end))
    .map((r) => ({
      url: r.name, type: r.contentType || "", media: r.initiatorType === "video", time: performance.timeOrigin + r.startTime,
    }));
  for (const el of document.querySelectorAll("video, video source")) {
    const url = el.currentSrc || el.src;
    if (url) found.push({ url, type: "", media: true, time: 0 });
  }
  // Same Referer as browsers send by default: the full address to the own
  // server, only the origin to others.
  const page = location.href.split("#")[0];
  const referer = (url) => {
    if (self.origin === "null") return "";
    return page.startsWith("http") && new URL(url).origin === self.origin ? page : self.origin + "/";
  };
  return found.filter((r) => /^https?:/i.test(r.url)).map((r) => ({ ...r, referer: referer(r.url) }));
}

// Runs in a frame: reads playlists the way the player there does, so that
// origin and Referer fit. Resolves per entry to null (nothing learned) or
// { master, info, children }. info is { languages, heights, only }, with only
// = "audio" or "video" if the other part is missing. children holds the info
// of the single playlists that a master names, by URL.
async function readMedia(entries) {
  const uniq = (list) => [...new Set(list.filter(Boolean))];
  const down = (list) => uniq(list).sort((x, y) => y - x);
  const lang = (l) => (l && l !== "und" ? l : "");

  function parseHls(text, base) {
    const attrs = (line) => Object.fromEntries([...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)]
      .map((m) => [m[1], m[2].replace(/^"|"$/g, "")]));
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const audio = lines.filter((l) => l.startsWith("#EXT-X-MEDIA:")).map(attrs).filter((m) => m.TYPE === "AUDIO");
    const children = {};
    for (const m of audio) {
      if (m.URI) children[new URL(m.URI, base).href] = { languages: uniq([lang(m.LANGUAGE) || m.NAME]), heights: [], only: "audio" };
    }
    const heights = [];
    lines.forEach((line, i) => {
      if (!line.startsWith("#EXT-X-STREAM-INF:")) return;
      const v = attrs(line);
      const height = Number(v.RESOLUTION?.split("x")[1]) || 0;
      heights.push(height);
      const uri = lines.slice(i + 1).find((l) => l && !l.startsWith("#"));
      if (!uri) return;
      const group = audio.filter((m) => m["GROUP-ID"] === v.AUDIO);
      const separate = group.length > 0 && group.every((m) => m.URI);
      children[new URL(uri, base).href] = {
        languages: separate ? [] : uniq(group.filter((m) => !m.URI).map((m) => lang(m.LANGUAGE) || m.NAME)),
        heights: down([height]),
        only: separate ? "video" : "",
      };
    });
    return {
      master: heights.length > 0,
      info: heights.length ? { languages: uniq(audio.map((m) => lang(m.LANGUAGE) || m.NAME)), heights: down(heights), only: "" } : null,
      children,
    };
  }

  function parseDash(text) {
    const sets = [...new DOMParser().parseFromString(text, "text/xml").querySelectorAll("AdaptationSet")];
    const isAudio = (el) => /audio/.test([el.getAttribute("contentType"), el.getAttribute("mimeType"),
      el.querySelector("Representation")?.getAttribute("mimeType")].join(" "));
    return {
      master: false,
      info: {
        languages: uniq(sets.filter(isAudio).map((el) => lang(el.getAttribute("lang")))),
        heights: down(sets.flatMap((el) => [...el.querySelectorAll("Representation")]
          .map((r) => Number(r.getAttribute("height") || el.getAttribute("height"))))),
        only: "",
      },
      children: {},
    };
  }

  const own = globalThis.ownFetches ||= [];
  return Promise.all(entries.map(async ({ url, kind }) => {
    if (kind === "video") { // the player knows the size, but not the language
      const el = [...document.querySelectorAll("video")].find((v) => v.currentSrc === url && v.videoHeight);
      return el ? { master: false, info: { languages: [], heights: [el.videoHeight], only: "" }, children: {} } : null;
    }
    const note = { url, start: performance.now(), end: Infinity };
    own.push(note);
    try {
      const res = await fetch(url, { cache: "force-cache", signal: AbortSignal.timeout(5000) });
      const text = res.ok ? await res.text() : "";
      if (kind === "dash") return /<MPD/.test(text) ? parseDash(text) : null;
      return text.trimStart().startsWith("#EXTM3U") ? parseHls(text, res.url || url) : null;
    } catch {
      return null;
    } finally {
      note.end = performance.now();
    }
  }));
}

// Finds out which playlists are master playlists, and what the entries
// contain. The name does not tell: many sites use index.m3u8 or something else.
async function classify(tabId) {
  const k = key(tabId);
  await queue;
  const open = ((await chrome.storage.session.get(k))[k] || []).filter((e) => !e.checked).slice(-20);
  const result = new Map();
  await Promise.all([...new Set(open.map((e) => e.frameId))].map(async (frameId) => {
    const entries = open.filter((e) => e.frameId === frameId).map(({ url, kind }) => ({ url, kind }));
    entries.forEach((e) => { if (e.kind !== "video") ownRequests.add(e.url); });
    try {
      const [{ result: read }] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: readMedia, args: [entries] });
      entries.forEach((e, i) => result.set(e.url, read?.[i] ?? null));
    } catch { /* frame is gone: keep the guess */ }
    entries.forEach((e) => ownRequests.delete(e.url));
  }));
  if (!result.size) return;
  await enqueue(async () => {
    const list = (await chrome.storage.session.get(k))[k];
    if (!list) return;
    for (const e of list) {
      if (!result.has(e.url)) continue;
      const read = result.get(e.url);
      // A video may just not have started yet: ask again next time.
      e.checked = Boolean(read) || e.kind !== "video";
      if (!read) continue;
      e.master = read.master;
      e.info = read.info || e.info;
      e.children = read.children;
    }
    // A single playlist does not name its language or size, its master does.
    const children = Object.assign({}, ...list.map((e) => e.children));
    for (const e of list) e.info ||= children[e.url];
    await chrome.storage.session.set({ [k]: list });
    chrome.action.setBadgeText({ tabId, text: String(list.filter(isMain).length || list.length) });
  });
}

// Searches the page itself, on request from the popup.
async function rescan(tabId) {
  const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: collectResources });
  const entries = frames.flatMap(({ result, frameId }) => (result || []).flatMap(({ url, type, media, referer, time }) => {
    const kind = mediaKind(url, type, media);
    return kind ? [{ url, referer, kind, frameId, master: kind === "hls" && isMaster(url), time }] : [];
  }));
  await addEntries(tabId, entries);
  await classify(tabId);
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  const action = { rescan, classify }[msg?.type];
  if (!action) return;
  action(msg.tabId).then(() => reply({}), (e) => reply({ error: e.message }));
  return true; // reply later
});
