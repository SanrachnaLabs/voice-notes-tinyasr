import { readFile, writeFile } from "node:fs/promises";

const android = new URL("../src-tauri/gen/android/app/src/main/", import.meta.url);
const manifest = new URL("AndroidManifest.xml", android);
const activity = new URL("java/app/tinyasrdictation/desktop/MainActivity.kt", android);
const permission = "android.permission.RECORD_AUDIO";

let xml;
let kotlin;
try {
  [xml, kotlin] = await Promise.all([readFile(manifest, "utf8"), readFile(activity, "utf8")]);
} catch (error) {
  if (error.code === "ENOENT") throw new Error("Generate the Android project first with npm run tauri -- android init.");
  throw error;
}
if (!xml.includes(permission)) {
  if (!xml.includes("<application")) throw new Error("Could not find the Android application declaration.");
  xml = xml.replace("<application", `<uses-permission android:name="${permission}" />\n\n    <application`);
}
if (xml.includes("android:allowBackup=")) {
  xml = xml.replace(/android:allowBackup="[^"]*"/, 'android:allowBackup="false"');
} else {
  xml = xml.replace("<application", '<application\n        android:allowBackup="false"');
}

if (!kotlin.includes("android.Manifest.permission.RECORD_AUDIO")) {
  const method = `private fun requestMicrophoneAccess() {
    val microphone = android.Manifest.permission.RECORD_AUDIO
    if (checkSelfPermission(microphone) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
      requestPermissions(arrayOf(microphone), 100)
    }
  }`;
  const superCall = /super\.onCreate\(savedInstanceState\)/;
  if (superCall.test(kotlin)) {
    kotlin = kotlin.replace(superCall, "$&\n    requestMicrophoneAccess()");
  } else {
    const body = /class MainActivity\s*:\s*TauriActivity\(\)\s*\{/;
    const handler = `override fun onCreate(savedInstanceState: android.os.Bundle?) {
    super.onCreate(savedInstanceState)
    requestMicrophoneAccess()
  }`;
    if (body.test(kotlin)) {
      kotlin = kotlin.replace(body, `$&\n  ${handler}\n`);
    } else {
      const declaration = /class MainActivity\s*:\s*TauriActivity\(\)/;
      if (!declaration.test(kotlin)) throw new Error("Unknown Android MainActivity layout.");
      kotlin = kotlin.replace(declaration, `$& {\n  ${handler}\n}\n`);
    }
  }
  const end = kotlin.lastIndexOf("}");
  kotlin = kotlin.slice(0, end) + `  ${method}\n` + kotlin.slice(end);
}
await Promise.all([writeFile(manifest, xml), writeFile(activity, kotlin)]);
