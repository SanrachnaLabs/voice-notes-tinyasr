import { byName, tagColorHex } from "./library-ui.js";
import { languageName } from "./pack-catalog.js";

const pad = value => String(value).padStart(2, "0");
export const localDate = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const localTime = date => `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

/** Every note and tag as plain data, readable without this app. Audio is not included. */
export function buildExport(library, now = new Date()) {
  const tagName = new Map(library.tags.map(tag => [tag.id, tag.name]));
  const folderName = new Map(library.folders.map(folder => [folder.id, folder.name]));
  const notes = library.recordings.map(note => {
    const created = new Date(note.createdAt);
    return {
      id: note.id,
      title: note.title,
      text: note.transcript,
      tags: note.tagIds.map(id => tagName.get(id)).filter(Boolean),
      date: localDate(created),
      time: localTime(created),
      createdAt: created.toISOString(),
      timestampMs: note.createdAt,
      durationSeconds: note.duration ? Math.round(note.duration * 10) / 10 : null,
      hasAudio: Boolean(note.duration),
      language: note.language,
      languageName: languageName(note.language),
      wordCount: note.transcript.split(/\s+/).filter(Boolean).length,
      folder: folderName.get(note.folderId) ?? null,
    };
  });
  return {
    app: "Voice Notes - TinyASR",
    formatVersion: 1,
    exportedAt: now.toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    noteCount: notes.length,
    tags: [...library.tags].sort(byName).map(tag => ({
      name: tag.name,
      color: tagColorHex(tag.color) || null,
      noteCount: library.recordings.filter(note => note.tagIds.includes(tag.id)).length,
    })),
    notes,
  };
}
