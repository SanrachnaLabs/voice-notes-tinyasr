const core = window.__TAURI__.core;

export const Channel = core.Channel;

export async function invoke(command, arguments_ = {}) {
  try {
    return await core.invoke(command, arguments_);
  } catch (error) {
    throw new Error(typeof error === "string" ? error : error?.message || "The operation failed.");
  }
}
