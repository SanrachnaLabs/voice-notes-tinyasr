# Voice Notes - TinyASR

**Your voice. Your machine. Nobody else's business.**

Talk, and it turns into text on your own computer. No account, no cloud, no subscription, no telemetry. Big Tech does not need to hear your grocery list, your half-formed ideas or your rant about Monday.

### [⬇ Download for Mac (Apple Silicon)](https://github.com/SanrachnaLabs/voice-notes-tinyasr/releases/latest/download/VoiceNotes-TinyASR-mac-arm64.dmg)

Early build. macOS will warn you the first time: see [Install on a Mac](#install-on-a-mac). **Windows:** [download the installer](https://github.com/SanrachnaLabs/voice-notes-tinyasr/releases/latest/download/VoiceNotes-TinyASR-windows-x64-setup.exe) (x64, untested on a real PC, unsigned so Windows will likely warn you). **Android:** [download the APK](https://github.com/SanrachnaLabs/voice-notes-tinyasr/releases/latest/download/VoiceNotes-TinyASR-android-arm64.apk) (64-bit ARM, Android 8 or newer, early build).

<img src="docs/screenshot.jpg" alt="The notes list, shown with made-up sample notes" width="320">

## Why

Most voice tools ship your audio to someone else's server, then ask you to trust them with it. This one never sends it anywhere. Speech recognition runs locally, so it works on a plane, in a basement, or with the router unplugged.

- **Local first.** Audio and text live in a database on your disk.
- **Offline.** The only time the app goes online is when you ask it to download a language pack.
- **No account.** Nothing to sign up for, nothing to cancel.
- **Open source.** Don't take our word for any of this. Read the code.
- **Easy to leave.** Settings → Export notes as JSON saves your text and tags to Downloads. Audio is not included.

## What it does

- Press the mic and talk. The transcript builds as you go.
- Notes save themselves, audio and text.
- Edit, copy, tag, search and play back.
- Delete a note, or drop the audio and keep the words.
- English, Russian and Ukrainian are built in. More language packs in Settings.

## Status

Early (`v0.1.2`). Tried on **Apple Silicon Macs** and one Android phone. The Windows installer builds and passes automated tests, but nobody has tried it on a real PC. The Android build is new and has had only a quick try. The Linux target exists in the code but is untested. Expect rough edges, and please [report them](https://github.com/SanrachnaLabs/voice-notes-tinyasr/issues).

## Install on a Mac

1. [Download the `.dmg`](https://github.com/SanrachnaLabs/voice-notes-tinyasr/releases/latest/download/VoiceNotes-TinyASR-mac-arm64.dmg), open it and drag the app to Applications.
2. Open the app. macOS blocks it, because Apple has not notarized this build.
3. Go to **System Settings → Privacy & Security**, scroll down and choose **Open Anyway**.
4. Allow microphone access when asked.

Only do this if you trust the download. You can also build it yourself.

## Build it yourself

You need Node.js, Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
git clone https://github.com/SanrachnaLabs/voice-notes-tinyasr.git
cd voice-notes-tinyasr
npm ci
npm run tauri -- dev    # try it
npm run release:mac     # build a .dmg
```

The first build downloads the speech model and Silero VAD once, and checks their checksums.

## Tests

```sh
npm run frontend
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Set `TINYASR_TEST_WAV` to a 16 kHz mono PCM WAV saying "This is a local dictation test" to also test transcription.

## Layout

- `ui/`: the app's HTML, CSS and JavaScript. No framework.
- `src-tauri/`: audio capture, transcription, language packs and the SQLite library.

## Credits and license

Speech recognition is [TinyASR](https://github.com/dkaraush/tinyasr) by dkaraush (Apache 2.0). Voice detection is Silero VAD (MIT). This is a separate project, not an official TinyASR app. The engine revision is recorded in [UPSTREAM.md](src-tauri/vendor/tinyasr/UPSTREAM.md).

The app's code is licensed under [Apache 2.0](LICENSE).
