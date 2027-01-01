#!/bin/sh
# Signs the release APK. Run it yourself: it asks for your keystore password.
# Keep the keystore and password safe; every update must use the same ones.
set -e
cd "$(dirname "$0")/.."
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"
tools="${ANDROID_HOME:-$HOME/Library/Android/sdk}/build-tools/36.0.0"
keystore="$HOME/.android/voice-notes-release.jks"
unsigned=src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk
out=src-tauri/target/android/VoiceNotes-TinyASR-android-arm64.apk

if [ ! -f "$keystore" ]; then
  echo "Creating your release key. Choose a password and save it in your password manager."
  mkdir -p "$HOME/.android"
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$keystore" -alias voicenotes \
    -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Voice Notes"
fi

mkdir -p "$(dirname "$out")"
"$tools/zipalign" -f -P 16 4 "$unsigned" "$out"
"$tools/apksigner" sign --ks "$keystore" "$out"
rm -f "$out.idsig"
"$tools/apksigner" verify "$out"
echo "Signed: $out"
