// Pack names and language codes from the TinyASR web demo (Apache-2.0).
// Pin downloads to the upstream revision of the app's bundled WebAssembly runtime.
const revision = "c2e03f26442ab2e4b9e14c3919a85eede2f86d84";
export const packCacheName = `tinyasr-packs-${revision}`;

const catalog = [
  ["en-ru-uk", "English, Russian, Ukrainian", ["en", "ru", "uk"], 33400935, true],
  ["en-es-it-pt", "Spanish, Italian, Portuguese", ["es", "it", "pt"], 32201841],
  ["uz", "Uzbek", ["uz-Latn", "uz-Latin-Russian", "uz-Cyrl"], 34192850],
  ["fa", "Persian", ["fa"], 35815700],
  ["en-km", "Khmer", ["km"], 30127841],
  ["ar", "Arabic (standard + 11 dialects)", ["ar", "ar-EG", "ar-Levantine", "ar-Gulf", "ar-IQ", "ar-MA", "ar-DZ", "ar-TN", "ar-LY", "ar-SD", "ar-YE", "ar-MR"], 31288207],
  ["id-ms", "Indonesian, Malay", ["id", "ms"], 31307751],
  ["fr-de", "French, German", ["fr", "de"], 32274593],
  ["zh", "Chinese (Simplified, Traditional)", ["zh-Hans", "zh-Hant"], 37248441],
  ["tr-az", "Turkish, Azerbaijani", ["tr", "az"], 31313514],
  ["hi-mr-ur", "Hindi, Marathi, Urdu", ["hi", "hi-Deva", "mr", "mr-Deva", "ur"], 31845599],
  ["pl-cs-sk", "Polish, Czech, Slovak", ["pl", "cs", "sk"], 31813790],
  ["bg-sr-hr-bs-sl-mk", "Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian", ["bg", "sr", "sr_latn", "hr", "bs", "sl", "mk"], 36792926],
  ["ko", "Korean", ["ko"], 37771646],
  ["vi", "Vietnamese", ["vi"], 36794081],
  ["nl-sv-no-da-is-af", "Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans", ["nl", "sv", "no-Bokmål", "no-Nynorsk", "da", "is", "af"], 38278216],
  ["ja", "Japanese (Standard, Hiragana, Katakana)", ["ja", "ja-Hira", "ja-Kana"], 38764152],
  ["he", "Hebrew", ["he"], 37799563],
  ["kk-ky", "Kazakh, Kyrgyz", ["kk", "ky"], 37766871],
  ["th-lo", "Thai, Lao", ["th", "lo"], 36804890],
  ["my", "Burmese", ["my"], 35838550],
  ["gu-bn-pa-si-or-as", "Gujarati, Bengali, Punjabi, Sinhala, Odia, Assamese", ["gu", "bn", "pa", "si", "or", "as"], 38290793],
  ["ta-te-kn-ml", "Tamil, Telugu, Kannada, Malayalam", ["ta", "te", "kn", "ml"], 38749394],
  ["hu-fi-et", "Hungarian, Finnish, Estonian", ["hu", "fi", "et"], 37774766],
  ["ro-sq", "Romanian, Albanian", ["ro", "sq"], 36809390],
  ["el", "Greek", ["el"], 35845004],
  ["ka-hy", "Georgian, Armenian", ["ka", "hy"], 36813389],
  ["yue", "Cantonese", ["yue"], 39728127],
  ["lt-lv", "Lithuanian, Latvian", ["lt", "lv"], 36807639],
  ["ku", "Kurdish (Kurmanji, Sorani)", ["ku-Kurmanji", "ku-Sorani"], 36787172],
  ["tt-ba", "Tatar, Bashkir", ["tt", "ba"], 37754690],
  ["mn", "Mongolian", ["mn"], 36715471],
  ["tg", "Tajik", ["tg"], 36742404],
  ["tk", "Turkmen", ["tk"], 36778359],
  ["am", "Amharic", ["am"], 36730123],
  ["be", "Belarusian", ["be"], 36771925],
  ["bn", "Bengali", ["bn"], 35834382],
];

export const packs = catalog.map(([id, name, languages, size, bundled = false]) => ({
  id, name, languages, size, bundled,
  path: `models/${id}.tzf.gz`,
  url: `https://raw.githubusercontent.com/dkaraush/tinyasr/${revision}/models/${id}.tzf.gz`,
}));

const overrides = {
  hi: "Hindi (हिन्दी)", "hi-Deva": "Hindi (Devanagari only)", "mr-Deva": "Marathi (Devanagari only)",
  "no-Bokmål": "Norwegian Bokmål", "no-Nynorsk": "Norwegian Nynorsk",
  sr_latn: "Serbian (Latin)", "uz-Latin-Russian": "Uzbek (Latin with Russian)",
  ar: "Arabic (Standard)", "ar-Levantine": "Arabic (Levantine)", "ar-Gulf": "Arabic (Gulf)",
  "ku-Kurmanji": "Kurdish (Kurmanji)", "ku-Sorani": "Kurdish (Sorani)",
};
const displayNames = new Intl.DisplayNames(["en"], { type: "language" });

export function languageName(code) {
  if (Object.hasOwn(overrides, code)) return overrides[code];
  try {
    return displayNames.of(code);
  } catch {
    return code;
  }
}
