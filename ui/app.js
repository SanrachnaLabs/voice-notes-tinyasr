import { buildExport, localDate, localTime } from "./export.js";
import { Channel, invoke } from "./native.js";
import { editLibrary, readAudio, readLibrary } from "./library-store.js";
import { cleanName, nameKey } from "./library-ui.js";
import { accents, clock, icons, rows, tagColors, textOn, views } from "./views.js";

const $ = selector => document.querySelector(selector);
const stored = (key, fallback) => localStorage.getItem(`tinyasr.${key}`) ?? fallback;
const store = (key, value) => localStorage.setItem(`tinyasr.${key}`, value);

const ui = {
  library: { recordings: [], tags: [], folders: [], undoMerge: null },
  packs: [], ready: false, phase: "idle", message: "", downloading: null,
  query: "", filter: "", sheet: false, playing: false, at: 0, speed: 1,
  language: stored("language", "en"), theme: stored("theme", "dark"), accent: stored("accent", accents[0]),
};
// Anything removed with an Undo is only hidden until the toast expires.
const hidden = new Set();
const silenced = new Set();
const audio = new Audio();
let audioId = null;
let autoplay = false;
let take = null;
let pending = null;
let toastTimer;
let edit = null;
let editTimer;

const route = () => {
  const [name, id] = location.hash.slice(1).split("/");
  return [Object.hasOwn(views, name) ? name : "home", id];
};
const go = hash => {
  if (location.hash === `#${hash}`) render();
  else location.hash = hash;
};
const visible = () => ({
  ...ui,
  library: {
    ...ui.library,
    recordings: ui.library.recordings.filter(note => !hidden.has(note.id))
      .map(note => silenced.has(note.id) ? { ...note, duration: null } : note),
  },
});
const current = () => ui.library.recordings.find(note => note.id === route()[1]);

function paint() {
  const root = document.documentElement;
  root.dataset.theme = ui.theme === "light" ? "light" : "dark";
  if (/^#[0-9a-f]{6}$/i.test(ui.accent)) {
    root.style.setProperty("--accent", ui.accent);
    root.style.setProperty("--accent-text", textOn(ui.accent));
  }
  document.querySelectorAll("[data-color]").forEach(element => {
    element.style.background = element.dataset.color;
    if (element.classList.contains("tag")) element.style.color = textOn(element.dataset.color);
  });
}

function render() {
  const [name, id] = route();
  const scroll = $(".body")?.scrollTop;
  const focus = document.activeElement?.closest("[data-do]");
  const selector = focus && `[data-do="${focus.dataset.do}"]${focus.dataset.id ? `[data-id="${CSS.escape(focus.dataset.id)}"]` : ""}`;
  $("#screen").innerHTML = views[name](visible(), id);
  paint();
  if (scroll && $(".body")) $(".body").scrollTop = scroll;
  if (selector) $(selector)?.focus({ preventScroll: true });
  if (name === "record") showLive();
}

function toast(message, undo) {
  const box = $("#toast");
  box.textContent = message;
  if (undo) {
    const button = document.createElement("button");
    button.textContent = "Undo";
    button.onclick = () => { box.hidden = true; undo(); };
    box.append(button);
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; void settle(); }, 5000);
}

/** Runs the held removal now, if there is one. */
async function settle() {
  const action = pending;
  pending = null;
  if (action) await action();
}

/** Hides something at once and removes it only after the Undo window. */
async function later(message, { hide, restore, commit }) {
  await settle();
  hide();
  pending = async () => {
    try { await commit(); }
    catch (error) { restore(); toast(error.message); render(); }
  };
  toast(message, () => { pending = null; restore(); render(); });
}

async function mutate(change, sound) {
  try {
    await editLibrary(change, sound);
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  } finally {
    ui.library = await readLibrary();
  }
}

const find = (state, id) => {
  const note = state.recordings.find(item => item.id === id);
  if (!note) throw new Error("This note was removed.");
  return note;
};

async function flushEdit() {
  clearTimeout(editTimer);
  const job = edit;
  edit = null;
  if (job) await mutate(state => { Object.assign(find(state, job.id), job.fields); });
}

function stopAudio() {
  audio.pause();
  if (audio.src) URL.revokeObjectURL(audio.src);
  audio.removeAttribute("src");
  audioId = null;
  ui.playing = false;
  ui.at = 0;
}

function showPlaying() {
  const button = $('[data-do="play"]');
  if (!button) return;
  button.innerHTML = ui.playing ? icons.pause : icons.play;
  button.ariaLabel = ui.playing ? "Pause" : "Play";
}

