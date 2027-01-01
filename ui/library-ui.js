import { languageName } from "./pack-catalog.js";

export const select = selector => document.querySelector(selector);
export const cleanName = name => name.normalize("NFC").trim().replace(/\s+/gu, " ");
export const nameKey = name => cleanName(name).toLowerCase();
export const byName = (left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
export const escape = value => String(value).replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);

const presetColors = {
  blue: "#5C84D9", purple: "#946BCF", green: "#459477", amber: "#B77D30", rose: "#C85E7C",
};

export function parseHexColor(value) {
  const hex = value.trim().replace(/^#/, "").toUpperCase();
  if (/^[0-9A-F]{3}$/.test(hex)) return "#" + [...hex].map(digit => digit.repeat(2)).join("");
  if (/^[0-9A-F]{6}$/.test(hex)) return "#" + hex;
  return null;
}

export function colorSwatch(color) {
  return `<span class="swatch" data-swatch="${tagColorHex(color)}" aria-hidden="true"></span>`;
}

export function tagColorHex(color) {
  return Object.hasOwn(presetColors, color) ? presetColors[color] : parseHexColor(color ?? "") ?? "";
}

export function paintSwatches(root) {
  root.querySelectorAll("[data-swatch]").forEach(swatch => {
    swatch.style.setProperty("--swatch", swatch.dataset.swatch);
  });
}

export function chip(tag, active = false) {
  return `<button type="button" class="chip" data-filter-tag="${escape(tag.id)}"
    aria-pressed="${active}">${colorSwatch(tag.color)}${escape(tag.name)}</button>`;
}

export function itemCount(count) {
  return `${count} recording${count === 1 ? "" : "s"}`;
}

export function folderName(library, id) {
  return library.folders.find(folder => folder.id === id)?.name ?? "Unfiled";
}

export function usageCounts(library) {
  const counts = new Map();
  for (const recording of library.recordings) {
    for (const id of recording.tagIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function source(library, item) {
  return `${folderName(library, item.folderId)} · ${dateFormat.format(item.createdAt)} · ${languageName(item.language)}`;
}
