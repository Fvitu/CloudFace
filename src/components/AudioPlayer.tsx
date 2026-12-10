"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Music,
  Pause,
  Play,
  Repeat,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { formatBytes } from "@/lib/vault/formatters";
import {
  formatMediaTime,
  getSavedMediaVolume,
  PLAYBACK_RATES,
  resolveMediaDuration,
  saveMediaVolume,
} from "@/lib/vault/media-preferences";
import { CustomSlider, SkipSecondsIcon } from "./CustomControls";
import { FileIcon } from "./FileIcon";
import { useI18n } from "./SettingsContext";

interface AudioPlayerProps {
  src: string;
  fileName: string;
  extension: string;
  mimeType: string;
  fileSize?: number;
}

const BAR_COUNT = 37;

export function AudioPlayer({
  src,
  fileName,
  extension,
  mimeType,
  fileSize,
}: AudioPlayerProps) {
  const { m } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const smoothedLevelsRef = useRef<number[]>(Array(BAR_COUNT).fill(0.18));
  const audioGraphRef = useRef<{
    ctx: AudioContext;
    analyser: AnalyserNode;
    dataArray: Uint8Array<ArrayBuffer>;
  } | null>(null);
  const rafRef = useRef<number | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [volume, setVolume] = useState(() => getSavedMediaVolume().volume);
  const [isMuted, setIsMuted] = useState(() => getSavedMediaVolume().muted);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [isLooping, setIsLooping] = useState(false);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [hoverProgress, setHoverProgress] = useState<{
    percent: number;
    time: number;
  } | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const syncDuration = useCallback((el: HTMLAudioElement) => {
    const resolved = resolveMediaDuration(el);
    if (resolved > 0) {
      setDuration(resolved);
    }
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.muted = isMuted;
  }, [volume, isMuted]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.readyState >= 1) {
      const resolved = resolveMediaDuration(audio);
      if (resolved > 0) {
        setDuration(resolved);
      }
    }
  }, [src]);

  const ensureAnalyser = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return null;

    if (audioGraphRef.current) {
      if (audioGraphRef.current.ctx.state === "suspended") {
        audioGraphRef.current.ctx.resume().catch(() => {});
      }
      return audioGraphRef.current;
    }

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;

      const ctx = new AudioCtx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.76;

      const source = ctx.createMediaElementSource(audio);
      source.connect(analyser);
      analyser.connect(ctx.destination);

      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }

      const dataArray = new Uint8Array(
        analyser.frequencyBinCount
      ) as Uint8Array<ArrayBuffer>;
      audioGraphRef.current = { ctx, analyser, dataArray };
      return audioGraphRef.current;
    } catch {
      return null;
    }
  }, []);

  // Draw center-weighted symmetric spectrum / idle waveform on canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const centerIndex = (BAR_COUNT - 1) / 2;

    function drawFrame() {
      if (!canvas || !ctx2d) return;
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, width, height);

      const gap = 3;
      const barWidth = Math.max(2, (width - gap * (BAR_COUNT - 1)) / BAR_COUNT);
      const graph = audioGraphRef.current;

      if (graph && isPlaying && !reducedMotion) {
        graph.analyser.getByteFrequencyData(graph.dataArray);
      }

      let needsMoreFrames = isPlaying && !reducedMotion;

      for (let i = 0; i < BAR_COUNT; i++) {
        // 0 at exact center, 1 at left/right edges
        const distFromCenter = Math.abs(i - centerIndex) / centerIndex;
        const centerWeight = 1 - distFromCenter; // 1 at center, 0 at edges

        // Symmetric idle contour peaking at center
        const idleTarget =
          0.16 +
          centerWeight * 0.24 +
          Math.cos(distFromCenter * Math.PI * 1.5) * 0.05;

        let targetLevel = idleTarget;
        if (graph && isPlaying && !reducedMotion) {
          // Map low/mid frequencies (most energy) to the center, higher freqs outward
          const maxBin = Math.floor(graph.dataArray.length * 0.65);
          const binIndex = Math.min(
            graph.dataArray.length - 1,
            Math.floor(distFromCenter * maxBin)
          );
          const rawEnergy = graph.dataArray[binIndex] / 255;
          const boosted = Math.pow(rawEnergy, 0.85) * (0.65 + centerWeight * 0.45);
          targetLevel = Math.max(0.1 + centerWeight * 0.12, Math.min(1, boosted));
        }

        const prevLevel = smoothedLevelsRef.current[i] ?? idleTarget;
        const lerpFactor = reducedMotion ? 1 : isPlaying ? 0.34 : 0.14;
        const level = prevLevel + (targetLevel - prevLevel) * lerpFactor;
        smoothedLevelsRef.current[i] = level;

        if (!isPlaying && !reducedMotion && Math.abs(targetLevel - level) > 0.004) {
          needsMoreFrames = true;
        }

        const barHeight = Math.max(4, level * (height - 6));
        const x = i * (barWidth + gap);
        const y = (height - barHeight) / 2;

        // Center is the brightest/bluest, tapering softly toward the edges
        if (isPlaying) {
          const alpha = 0.28 + centerWeight * 0.72;
          const r = Math.round(37 + centerWeight * 59); // 37 -> 96
          const g = Math.round(99 + centerWeight * 66); // 99 -> 165
          const b = Math.round(235 + centerWeight * 15); // 235 -> 250
          ctx2d.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
        } else {
          const alpha = 0.22 + centerWeight * 0.55;
          ctx2d.fillStyle = `rgba(59, 130, 246, ${alpha.toFixed(2)})`;
        }

        ctx2d.beginPath();
        ctx2d.roundRect(x, y, barWidth, barHeight, Math.min(3, barWidth / 2));
        ctx2d.fill();
      }

      if (needsMoreFrames) {
        rafRef.current = window.requestAnimationFrame(drawFrame);
      } else {
        rafRef.current = null;
      }
    }

    drawFrame();

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPlaying]);

  // Close AudioContext on unmount
  useEffect(() => {
    return () => {
      if (audioGraphRef.current) {
        audioGraphRef.current.ctx.close().catch(() => {});
        audioGraphRef.current = null;
      }
    };
  }, []);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || mediaError) return;
    if (audio.paused || audio.ended) {
      ensureAnalyser();
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [ensureAnalyser, mediaError]);

  const skipBy = useCallback((deltaSeconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const maxTime = Number.isFinite(audio.duration) ? audio.duration : 0;
    const next = Math.min(maxTime, Math.max(0, audio.currentTime + deltaSeconds));
    audio.currentTime = next;
    setCurrentTime(next);
  }, []);

  const toggleMute = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.muted || audio.volume === 0) {
      const restored = volume > 0 ? volume : 0.7;
      audio.muted = false;
      audio.volume = restored;
      setVolume(restored);
      setIsMuted(false);
      saveMediaVolume(restored, false);
    } else {
      audio.muted = true;
      setIsMuted(true);
      saveMediaVolume(volume, true);
    }
  }, [volume]);

  const handleVolumeChange = useCallback((nextVol: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const clamped = Math.min(1, Math.max(0, Math.round(nextVol * 100) / 100));
    const nextMuted = clamped === 0;
    audio.volume = clamped;
    audio.muted = nextMuted;
    setVolume(clamped);
    setIsMuted(nextMuted);
    saveMediaVolume(clamped, nextMuted);
  }, []);

  // Adjust volume with mouse wheel over the player (like YouTube)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    function onWheel(e: WheelEvent) {
      if (e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.05 : -0.05;
      const base = isMuted ? 0 : volume;
      handleVolumeChange(base + step);
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [volume, isMuted, handleVolumeChange]);

  const handleRateChange = useCallback((rate: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = rate;
    setPlaybackRate(rate);
    setSpeedMenuOpen(false);
  }, []);

  const toggleLoop = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const next = !isLooping;
    audio.loop = next;
    setIsLooping(next);
  }, [isLooping]);

  // Keyboard shortcuts
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const activeTag = document.activeElement?.tagName;
      if (
        activeTag === "TEXTAREA" ||
        activeTag === "INPUT" ||
        activeTag === "SELECT"
      ) {
        return;
      }

      if (e.key === " " || e.key.toLowerCase() === "k") {
        if (
          e.key === " " &&
          document.activeElement instanceof HTMLButtonElement
        ) {
          return;
        }
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === "m") {
        e.preventDefault();
        toggleMute();
      } else if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        skipBy(-10);
      } else if (e.key.toLowerCase() === "l") {
        e.preventDefault();
        skipBy(10);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, toggleMute, skipBy]);

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const bar = progressRef.current;
      const audio = audioRef.current;
      if (!bar || !audio || !Number.isFinite(duration) || duration <= 0) {
        return;
      }
      const rect = bar.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const targetTime = ratio * duration;
      audio.currentTime = targetTime;
      setCurrentTime(targetTime);
    },
    [duration]
  );

  function handleProgressPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsScrubbing(true);
    seekFromClientX(e.clientX);
  }

  function handleProgressPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const bar = progressRef.current;
    if (bar && Number.isFinite(duration) && duration > 0) {
      const rect = bar.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      setHoverProgress({
        percent: ratio * 100,
        time: ratio * duration,
      });
    }
    if (isScrubbing) {
      seekFromClientX(e.clientX);
    }
  }

  function handleProgressPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!isScrubbing) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setIsScrubbing(false);
  }

  function handleProgressKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      skipBy(-5);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      skipBy(5);
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      if (audioRef.current) {
        audioRef.current.currentTime = 0;
        setCurrentTime(0);
      }
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      if (audioRef.current && duration > 0) {
        audioRef.current.currentTime = duration;
        setCurrentTime(duration);
      }
    }
  }

  const playedPercent =
    duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  const VolumeIcon =
    isMuted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  const cleanExt = extension.replace(/^\./, "").toUpperCase();

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      className="w-full max-w-lg mx-6 sm:mx-14 rounded-2xl border border-[#23293B] bg-[#10131C]/95 backdrop-blur-xl p-6 sm:p-7 shadow-2xl select-none space-y-5"
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => {
          ensureAnalyser();
          setIsPlaying(true);
        }}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onLoadedMetadata={(e) => {
          syncDuration(e.currentTarget);
          setMediaError(null);
        }}
        onLoadedData={(e) => syncDuration(e.currentTarget)}
        onDurationChange={(e) => syncDuration(e.currentTarget)}
        onTimeUpdate={(e) => {
          const a = e.currentTarget;
          syncDuration(a);
          if (!isScrubbing) {
            setCurrentTime(a.currentTime);
          }
          const activeDuration = resolveMediaDuration(a);
          if (a.buffered.length > 0 && activeDuration > 0) {
            const end = a.buffered.end(a.buffered.length - 1);
            setBufferedPercent(Math.min(100, (end / activeDuration) * 100));
          }
        }}
        onError={() =>
          setMediaError(m.preview.audio.errPlay)
        }
      />

      {/* Track Header */}
      <div className="flex items-center gap-4">
        <div
          className={`relative w-14 h-14 rounded-2xl border border-[#23293B] bg-gradient-to-br from-[#151926] to-[#090B10] flex items-center justify-center shrink-0 shadow-inner ${
            isPlaying ? "ring-2 ring-blue-500/35" : ""
          }`}
        >
          <FileIcon
            extension={extension}
            mimeType={mimeType}
            className="w-7 h-7"
          />
          {isPlaying && (
            <span
              aria-hidden="true"
              className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-blue-600 border-2 border-[#10131C] flex items-center justify-center"
            >
              <Music className="w-2.5 h-2.5 text-white" />
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <h3 className="text-sm sm:text-base font-semibold text-[#F1F5F9] truncate">
            {fileName}
          </h3>
          <div className="mt-1 flex items-center gap-2 text-xs text-[#94A3B8]">
            {cleanExt && (
              <span className="rounded-md border border-[#23293B] bg-[#151926] px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-300">
                {cleanExt}
              </span>
            )}
            {fileSize !== undefined && <span>{formatBytes(fileSize)}</span>}
            {duration > 0 && (
              <>
                <span>·</span>
                <span className="font-mono tabular-nums">
                  {formatMediaTime(duration)}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {mediaError ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-center">
          <p className="text-xs font-medium text-red-300">{mediaError}</p>
        </div>
      ) : (
        <>
          {/* Live Spectrum / Waveform Visualizer */}
          <div className="rounded-xl border border-[#23293B]/80 bg-[#090B10]/85 px-3.5 py-3">
            <canvas
              ref={canvasRef}
              aria-hidden="true"
              className="w-full h-12 block"
            />
          </div>

          {/* Seek / Progress Bar */}
          <div className="space-y-1.5">
            <div
              ref={progressRef}
              role="slider"
              tabIndex={0}
              aria-label={m.preview.audioProgressAria}
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(currentTime)}
              aria-valuetext={`${formatMediaTime(currentTime)} de ${formatMediaTime(duration)}`}
              onPointerDown={handleProgressPointerDown}
              onPointerMove={handleProgressPointerMove}
              onPointerUp={handleProgressPointerUp}
              onPointerCancel={handleProgressPointerUp}
              onPointerLeave={() => setHoverProgress(null)}
              onKeyDown={handleProgressKeyDown}
              className="group/seek relative flex h-5 items-center cursor-pointer touch-none"
            >
              {hoverProgress && duration > 0 && (
                <div
                  className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md border border-[#23293B] bg-[#151926] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[#F1F5F9] shadow-lg"
                  style={{
                    left: `${Math.min(94, Math.max(6, hoverProgress.percent))}%`,
                  }}
                >
                  {formatMediaTime(hoverProgress.time)}
                </div>
              )}

              <div className="relative h-1.5 w-full rounded-full bg-[#090B10] border border-[#23293B] overflow-hidden">
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-[#334155]/75"
                  style={{ width: `${bufferedPercent}%` }}
                />
                <div
                  className="relative h-full rounded-full bg-blue-500"
                  style={{ width: `${playedPercent}%` }}
                />
              </div>

              <div
                aria-hidden="true"
                className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full bg-[#F1F5F9] border-2 border-blue-400 shadow-md transition-transform duration-150 ${
                  isScrubbing
                    ? "scale-120 shadow-[0_0_0_4px_rgba(59,130,246,0.24)]"
                    : "group-hover/seek:scale-110"
                }`}
                style={{ left: `${playedPercent}%` }}
              />
            </div>

            <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-[#94A3B8]">
              <span className="text-[#CBD5E1]">
                {formatMediaTime(currentTime)}
              </span>
              <span>{formatMediaTime(duration)}</span>
            </div>
          </div>

          {/* Primary Transport Controls (3-col grid keeps center buttons fixed) */}
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 pt-1">
            <button
              type="button"
              onClick={toggleLoop}
              aria-label={isLooping ? m.preview.audio.disableLoop : m.preview.audio.repeatAudio}
              title={isLooping ? m.preview.audio.loopEnabled : m.preview.audio.repeatAudio}
              className={`cf-press cf-btn justify-self-start rounded-xl border p-2 cursor-pointer ${
                isLooping
                  ? "bg-blue-500/20 text-blue-300 border-blue-500/40"
                  : "border-transparent text-[#94A3B8] hover:text-white hover:bg-[#1C2233]"
              }`}
            >
              <Repeat className="w-4 h-4" />
            </button>

            <div className="flex items-center justify-self-center gap-3">
              <button
                type="button"
                onClick={() => skipBy(-10)}
                aria-label={m.preview.rewind10sAria}
                title={m.preview.rewind10sTitle}
                className="cf-press cf-btn rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] p-2 text-[#CBD5E1] hover:text-white cursor-pointer"
              >
                <SkipSecondsIcon direction="backward" seconds={10} className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? m.preview.audio.pauseSpace : m.preview.audio.playSpace}
                title={isPlaying ? m.preview.audio.pauseSpace : m.preview.audio.playSpace}
                className="cf-press w-12 h-12 rounded-full bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center shadow-[0_8px_24px_rgba(37,99,235,0.38)] cursor-pointer"
              >
                {isPlaying ? (
                  <Pause className="w-5 h-5 fill-current" />
                ) : (
                  <Play className="w-5 h-5 fill-current translate-x-0.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => skipBy(10)}
                aria-label={m.preview.forward10sAria}
                title={m.preview.forward10sTitle}
                className="cf-press cf-btn rounded-xl border border-[#23293B] bg-[#151926] hover:bg-[#1C2233] p-2 text-[#CBD5E1] hover:text-white cursor-pointer"
              >
                <SkipSecondsIcon direction="forward" seconds={10} className="w-5 h-5" />
              </button>
            </div>

            {/* Playback Speed */}
            <div className="relative justify-self-end">
              <button
                type="button"
                onClick={() => setSpeedMenuOpen((prev) => !prev)}
                aria-label={m.preview.audio.playbackSpeed}
                title={m.preview.audio.playbackSpeed}
                className={`cf-press cf-btn min-w-[3.25rem] rounded-xl border px-2.5 py-1.5 text-center font-mono text-xs font-medium cursor-pointer ${
                  playbackRate !== 1
                    ? "bg-blue-500/20 text-blue-300 border-blue-500/40"
                    : "border-[#23293B] bg-[#151926] text-[#CBD5E1] hover:text-white hover:bg-[#1C2233]"
                }`}
              >
                {playbackRate}x
              </button>

              {speedMenuOpen && (
                <div className="absolute right-0 bottom-10 z-30 w-24 rounded-xl border border-[#23293B] bg-[#10131C] p-1 shadow-2xl">
                  {PLAYBACK_RATES.map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => handleRateChange(rate)}
                      className={`w-full rounded-lg px-2.5 py-1.5 text-left font-mono text-xs cursor-pointer transition-colors ${
                        playbackRate === rate
                          ? "bg-blue-600 text-white font-medium"
                          : "text-[#CBD5E1] hover:bg-[#1C2233] hover:text-white"
                      }`}
                    >
                      {rate}x
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Volume Bar */}
          <div className="flex items-center gap-3 pt-2 border-t border-[#23293B]/70">
            <button
              type="button"
              onClick={toggleMute}
              aria-label={isMuted || volume === 0 ? m.preview.audio.unmuteM : m.preview.audio.muteM}
              title={isMuted || volume === 0 ? m.preview.audio.unmuteM : m.preview.audio.muteM}
              className="cf-press cf-btn rounded-lg p-1.5 text-[#94A3B8] hover:text-white hover:bg-[#1C2233] cursor-pointer"
            >
              <VolumeIcon className="w-4 h-4" />
            </button>
            <CustomSlider
              min={0}
              max={1}
              step={0.02}
              value={isMuted ? 0 : volume}
              onChange={handleVolumeChange}
              ariaLabel="Volumen del audio"
              className="flex-1"
            />
            <span className="w-9 text-right font-mono text-[11px] tabular-nums text-[#94A3B8]">
              {Math.round((isMuted ? 0 : volume) * 100)}%
            </span>
          </div>
        </>
      )}
    </div>
  );
}
