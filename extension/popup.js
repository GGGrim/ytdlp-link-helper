const DEFAULT_DIR = "~/Downloads";
const HOST = "ytdlp_link_helper";
const t = (key, ...subs) => chrome.i18n.getMessage(key, subs.map(String));

// Single-quote a value for POSIX shells.
const q = (s) => "'" + String(s).replace(/'/g, `'\\''`) + "'";

// Single-quote a value for PowerShell, which also accepts typographic quotes as delimiters.
const qWin = (s) => "'" + String(s).replace(/['\u2018-\u201b]/g, "$&$&") + "'";

let isWindows = false; // set when the popup opens

// Words that sites commonly put around a video title but that do not belong in a file name.
const PREFIXES = /^\s*(watch|stream|download|play|now playing|ansehen|anschauen|schauen|herunterladen)\b\s*[:\-–|]?\s*/i;
const SUFFIXES = /\s*[-–|·]\s*(watch online|online (ansehen|schauen|streamen)|stream(en)?|free|kostenlos|hd)\b.*$/i;

function cleanName(title) {
  let s = (title || "").trim();
  for (let i = 0; i < 3; i++) { // repeat, e.g. "Watch: Stream – Title"
    const before = s;
    s = s.replace(PREFIXES, "").replace(SUFFIXES, "");
    if (s === before) break;
  }
  // File extension inside the title. If a separator follows it
  // ("Name.mkv - Site name | Slogan"), the rest is the site's name: drop it too.
  s = s.replace(/\.(mp4|mkv|webm|avi|mov|m4v|ts)(\s*[-–|·]\s.*)?$/i, "")
       .replace(/[\/\\:*?"<>|\x00-\x1f]/g, "_")
       .replace(/\s+/g, " ")
       .replace(/[ .]+$/, "")
       .trim()
       .slice(0, 120);
  return s || "video";
}

// Keep a leading "~/" unquoted so the shell still expands it.
function shellPath(dir) {
  dir = (dir || "").trim() || DEFAULT_DIR;
  if (dir === "~") return "~";
  if (dir.startsWith("~/")) return dir.length > 2 ? "~/" + q(dir.slice(2)) : "~/";
  return q(dir);
}

// yt-dlp expands "~" itself. A backslash at the end would escape the closing
// quote in Windows PowerShell 5.1, so drop it, except in "D:\".
function windowsPath(dir) {
  dir = (dir || "").trim() || DEFAULT_DIR;
  return qWin(/^[a-z]:[\\/]+$/i.test(dir) ? dir.slice(0, 2) + "\\" : dir.replace(/[\\/]+$/, ""));
}

// yt-dlp expands "$NAME" and a leading "~" in output templates. Pass these
// characters as the default of an empty field, which is taken literally. The
// second, empty field keeps the number of "%" even, see ytdlp_host.py.
// Device names such as CON are not valid file names.
function windowsTemplate(name) {
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = "_" + name;
  return name.replace(/%/g, "%%").replace(/^~|\$/g, "%(_|$&)s%(_|)s") + ".%(ext)s";
}

// Same selector as in ytdlp_host.py: no fallback to another language or height.
function formatSelector({ language, height }) {
  if (!language && !height) return "";
  const h = height ? `[height=${height}]` : "";
  const l = language ? `[language=${language}]` : "";
  return `bv${h}+ba${l}/b${h}${l}` + (language ? "" : `/bv${h}`);
}

// Languages, heights and the selection per URL, kept while the popup is open.
const choices = new Map();
const reading = new Set(); // URLs the helper is reading
const errors = new Map(); // last error per URL

let infoReady = false; // the background has read the playlists
let refresh = () => {}; // draws the list again, set when the popup opens

function buildCommand(entry, name, dir) {
  // % is special in yt-dlp output templates
  const tpl = isWindows ? windowsTemplate(name) : name.replace(/%/g, "%%") + ".%(ext)s";
  const quote = isWindows ? qWin : q;
  const parts = ["yt-dlp"];
  const selector = formatSelector(choices.get(entry.url) || {});
  if (selector) parts.push("-f", quote(selector));
  if (entry.referer) parts.push("--referer", quote(entry.referer));
  parts.push("--user-agent", quote(navigator.userAgent), "-N 4", "-P", isWindows ? windowsPath(dir) : shellPath(dir),
    "-o", quote(tpl), "--", quote(entry.url));
  return parts.join(" ");
}

function flash(btn, text) {
  const old = btn.textContent;
  btn.textContent = text;
  btn.classList.add("done");
  setTimeout(() => { btn.textContent = old; btn.classList.remove("done"); }, 1500);
}

function hostError(res) {
  const err = chrome.runtime.lastError?.message;
  if (err && /not found/i.test(err)) return t(isWindows ? "hostMissingWindows" : "hostMissing");
  return err || (res && !res.ok ? res.error : "");
}

function languageName(code) {
  if (!/^[a-z]{2,3}(-|$)/i.test(code)) return code; // a track name, not a code
  try { return new Intl.DisplayNames([chrome.i18n.getUILanguage()], { type: "language" }).of(code); } catch { return code; }
}

function makeSelect(label, first, options, value, onChange) {
  const sel = document.createElement("select");
  sel.title = label;
  sel.setAttribute("aria-label", label);
  sel.append(new Option(first, ""), ...options.map(([v, text]) => new Option(text, v)));
  sel.value = value || "";
  sel.onchange = () => onChange(sel.value);
  return sel;
}

// Button that asks the helper for languages and qualities, then the selects.
function makeChooser(e) {
  const box = document.createElement("div");
  box.className = "chooser";

  const show = (c) => {
    box.textContent = "";
    if (c.languages.length > 1) {
      box.append(makeSelect(t("language"), t("languageDefault"), c.languages.map((l) => [l, languageName(l)]),
        c.language, (v) => { c.language = v; }));
    }
    if (c.heights.length > 1) {
      box.append(makeSelect(t("quality"), t("qualityBest"), c.heights.map((h) => [h, h + "p"]),
        c.height, (v) => { c.height = Number(v); }));
    }
    if (!box.childElementCount) box.textContent = t("noChoice");
  };

  if (choices.has(e.url)) {
    show(choices.get(e.url));
    return box;
  }
  const btn = document.createElement("button");
  btn.className = "secondary";
  btn.disabled = reading.has(e.url);
  btn.textContent = t(btn.disabled ? "loading" : "choose");
  btn.onclick = () => {
    errors.delete(e.url);
    reading.add(e.url);
    refresh();
    chrome.runtime.sendNativeMessage(HOST, {
      action: "formats", formatsUrl: e.url, referer: e.referer, userAgent: navigator.userAgent,
    }, (res) => {
      let err = hostError(res);
      // Helpers before 1.2.0 do not know this message and miss the "url" field.
      if (err === "Invalid stream URL") err = t("hostOutdated");
      reading.delete(e.url);
      if (err) errors.set(e.url, err);
      else choices.set(e.url, { languages: res.languages, heights: res.heights, language: "", height: 0 });
      refresh(); // the list may have been drawn again meanwhile
    });
  };
  box.append(btn);
  return box;
}

// "German, English · 1080p, 360p", as far as the playlist, its master or yt-dlp says so.
function makeInfo(e) {
  const div = document.createElement("div");
  div.className = "info";
  const { only = "", ...info } = e.info || {};
  const known = (field) => (info[field]?.length ? info[field] : choices.get(e.url)?.[field] || []);
  const languages = known("languages").map(languageName);
  const heights = known("heights").map((h) => h + "p");
  if (!languages.length && !heights.length && !infoReady && !e.checked) {
    div.textContent = t("loading");
    return div;
  }
  const add = (text, isKnown) => {
    const span = document.createElement("span");
    span.textContent = text;
    if (!isKnown) span.className = "unknown";
    div.append(span);
  };
  if (only === "video") add(t("onlyVideo"), true);
  else add(languages.join(", ") || t("languageUnknown"), languages.length);
  if (only === "audio") add(t("onlyAudio"), true);
  else add(heights.join(", ") || t("qualityUnknown"), heights.length);
  return div;
}

function makeEntry(e, sub, nameInput, dirInput) {
  const div = document.createElement("div");
  div.className = "entry" + (sub ? " sub" : "");

  const row = document.createElement("div");
  row.className = "row";
  const tag = document.createElement("span");
  tag.className = "tag" + (sub ? " sub" : "");
  tag.textContent = e.master ? "master" : e.kind === "hls" ? "playlist" : e.kind;
  const label = document.createElement("span");
  label.append(tag);
  if (e.time) { // tells apart entries that differ only in their query string
    const time = document.createElement("span");
    time.className = "time";
    time.textContent = t("loadedAt", new Date(e.time).toLocaleTimeString());
    label.append(time);
  }
  const buttons = document.createElement("span");
  const runBtn = document.createElement("button");
  runBtn.textContent = t("run");
  const copyBtn = document.createElement("button");
  copyBtn.className = "secondary";
  copyBtn.textContent = t("copy");
  buttons.append(runBtn, " ", copyBtn);
  row.append(label, buttons);

  const url = document.createElement("div");
  url.className = "url";
  const u = new URL(e.url);
  url.textContent = u.host + u.pathname + (e.referer ? "\nReferer: " + e.referer : "");

  const errBox = document.createElement("div");
  errBox.className = "err";
  errBox.hidden = true;
  const showError = (err) => {
    if (err) errors.set(e.url, err);
    else errors.delete(e.url);
    errBox.textContent = err ? t("error", err) : "";
    errBox.hidden = !err;
  };
  showError(errors.get(e.url));

  copyBtn.onclick = async () => {
    await navigator.clipboard.writeText(buildCommand(e, cleanName(nameInput.value), dirInput.value));
    flash(copyBtn, t("copied"));
  };

  runBtn.onclick = () => {
    showError("");
    const { language = "", height = 0 } = choices.get(e.url) || {};
    chrome.runtime.sendNativeMessage(HOST, {
      url: e.url,
      referer: e.referer,
      userAgent: navigator.userAgent,
      dir: dirInput.value.trim() || DEFAULT_DIR,
      name: cleanName(nameInput.value),
      language,
      height,
    }, (res) => {
      const err = hostError(res);
      if (err) showError(err);
      else flash(runBtn, t("started"));
    });
  };

  div.append(row, makeInfo(e), url);
  if (e.kind !== "video") div.append(makeChooser(e)); // a file is a single version
  div.append(errBox);
  return div;
}

function render(entries, nameInput, dirInput, added = []) {
  const list = document.getElementById("list");
  const wasOpen = list.querySelector("details")?.open;
  list.textContent = "";
  document.getElementById("empty").hidden = entries.length > 0;

  const isMain = (e) => e.master || e.kind !== "hls";
  const masters = entries.filter(isMain);
  const others = entries.filter((e) => !isMain(e));
  const main = masters.length ? masters : others;
  const rest = masters.length ? others : [];

  main.slice().reverse().forEach((e) => list.appendChild(makeEntry(e, false, nameInput, dirInput)));
  if (rest.length) {
    const det = document.createElement("details");
    det.open = wasOpen || rest.some((e) => added.includes(e.url)); // do not hide new finds
    const sum = document.createElement("summary");
    sum.textContent = t("more", rest.length);
    det.appendChild(sum);
    rest.slice().reverse().forEach((e) => det.appendChild(makeEntry(e, true, nameInput, dirInput)));
    list.appendChild(det);
  }
}

(async () => {
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });

  isWindows = (await chrome.runtime.getPlatformInfo()).os === "win";
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const nameInput = document.getElementById("name");
  const dirInput = document.getElementById("dir");
  const { downloadDir } = await chrome.storage.local.get("downloadDir");
  dirInput.value = downloadDir || DEFAULT_DIR;
  dirInput.addEventListener("input", () => {
    chrome.storage.local.set({ downloadDir: dirInput.value.trim() });
  });
  nameInput.value = cleanName(tab?.title);

  const k = `tab_${tab.id}`;
  let entries = (await chrome.storage.session.get(k))[k] || [];
  refresh = () => render(entries, nameInput, dirInput);
  infoReady = entries.every((e) => e.checked);
  refresh();

  // A page from before the extension was loaded or updated: what it has loaded
  // until then is not known. Pages without access, e.g. settings, give no hint.
  chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => (globalThis.linkHelperReady ? performance.timeOrigin : 0) })
    .then(async ([{ result }]) => {
      const { loadedAt = 0 } = await chrome.storage.session.get("loadedAt");
      document.getElementById("stale").hidden = result > loadedAt;
    }, () => {});

  const status = document.getElementById("status");
  const rescanBtn = document.getElementById("rescan");
  rescanBtn.onclick = async () => {
    rescanBtn.disabled = true;
    status.textContent = "";
    try {
      const { error } = await chrome.runtime.sendMessage({ type: "rescan", tabId: tab.id });
      if (error) throw new Error(error);
      const shown = entries.map((e) => e.url);
      entries = (await chrome.storage.session.get(k))[k] || [];
      const added = entries.map((e) => e.url).filter((url) => !shown.includes(url));
      render(entries, nameInput, dirInput, added);
      status.textContent = added.length ? t("rescanFound", added.length) : t("rescanNothing");
    } catch (e) {
      status.textContent = t("error", e.message);
    }
    rescanBtn.disabled = false;
  };

  document.getElementById("clear").onclick = async () => {
    status.textContent = "";
    await chrome.storage.session.remove(k);
    chrome.action.setBadgeText({ tabId: tab.id, text: "" });
    entries = [];
    render(entries, nameInput, dirInput);
  };

  // Sort master playlists from single qualities and read languages and sizes.
  // This may take up to 5 s, so the list is shown before.
  if (!infoReady) {
    await chrome.runtime.sendMessage({ type: "classify", tabId: tab.id }).catch(() => {});
    infoReady = true;
    entries = (await chrome.storage.session.get(k))[k] || [];
    refresh();
  }
})();