async function play(id) {
  try {
    if (audioId !== id) {
      stopAudio();
      audioId = id;
      const blob = await readAudio(id);
      if (audioId !== id) return;
      if (!blob) throw new Error("Audio is unavailable.");
      audio.src = URL.createObjectURL(blob);
    }
    audio.playbackRate = ui.speed;
    await audio.play();
  } catch (error) {
    audioId = null;
    toast(error.message);
  }
}
audio.onplay = () => { ui.playing = true; showPlaying(); };
audio.onpause = () => { ui.playing = false; showPlaying(); };
audio.ontimeupdate = () => {
  ui.at = audio.currentTime;
  if ($("#seek")) { $("#seek").value = ui.at; $("#at").textContent = clock(ui.at); }
};

/* Recording */

const BARS = 48;
// Input quieter than this is silence or a muted microphone.
const AUDIBLE = 0.004;

function showLevels() {
  const bars = $("#wave")?.children;
  if (!bars || !take) return;
  const offset = BARS - take.levels.length;
  [...bars].forEach((bar, at) => {
    const rms = take.levels[at - offset] ?? 0;
    bar.style.height = `${3 + 33 * Math.min(1, Math.max(0, rms - 0.002) / 0.03) ** 0.6}px`;
  });
  if (ui.phase === "recording") {
    const quiet = Date.now() - take.heard > 4000;
    $("#state").textContent = quiet ? "Can’t hear you. Check your microphone." : "Listening";
  }
}

function showLive() {
  const live = $("#live");
  if (!live || !take) return;
  showLevels();
  const [, before, latest] = take.text.match(/^([\s\S]*?)((?:\s*\S+){0,3}\s*)$/);
  const mark = document.createElement("mark");
  mark.textContent = latest;
  live.replaceChildren(before, mark);
  if (!latest) live.replaceChildren();
  live.scrollTop = live.scrollHeight;
  $("#time").textContent = clock(take.duration ?? (take.started ? (Date.now() - take.started) / 1000 : 0));
}
setInterval(() => {
  if (ui.phase === "recording" && take) $("#time").textContent = clock((Date.now() - take.started) / 1000);
}, 250);

function phase(next, message = "") {
  ui.phase = next;
  ui.message = message;
  if (route()[0] === "record") render();
}

async function record() {
  if (!ui.ready || ui.phase !== "idle") return;
  const pack = ui.packs.find(item => item.installed && item.languages.includes(ui.language));
  ui.phase = "preparing";
  await settle();
  await flushEdit();
  stopAudio();
  $("#toast").hidden = true;
  take = { text: "", language: ui.language, started: 0, discard: false, levels: [], heard: 0 };
  go("record");
  phase("preparing");
  try {
    if (!pack) throw new Error("Choose an installed language in Settings.");
    const events = new Channel();
    events.onmessage = onRecording;
    await invoke("start_recording", { packId: pack.id, language: ui.language, events });
  } catch (error) {
    phase("failed", error.message);
  }
}

function onRecording(event) {
  if (event.type === "listening") {
    take.started = Date.now();
    take.heard = take.started;
    phase("recording");
  } else if (event.type === "level") {
    take.levels = [...take.levels, event.rms].slice(-BARS);
    if (event.rms > AUDIBLE) take.heard = Date.now();
    showLevels();
  } else if (event.type === "transcript") {
    take.text = event.text;
    showLive();
  } else if (event.type === "error") {
    phase("failed", event.message);
  } else if (event.type === "finished") {
    const text = event.text.trim();
    take.text = text;
    take.duration = event.duration;
    take.note = {
      id: crypto.randomUUID(),
      title: Array.from(cleanName(text)).slice(0, 64).join("") || "Untitled note",
      transcript: text, createdAt: take.started, language: take.language,
      folderId: null, duration: event.duration, tagIds: [],
    };
    if (take.discard) void discard();
    else void save(take.note);
  }
}

async function stop(thenDiscard = false) {
  if (ui.phase !== "recording") return;
  take.discard = thenDiscard;
  phase("finishing");
  try { await invoke("stop_recording"); }
  catch (error) { phase("failed", error.message); }
}

async function save(note) {
  phase("saving");
  try {
    await editLibrary(state => { state.recordings.unshift(note); }, { type: "save", id: note.id });
    ui.library = await readLibrary();
    ui.phase = "idle";
    take = null;
    go(`note/${note.id}`);
  } catch (error) {
    ui.phase = "unsaved";
    ui.message = `Not saved yet. ${error.message}`;
    go("record");
  }
}

// The backend keeps the draft audio until it is discarded or a new recording starts.
async function discard() {
  const { note } = take;
  ui.phase = "idle";
  take = null;
  go("home");
  await later("Recording discarded", {
    hide: () => {},
    restore: () => { void save(note); },
    commit: () => invoke("discard_draft"),
  });
}

/* Tags */

