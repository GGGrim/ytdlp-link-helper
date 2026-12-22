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

function buildCommand(entry, name, dir) {
  // % is special in yt-dlp output templates
  const tpl = isWindows ? windowsTemplate(name) : name.replace(/%/g, "%%") + ".%(ext)s";
  const quote = isWindows ? qWin : q;
  const parts = ["yt-dlp"];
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

function makeEntry(e, sub, nameInput, dirInput) {
  const div = document.createElement("div");
  div.className = "entry" + (sub ? " sub" : "");

  const row = document.createElement("div");
  row.className = "row";
  const tag = document.createElement("span");
  tag.className = "tag" + (sub ? " sub" : "");
  tag.textContent = e.master ? "master" : "playlist";
  const buttons = document.createElement("span");
  const runBtn = document.createElement("button");
  runBtn.textContent = t("run");
  const copyBtn = document.createElement("button");
  copyBtn.className = "secondary";
  copyBtn.textContent = t("copy");
  buttons.append(runBtn, " ", copyBtn);
  row.append(tag, buttons);

  const url = document.createElement("div");
  url.className = "url";
  const u = new URL(e.url);
  url.textContent = u.host + u.pathname + (e.referer ? "\nReferer: " + e.referer : "");

  const errBox = document.createElement("div");
  errBox.className = "err";
  errBox.hidden = true;

  copyBtn.onclick = async () => {
    await navigator.clipboard.writeText(buildCommand(e, cleanName(nameInput.value), dirInput.value));
    flash(copyBtn, t("copied"));
  };

  runBtn.onclick = () => {
    errBox.hidden = true;
    chrome.runtime.sendNativeMessage(HOST, {
      url: e.url,
      referer: e.referer,
      userAgent: navigator.userAgent,
      dir: dirInput.value.trim() || DEFAULT_DIR,
      name: cleanName(nameInput.value),
    }, (res) => {
      let err = chrome.runtime.lastError?.message;
      if (err && /not found/i.test(err)) err = t(isWindows ? "hostMissingWindows" : "hostMissing");
      if (!err && res && !res.ok) err = res.error;
      if (err) {
        errBox.textContent = t("error", err);
        errBox.hidden = false;
      } else {
        flash(runBtn, t("started"));
      }
    });
  };

  div.append(row, url, errBox);
  return div;
}

function render(entries, nameInput, dirInput) {
  const list = document.getElementById("list");
  list.textContent = "";
  document.getElementById("empty").hidden = entries.length > 0;

  const masters = entries.filter((e) => e.master);
  const others = entries.filter((e) => !e.master);
  const main = masters.length ? masters : others;
  const rest = masters.length ? others : [];

  main.slice().reverse().forEach((e) => list.appendChild(makeEntry(e, false, nameInput, dirInput)));
  if (rest.length) {
    const det = document.createElement("details");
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
  const entries = (await chrome.storage.session.get(k))[k] || [];
  render(entries, nameInput, dirInput);

  document.getElementById("clear").onclick = async () => {
    await chrome.storage.session.remove(k);
    chrome.action.setBadgeText({ tabId: tab.id, text: "" });
    render([], nameInput, dirInput);
  };
})();
