import { byName, escape, tagColorHex } from "./library-ui.js";
import { languageName } from "./pack-catalog.js";

export const tagColors = ["#ffd43b", "#ff6fae", "#4dabf7", "#51cf66", "#6741d9"];
export const accents = ["#ff8a5c", "#7cc4ff", "#b9a2ff", "#5fd6b0"];

/** Black or white, whichever contrasts more with the given colour. */
export function textOn(hex) {
  const [r, g, b] = [1, 3, 5].map(at => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? "#000000" : "#ffffff";
}

const icon = (path, fill = "") => `<svg class="${fill}" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
export const icons = {
  play: icon("M8 5l11 7-11 7z", "fill"), pause: icon("M8 5h3v14H8zM14 5h3v14h-3z", "fill"),
  mic: icon("M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6"),
  trash: icon("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"), check: icon("M5 12.5l4.5 4.5L19 7.5"),
  back: icon("M15 5l-7 7 7 7"), next: icon("M9 5l7 7-7 7"), gear: icon("M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4"),
};

export const clock = seconds =>
  `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
function when(stamp) {
  const date = new Date(stamp).toDateString();
  if (date === new Date().toDateString()) return `Today, ${time.format(stamp)}`;
  if (date === new Date(Date.now() - 86400000).toDateString()) return "Yesterday";
  return day.format(stamp);
}

// data-color is painted after rendering: the app's CSP forbids style attributes.
const colorOf = tag => tagColorHex(tag.color) || "#9a9db0";
const tagChip = tag => `<span class="tag" data-color="${colorOf(tag)}">${escape(tag.name)}</span>`;
const tagsOf = (library, note) =>
  note.tagIds.map(id => library.tags.find(tag => tag.id === id)).filter(Boolean).sort(byName);
const words = text => text.split(/\s+/).filter(Boolean).length;

const bar = (back, right = "<span></span>") => `<div class="bar">${back
  ? `<a class="icon" href="${back}" aria-label="Back">${icons.back}</a>` : "<span></span>"}${right}</div>`;
const link = (href, label, value = "") =>
  `<a class="item" href="${href}"><span class="grow">${label}</span><span class="dim">${value}</span>${icons.next}</a>`;

export function rows({ library, query, filter }) {
  const needle = query.trim().toLowerCase();
  const shown = library.recordings.filter(note => (!filter || note.tagIds.includes(filter)) &&
    (!needle || `${note.title} ${note.transcript}`.toLowerCase().includes(needle)));
  return shown.map(note => `<div class="row">
    <a class="play" href="#note/${note.id}" ${note.duration ? 'data-do="autoplay"' : ""} aria-label="Open ${escape(note.title)}">${note.duration ? icons.play : icons.next}</a>
    <a class="grow" href="#note/${note.id}"><b>${escape(note.title)}</b><span>${when(note.createdAt)}${tagsOf(library, note).map(tagChip).join("")}</span></a>
    <span class="dim">${note.duration ? clock(note.duration) : "text"}</span></div>`).join("")
    || '<p class="empty">No matching notes.</p>';
}

export const views = {
  home(context) {
    const { library, filter, query, ready } = context;
    const header = `${bar(null, `<a class="icon" href="#settings" aria-label="Settings">${icons.gear}</a>`)}<h1>Notes</h1>`;
    const mic = `<button class="mic" data-do="record" aria-label="Record a note" ${ready ? "" : "disabled"}>${icons.mic}</button>`;
    if (!library.recordings.length) {
      return `${header}<div class="body"><p class="empty">Nothing yet.<br>Tap the mic and talk.<br>Your words stay on this device.</p></div>${mic}`;
    }
    return `${header}<div class="body has-mic">
      <input class="field" id="search" type="search" placeholder="Search" aria-label="Search notes" value="${escape(query)}">
      <div class="chips">${[...library.tags].sort(byName).map(tag => `<button class="tag" data-color="${colorOf(tag)}"
        data-do="filter" data-id="${tag.id}" aria-pressed="${filter === tag.id}">${escape(tag.name)}</button>`).join("")}</div>
      <div id="rows">${rows(context)}</div></div>${mic}`;
  },

  note({ library, sheet, playing, at, speed }, id) {
    const note = library.recordings.find(item => item.id === id);
    if (!note) return `${bar("#home")}<p class="empty">This note was deleted.</p>`;
    const tags = [...library.tags].sort(byName);
    return `${bar("#home", '<button class="pill" data-do="copy">Copy</button>')}
      <div class="body">
        <h1 class="title" contenteditable="plaintext-only" data-field="title" aria-label="Title">${escape(note.title)}</h1>
        <div class="dim note-meta">${when(note.createdAt)} · ${languageName(note.language)} · ${words(note.transcript)} words</div>
        <div class="chips">${tagsOf(library, note).map(tag => `<a href="#tag/${tag.id}">${tagChip(tag)}</a>`).join("")}<button class="chip" data-do="sheet">+ Tag</button></div>
        <div class="transcript" contenteditable="plaintext-only" dir="auto" data-field="transcript" aria-label="Transcript">${escape(note.transcript)}</div>
      </div>
      <div class="player">
        ${note.duration ? `<input type="range" id="seek" min="0" max="${note.duration}" step="0.1" value="${at}" aria-label="Position">
          <div class="controls dim"><span id="at">${clock(at)}</span><span>${clock(note.duration)}</span></div>` : ""}
        <div class="controls"><button class="icon danger" data-do="delete" aria-label="Delete note">${icons.trash}</button>
        ${note.duration ? `<button class="main" data-do="play" aria-label="${playing ? "Pause" : "Play"}">${playing ? icons.pause : icons.play}</button>
          <button class="pill" data-do="speed">${speed}×</button>` : '<span class="dim">Audio removed</span><span></span>'}</div>
      </div>
      ${sheet ? `<div class="sheet" data-do="close"><div role="dialog" aria-label="Tags">
        <h2>Tags on this note</h2>
        <div class="group">${tags.map(tag => `<button class="item" data-do="toggle" data-id="${tag.id}" aria-pressed="${note.tagIds.includes(tag.id)}">
          <span class="grow">${tagChip(tag)}</span>${note.tagIds.includes(tag.id) ? icons.check : ""}</button>`).join("")}</div>
        <input class="field spaced" id="newtag" placeholder="New tag, then Enter" aria-label="New tag" maxlength="80">
        ${note.duration ? '<h2>Audio</h2><div class="group"><button class="item danger" data-do="dropaudio">Remove audio, keep text</button></div>' : ""}
      </div></div>` : ""}`;
  },

  tags({ library }) {
    const count = tag => library.recordings.filter(note => note.tagIds.includes(tag.id)).length;
    return `${bar("#settings")}<h1>Tags</h1><div class="body">
      <div class="group">${[...library.tags].sort(byName).map(tag => link(`#tag/${tag.id}`, tagChip(tag), count(tag))).join("")
        || '<p class="item dim">No tags yet.</p>'}</div>
      <input class="field spaced" id="addtag" placeholder="New tag, then Enter" aria-label="New tag" maxlength="80"></div>`;
  },

  tag({ library }, id) {
    const tag = library.tags.find(item => item.id === id);
    if (!tag) return `${bar("#tags")}<p class="empty">This tag no longer exists.</p>`;
    const others = library.tags.filter(item => item !== tag).sort(byName);
    return `${bar("#tags")}<h1>${escape(tag.name)}</h1><div class="body">
      <h2>Name</h2><input class="field" id="rename" value="${escape(tag.name)}" aria-label="Tag name" maxlength="80">
      <h2>Color</h2><div class="chips">${tagColors.map(color => `<button class="swatch" data-do="color" data-color="${color}"
        aria-label="Color ${color}" aria-pressed="${colorOf(tag).toLowerCase() === color}"></button>`).join("")}</div>
      ${others.length ? `<h2>Merge into</h2><div class="group">${others.map(other => `<button class="item" data-do="merge" data-id="${other.id}">
        <span class="grow">${tagChip(other)}</span>${icons.next}</button>`).join("")}</div>` : ""}
      <h2>Notes keep their text</h2><div class="group"><button class="item danger" data-do="deltag">Delete tag</button></div></div>`;
  },

  settings({ library, language, theme, accent }) {
    const themes = ["dark", "light"].map(value => `<button data-do="theme" data-value="${value}" aria-pressed="${theme === value}">${value === "dark" ? "Dark" : "Light"}</button>`).join("");
    const swatches = accents.map(color => `<button class="swatch" data-do="accent" data-color="${color}" aria-label="Accent ${color}" aria-pressed="${accent === color}"></button>`).join("");
    const audio = library.recordings.filter(note => note.duration).length;
    return `${bar("#home")}<h1>Settings</h1><div class="body">
      <h2>Dictation</h2><div class="group">${link("#languages", "Language", escape(languageName(language)))}${/Android/.test(navigator.userAgent) ? "" : `<div class="item"><span class="grow">Start or stop</span><span class="dim">⌘ / Ctrl + Enter</span></div>`}</div>
      <h2>Appearance</h2><div class="group"><div class="item"><span class="grow">Theme</span><div class="seg">${themes}</div></div><div class="item"><span class="grow">Accent</span><div class="seg">${swatches}</div></div></div>
      <h2>Library</h2><div class="group">${link("#tags", "Tags", library.tags.length)}<button class="item" data-do="export" ${library.recordings.length ? "" : "disabled"}><span class="grow">Export notes as JSON</span><span class="dim">Text and tags</span></button><button class="item danger" data-do="dropall" ${audio ? "" : "disabled"}><span class="grow">Delete all audio, keep text</span><span class="dim">${audio} notes</span></button></div>
      <h2>About</h2><div class="group"><div class="item"><span class="grow">Version</span><span class="dim">0.1.1</span></div>${link("#about", "Privacy and licenses")}</div></div>`;
  },

  languages({ packs, language, downloading }) {
    const installed = packs.filter(pack => pack.installed).flatMap(pack => pack.languages);
    const sorted = [...packs].sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name));
    return `${bar("#settings")}<h1>Language</h1><div class="body">
      <h2>On this device</h2><div class="group">${installed.map(code => `<button class="item" data-do="language" data-value="${escape(code)}" aria-pressed="${language === code}">
        <span class="grow">${escape(languageName(code))}</span>${language === code ? icons.check : ""}</button>`).join("")}</div>
      <h2>Language packs</h2><div class="group">${sorted.map(pack => `<div class="item"><span class="grow"><b>${escape(pack.name)}</b>
        <span ${downloading === pack.id ? 'id="progress"' : ""}>${pack.bundled ? "Built in" : `${(pack.size / 1e6).toFixed(1)} MB`}</span></span>
        ${pack.bundled ? "" : `<button class="pill" data-do="pack" data-id="${escape(pack.id)}" ${downloading ? "disabled" : ""}>${downloading === pack.id ? "Working…" : pack.installed ? "Remove" : "Download"}</button>`}</div>`).join("")}</div></div>`;
  },

  about() {
    return `${bar("#settings")}<h1>Privacy</h1><div class="body"><p class="transcript">Your audio and text stay on this device. There is no account and no cloud transcription. The app connects to the internet only when you download a language pack.</p>
      <h2>Built with</h2><div class="group"><div class="item"><span class="grow">TinyASR engine and models</span><span class="dim">Apache 2.0</span></div><div class="item"><span class="grow">Silero VAD</span><span class="dim">MIT</span></div></div></div>`;
  },

  record({ phase, message }) {
    const label = { preparing: "Opening the microphone…", recording: "Listening", finishing: "Finishing…", saving: "Saving…", unsaved: message, failed: message }[phase] ?? "";
    const main = phase === "failed" ? '<button class="done" data-do="leave">Back to notes</button>'
      : phase === "unsaved" ? '<button class="done" data-do="retry">Try saving again</button>'
      : `<button class="done" data-do="stop" ${phase === "recording" ? "" : "disabled"}>Save note</button>`;
    return `<div class="recorder ${phase === "recording" ? "listening" : ""}"><div class="status" role="status"><i></i><span id="state">${escape(label)}</span><span id="time" role="timer">00:00</span></div>
      <div id="live" dir="auto" aria-live="polite"></div><div id="wave" aria-hidden="true">${"<i></i>".repeat(48)}</div>${main}
      ${phase === "recording" || phase === "unsaved" ? '<div class="sub"><button class="danger" data-do="discard">Discard</button></div>' : ""}</div>`;
  },
};
