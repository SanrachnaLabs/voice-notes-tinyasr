import { invoke } from "./native.js";

const changes = new EventTarget();
let writes = Promise.resolve();

export function onLibraryChange(listener) {
  changes.addEventListener("change", listener);
}

export async function readLibrary() {
  return (await invoke("read_library")).state;
}

export async function readAudio(id) {
  const bytes = await invoke("read_recording_audio", { id });
  return bytes.byteLength ? new Blob([bytes], { type: "audio/wav" }) : null;
}

export function editLibrary(edit, audio) {
  const operation = writes.then(async () => {
    const { state, revision } = await invoke("read_library");
    edit(state);
    await invoke("write_library", {
      state,
      revision,
      audio: audio ? { type: audio.type ?? "remove", id: audio.id } : null,
    });
    changes.dispatchEvent(new Event("change"));
  });
  writes = operation.catch(() => {});
  return operation;
}