async function createTag(value, noteId) {
  const name = cleanName(value);
  if (!name) return;
  await mutate(state => {
    let tag = state.tags.find(item => nameKey(item.name) === nameKey(name));
    if (!tag) {
      tag = { id: crypto.randomUUID(), name, color: tagColors[state.tags.length % tagColors.length] };
      state.tags.push(tag);
    }
    if (noteId) {
      const note = find(state, noteId);
      if (!note.tagIds.includes(tag.id)) note.tagIds.push(tag.id);
    }
  });
  render();
}

/** Removes a tag, optionally moving its notes to another, with an Undo. */
async function removeTag(id, into) {
  const tag = ui.library.tags.find(item => item.id === id);
  const members = ui.library.recordings.filter(note => note.tagIds.includes(id))
    .map(note => ({ id: note.id, had: into ? note.tagIds.includes(into) : false }));
  const done = await mutate(state => {
    for (const note of state.recordings) {
      if (!note.tagIds.includes(id)) continue;
      const rest = note.tagIds.filter(item => item !== id);
      note.tagIds = into && !rest.includes(into) ? [...rest, into] : rest;
    }
    state.tags = state.tags.filter(item => item.id !== id);
    state.undoMerge = null;
  });
  if (!done) return;
  if (ui.filter === id) ui.filter = "";
  go("tags");
  toast(into ? "Tags merged" : "Tag deleted", async () => {
    await mutate(state => {
      state.tags.push(tag);
      for (const member of members) {
        const note = state.recordings.find(item => item.id === member.id);
        if (!note) continue;
        if (into && !member.had) note.tagIds = note.tagIds.filter(item => item !== into);
        note.tagIds.push(id);
      }
    });
    render();
  });
}

/* Events */

const actions = {
  record,
  export: async () => {
    await flushEdit();
    const now = new Date();
    const name = `voice-notes-${localDate(now)}-${localTime(now).replaceAll(":", "")}.json`;
    try {
      // What is on screen: notes and audio awaiting an Undo are already left out.
      const contents = JSON.stringify(buildExport(visible().library, now), null, 2);
      toast(`Saved to Downloads: ${await invoke("export_notes", { name, contents })}`);
    } catch (error) {
      toast(error.message);
    }
  },
  stop: () => stop(),
  discard: () => ui.phase === "unsaved" ? discard() : stop(true),
  retry: () => save(take.note),
  leave: () => { ui.phase = "idle"; take = null; go("home"); },
  autoplay: () => { autoplay = true; },
  filter: id => { ui.filter = ui.filter === id ? "" : id; render(); },
  sheet: () => { ui.sheet = true; render(); },
  close: () => { ui.sheet = false; render(); },
  play: () => ui.playing ? audio.pause() : play(route()[1]),
  speed: (_, element) => {
    ui.speed = { 1: 1.5, 1.5: 2, 2: 1 }[ui.speed];
    audio.playbackRate = ui.speed;
    element.textContent = `${ui.speed}×`;
  },
  copy: async () => {
    const field = $('[data-field="transcript"]');
    try {
      await navigator.clipboard.writeText(field.innerText.trim());
      toast("Copied");
    } catch {
      getSelection().selectAllChildren(field);
      toast(document.execCommand("copy") ? "Copied" : "Text selected. Use your Copy command.");
    }
  },
  toggle: async id => {
    const noteId = route()[1];
    await mutate(state => {
      const note = find(state, noteId);
      note.tagIds = note.tagIds.includes(id) ? note.tagIds.filter(item => item !== id) : [...note.tagIds, id];
    });
    render();
  },
  delete: async () => {
    await flushEdit();
    const { id } = current();
    stopAudio();
    await later("Note deleted", {
      hide: () => hidden.add(id),
      restore: () => hidden.delete(id),
      commit: async () => {
        await editLibrary(state => {
          state.recordings = state.recordings.filter(note => note.id !== id);
          state.undoMerge = null;
        }, { id });
        ui.library = await readLibrary();
        hidden.delete(id);
      },
    });
    go("home");
  },
  dropaudio: async () => {
    const { id } = current();
    stopAudio();
    await removeAudio("Audio removed", [id]);
  },
  dropall: () => {
    stopAudio();
    return removeAudio("All audio removed", ui.library.recordings.filter(note => note.duration && !hidden.has(note.id)).map(note => note.id));
  },
  color: async (_, element) => {
    const id = route()[1];
    await mutate(state => { state.tags.find(tag => tag.id === id).color = element.dataset.color; });
    render();
  },
  merge: id => removeTag(route()[1], id),
  deltag: () => removeTag(route()[1]),
  theme: (_, element) => { ui.theme = element.dataset.value; store("theme", ui.theme); render(); },
  accent: (_, element) => { ui.accent = element.dataset.color; store("accent", ui.accent); render(); },
  language: (_, element) => { ui.language = element.dataset.value; store("language", ui.language); render(); },
  pack: async id => {
    const pack = ui.packs.find(item => item.id === id);
    if (ui.downloading) return;
    ui.downloading = id;
    render();
    try {
      if (pack.installed) {
        await invoke("remove_pack", { id });
      } else {
        const progress = new Channel();
        progress.onmessage = bytes => {
          if ($("#progress")) $("#progress").textContent = `${(bytes / 1e6).toFixed(1)} / ${(pack.size / 1e6).toFixed(1)} MB`;
        };
        await invoke("download_pack", { id, progress });
      }
      await refreshPacks();
      toast(pack.installed ? "Pack removed" : "Pack ready to use offline");
    } catch (error) {
      toast(error.message);
    } finally {
      ui.downloading = null;
      render();
    }
  },
};

