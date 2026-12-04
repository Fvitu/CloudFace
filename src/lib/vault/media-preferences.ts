const VOLUME_STORAGE_KEY = "cloudface_media_volume";
const MUTED_STORAGE_KEY = "cloudface_media_muted";

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, "0")}:${secs
      .toString()
      .padStart(2, "0")}`;
  }
  return `${minutes}:${secs.toString().padStart(2, "0")}`;
}

export function getSavedMediaVolume(): { volume: number; muted: boolean } {
  if (typeof window === "undefined") {
    return { volume: 1, muted: false };
  }
  try {
    const rawVol = window.localStorage.getItem(VOLUME_STORAGE_KEY);
    const rawMuted = window.localStorage.getItem(MUTED_STORAGE_KEY);
    const parsedVol = rawVol !== null ? Number.parseFloat(rawVol) : 1;
    const volume =
      Number.isFinite(parsedVol) && parsedVol >= 0 && parsedVol <= 1
        ? parsedVol
        : 1;
    const muted = rawMuted === "true";
    return { volume, muted };
  } catch {
    return { volume: 1, muted: false };
  }
}

export function saveMediaVolume(volume: number, muted: boolean): void {
  if (typeof window === "undefined") return;
  try {
    const clamped = Math.min(1, Math.max(0, volume));
    window.localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
    window.localStorage.setItem(MUTED_STORAGE_KEY, String(muted));
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

export function resolveMediaDuration(el: HTMLMediaElement): number {
  if (Number.isFinite(el.duration) && el.duration > 0) {
    return el.duration;
  }
  if (el.seekable && el.seekable.length > 0) {
    const end = el.seekable.end(el.seekable.length - 1);
    if (Number.isFinite(end) && end > 0) {
      return end;
    }
  }
  return 0;
}