async function removeAudio(message, ids) {
  await later(message, {
    hide: () => ids.forEach(id => silenced.add(id)),
    restore: () => ids.forEach(id => silenced.delete(id)),
    commit: async () => {
      for (const id of ids) {
        await editLibrary(state => { find(state, id).duration = null; }, { id });
        silenced.delete(id);
      }
      ui.library = await readLibrary();
    },
  });
  ui.sheet = false;
  render();
}

async function refreshPacks() {
  ui.packs = await invoke("list_packs");
  if (!ui.packs.some(pack => pack.installed && pack.languages.includes(ui.language))) ui.language = "en";
}

document.addEventListener("click", event => {
  const element = event.target.closest("[data-do]");
  if (!element || element.disabled) return;
  // Clicks inside the sheet must not close it.
  if (element.dataset.do === "close" && event.target !== element) return;
  void actions[element.dataset.do](element.dataset.id, element);
});

document.addEventListener("input", event => {
  const { target } = event;
  if (target.id === "search") {
    ui.query = target.value;
    $("#rows").innerHTML = rows(visible());
    paint();
  } else if (target.id === "seek") {
    ui.at = Number(target.value);
    $("#at").textContent = clock(ui.at);
    if (audioId === route()[1] && audio.src) audio.currentTime = ui.at;
  } else if (target.dataset.field) {
    const id = route()[1];
    const field = target.dataset.field;
    const value = field === "title" ? cleanName(target.innerText) || "Untitled note" : target.innerText;
    if (edit && edit.id !== id) void flushEdit();
    edit = { id, fields: { ...edit?.fields, [field]: value } };
    // Keep the screen's copy current, so a re-render never shows (and re-saves) old text.
    const note = current();
    if (note) note[field] = value;
    clearTimeout(editTimer);
    editTimer = setTimeout(() => void flushEdit(), 500);
  }
});

document.addEventListener("focusout", event => { if (event.target.dataset?.field) void flushEdit(); });

document.addEventListener("keydown", event => {
  const { target, key } = event;
  if (key === "Enter" && (event.metaKey || event.ctrlKey) && !event.repeat) {
    event.preventDefault();
    void (ui.phase === "recording" ? stop() : record());
  } else if (key === "Escape" && ui.sheet) {
    actions.close();
  } else if (key === "Enter" && !event.isComposing) {
    if (target.id === "newtag") void createTag(target.value, route()[1]);
    else if (target.id === "addtag") void createTag(target.value).then(() => $("#addtag")?.focus());
    else if (target.id === "rename") target.blur();
    else if (target.dataset.field === "title") { event.preventDefault(); target.blur(); }
  }
});

document.addEventListener("change", async event => {
  if (event.target.id !== "rename") return;
  const id = route()[1];
  const name = cleanName(event.target.value);
  if (name && ui.library.tags.some(tag => tag.id !== id && nameKey(tag.name) === nameKey(name))) {
    toast("That tag already exists");
  } else if (name) {
    await mutate(state => { state.tags.find(tag => tag.id === id).name = name; });
  }
  render();
});

async function arrive() {
  // A recording in progress keeps its screen until it is saved or discarded.
  if (ui.phase !== "idle" && route()[0] !== "record") return go("record");
  if (ui.phase === "idle" && route()[0] === "record") return go("home");
  await flushEdit();
  stopAudio();
  ui.sheet = false;
  render();
  if (autoplay && route()[0] === "note") void play(route()[1]);
  autoplay = false;
}
addEventListener("hashchange", () => void arrive());
addEventListener("pagehide", () => { void flushEdit(); void settle(); });

render();
Promise.all([readLibrary(), refreshPacks()])
  .then(([library]) => {
    ui.library = library;
    ui.ready = true;
    return arrive();
  })
  .catch(error => toast(error.message));
