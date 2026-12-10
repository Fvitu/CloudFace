"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  formatMediaTime,
  getSavedMediaVolume,
  PLAYBACK_RATES,
  resolveMediaDuration,
  saveMediaVolume,
} from "@/lib/vault/media-preferences";
import { CustomSlider, SkipSecondsIcon } from "./CustomControls";
import { useI18n } from "./SettingsContext";

interface VideoPlayerProps {
  src: string;
  title?: string;
  className?: string;
}

export function VideoPlayer({ src, title, className = "" }: VideoPlayerProps) {
  const { m } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [volume, setVolume] = useState(() => getSavedMediaVolume().volume);
  const [isMuted, setIsMuted] = useState(() => getSavedMediaVolume().muted);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [isLooping, setIsLooping] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pipSupported] = useState(
    () =>
      typeof document !== "undefined" &&
      Boolean(document.pictureInPictureEnabled)
  );
  const [isPip, setIsPip] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [hoverProgress, setHoverProgress] = useState<{
    percent: number;
    time: number;
  } | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(() => {
    clearHideTimer();
    if (!isPlaying || isScrubbing || speedMenuOpen) return;
    hideTimerRef.current = window.setTimeout(() => {
      setShowControls(false);
    }, 2400);
  }, [clearHideTimer, isPlaying, isScrubbing, speedMenuOpen]);

  const revealControls = useCallback(() => {
    setShowControls(true);
    scheduleHideControls();
  }, [scheduleHideControls]);

  const syncDuration = useCallback((el: HTMLVideoElement) => {
    const resolved = resolveMediaDuration(el);
    if (resolved > 0) {
      setDuration(resolved);
    }
  }, []);

  // Apply persisted volume/mute and read duration if metadata is already ready
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = isMuted;
  }, [volume, isMuted]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.readyState >= 1) {
      const resolved = resolveMediaDuration(video);
      if (resolved > 0) {
        setDuration(resolved);
      }
    }
  }, [src]);

  useEffect(() => {
    if (!isPlaying || isScrubbing || speedMenuOpen) {
      clearHideTimer();
    } else {
      scheduleHideControls();
    }
    return clearHideTimer;
  }, [isPlaying, isScrubbing, speedMenuOpen, clearHideTimer, scheduleHideControls]);

  const controlsVisible = showControls || !isPlaying || isScrubbing || speedMenuOpen;

  useEffect(() => {
    function onFsChange() {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    }
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onEnterPip = () => setIsPip(true);
    const onLeavePip = () => setIsPip(false);
    video.addEventListener("enterpictureinpicture", onEnterPip);
    video.addEventListener("leavepictureinpicture", onLeavePip);
    return () => {
      video.removeEventListener("enterpictureinpicture", onEnterPip);
      video.removeEventListener("leavepictureinpicture", onLeavePip);
    };
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || mediaError) return;
    if (video.paused || video.ended) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [mediaError]);

  const skipBy = useCallback((deltaSeconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const maxTime = Number.isFinite(video.duration) ? video.duration : 0;
    const next = Math.min(maxTime, Math.max(0, video.currentTime + deltaSeconds));
    video.currentTime = next;
    setCurrentTime(next);
    revealControls();
  }, [revealControls]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.muted || video.volume === 0) {
      const restored = volume > 0 ? volume : 0.7;
      video.muted = false;
      video.volume = restored;
      setVolume(restored);
      setIsMuted(false);
      saveMediaVolume(restored, false);
    } else {
      video.muted = true;
      setIsMuted(true);
      saveMediaVolume(volume, true);
    }
    revealControls();
  }, [volume, revealControls]);

  const handleVolumeChange = useCallback(
    (nextVol: number) => {
      const video = videoRef.current;
      if (!video) return;
      const clamped = Math.min(1, Math.max(0, Math.round(nextVol * 100) / 100));
      const nextMuted = clamped === 0;
      video.volume = clamped;
      video.muted = nextMuted;
      setVolume(clamped);
      setIsMuted(nextMuted);
      saveMediaVolume(clamped, nextMuted);
      revealControls();
    },
    [revealControls]
  );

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

  const handleRateChange = useCallback(
    (rate: number) => {
      const video = videoRef.current;
      if (!video) return;
      video.playbackRate = rate;
      setPlaybackRate(rate);
      setSpeedMenuOpen(false);
      revealControls();
    },
    [revealControls]
  );

  const toggleLoop = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const next = !isLooping;
    video.loop = next;
    setIsLooping(next);
    revealControls();
  }, [isLooping, revealControls]);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen errors if blocked by browser policy
    }
  }, []);

  const togglePictureInPicture = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !pipSupported) return;
    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch {
      // Ignore PiP errors
    }
  }, [pipSupported]);

  // Keyboard shortcuts for media playback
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
        // Only intercept Space if not focused on another interactive button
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
      } else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleFullscreen();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, toggleMute, skipBy, toggleFullscreen]);

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const bar = progressRef.current;
      const video = videoRef.current;
      if (!bar || !video || !Number.isFinite(duration) || duration <= 0) {
        return;
      }
      const rect = bar.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const targetTime = ratio * duration;
      video.currentTime = targetTime;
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
      if (videoRef.current) {
        videoRef.current.currentTime = 0;
        setCurrentTime(0);
      }
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      if (videoRef.current && duration > 0) {
        videoRef.current.currentTime = duration;
        setCurrentTime(duration);
      }
    }
  }

  const playedPercent =
    duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  const VolumeIcon =
    isMuted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      onMouseMove={revealControls}
      onMouseLeave={() => {
        setHoverProgress(null);
        if (isPlaying && !isScrubbing && !speedMenuOpen) {
          setShowControls(false);
        }
      }}
      className={`group/player relative flex items-center justify-center overflow-hidden rounded-2xl border border-[#23293B] bg-[#06080D] shadow-2xl select-none ${
        isFullscreen
          ? "w-screen h-screen rounded-none border-none"
          : "max-h-[calc(100vh-8rem)] max-w-[calc(100vw-4rem)] sm:max-w-[calc(100vw-10rem)]"
      } ${className}`}
    >
      <video
        ref={videoRef}
        src={src}
        playsInline
        preload="metadata"
        onClick={togglePlay}
        onDoubleClick={toggleFullscreen}
        onPlay={() => {
          setIsPlaying(true);
          setIsBuffering(false);
        }}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onWaiting={() => setIsBuffering(true)}
        onCanPlay={() => setIsBuffering(false)}
        onPlaying={() => setIsBuffering(false)}
        onLoadedMetadata={(e) => {
          syncDuration(e.currentTarget);
          setMediaError(null);
        }}
        onLoadedData={(e) => syncDuration(e.currentTarget)}
        onDurationChange={(e) => syncDuration(e.currentTarget)}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          syncDuration(v);
          if (!isScrubbing) {
            setCurrentTime(v.currentTime);
          }
          const activeDuration = resolveMediaDuration(v);
          if (v.buffered.length > 0 && activeDuration > 0) {
            const end = v.buffered.end(v.buffered.length - 1);
            setBufferedPercent(Math.min(100, (end / activeDuration) * 100));
          }
        }}
        onError={() =>
          setMediaError(m.preview.video.errPlay)
        }
        className={`block object-contain cursor-pointer ${
          isFullscreen
            ? "w-full h-full"
            : "max-h-[calc(100vh-8rem)] max-w-[calc(100vw-4rem)] sm:max-w-[calc(100vw-10rem)] min-w-[280px] min-h-[180px]"
        }`}
      />

      {/* Error overlay */}
      {mediaError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090B10]/90 p-6 text-center">
          <p className="text-sm font-medium text-red-300">{mediaError}</p>
        </div>
      )}

      {/* Buffering spinner */}
      {isBuffering && !mediaError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="w-11 h-11 rounded-full bg-[#10131C]/80 border border-[#23293B] backdrop-blur-md flex items-center justify-center shadow-xl">
            <div className="w-5 h-5 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
          </div>
        </div>
      )}

      {/* Center Play overlay when paused */}
      {!isPlaying && !isBuffering && !mediaError && (
        <button
          type="button"
          onClick={togglePlay}
          aria-label={m.preview.video.playVideoAria}
          className="cf-press absolute z-10 w-16 h-16 rounded-full bg-blue-600/90 hover:bg-blue-500 border border-blue-400/40 backdrop-blur-xl flex items-center justify-center text-white shadow-[0_12px_36px_rgba(37,99,235,0.45)] cursor-pointer transition-transform duration-150 hover:scale-105"
        >
          <Play className="w-7 h-7 fill-white translate-x-0.5" />
        </button>
      )}

      {/* Top subtle title bar in fullscreen */}
      {isFullscreen && title && (
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 px-6 pt-5 pb-10 bg-gradient-to-b from-[#090B10]/85 to-transparent transition-opacity duration-200 ${
            controlsVisible ? "opacity-100" : "opacity-0"
          }`}
        >
          <p className="text-sm font-medium text-[#F1F5F9] truncate">{title}</p>
        </div>
      )}

      {/* Custom Bottom Controls Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 z-20 px-3.5 sm:px-5 pt-10 pb-3.5 bg-gradient-to-t from-[#090B10]/95 via-[#090B10]/75 to-transparent transition-opacity duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ${
          controlsVisible
            ? "opacity-100"
            : "opacity-0 pointer-events-none"
        }`}
      >
        {/* Interactive Timeline / Seek Bar */}
        <div
          ref={progressRef}
          role="slider"
          tabIndex={0}
          aria-label={m.preview.videoProgressAria}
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
          className="group/seek relative flex h-5 items-center cursor-pointer touch-none mb-1.5"
        >
          {/* Hover timestamp tooltip */}
          {hoverProgress && duration > 0 && (
            <div
              className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md border border-[#23293B] bg-[#10131C]/95 px-2 py-0.5 font-mono text-[11px] tabular-nums text-[#F1F5F9] shadow-lg"
              style={{
                left: `${Math.min(96, Math.max(4, hoverProgress.percent))}%`,
              }}
            >
              {formatMediaTime(hoverProgress.time)}
            </div>
          )}

          {/* Track */}
          <div className="relative h-1.5 group-hover/seek:h-2 w-full rounded-full bg-[#1C2233]/90 overflow-hidden transition-[height] duration-150">
            {/* Buffered */}
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-[#334155]/80"
              style={{ width: `${bufferedPercent}%` }}
            />
            {/* Played */}
            <div
              className="relative h-full rounded-full bg-blue-500"
              style={{ width: `${playedPercent}%` }}
            />
          </div>

          {/* Thumb */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full bg-[#F1F5F9] border-2 border-blue-400 shadow-md transition-transform duration-150 ${
              isScrubbing
                ? "scale-125 shadow-[0_0_0_4px_rgba(59,130,246,0.28)]"
                : "scale-0 group-hover/seek:scale-100"
            }`}
            style={{ left: `${playedPercent}%` }}
          />
        </div>

        {/* Control Buttons Row */}
        <div className="flex items-center justify-between gap-2">
          {/* Left group: Play/Pause, Skip, Volume, Time */}
          <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? m.preview.video.pauseSpace : m.preview.video.playSpace}
              title={isPlaying ? m.preview.video.pauseSpace : m.preview.video.playSpace}
              className="cf-press cf-btn rounded-lg p-1.5 text-[#F1F5F9] hover:bg-[#1C2233]/90 cursor-pointer"
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current" />
              )}
            </button>

            <button
              type="button"
              onClick={() => skipBy(-10)}
              aria-label={m.preview.rewind10sAria}
              title={m.preview.rewind10sTitle}
              className="cf-press cf-btn hidden sm:inline-flex items-center justify-center rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233]/90 cursor-pointer"
            >
              <SkipSecondsIcon direction="backward" seconds={10} className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => skipBy(10)}
              aria-label={m.preview.forward10sAria}
              title={m.preview.forward10sTitle}
              className="cf-press cf-btn hidden sm:inline-flex items-center justify-center rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233]/90 cursor-pointer"
            >
              <SkipSecondsIcon direction="forward" seconds={10} className="w-5 h-5" />
            </button>

            {/* Volume */}
            <div className="flex items-center gap-1.5 ml-0.5">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted || volume === 0 ? m.preview.video.unmuteM : m.preview.video.muteM}
                title={isMuted || volume === 0 ? m.preview.video.unmuteM : m.preview.video.muteM}
                className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233]/90 cursor-pointer"
              >
                <VolumeIcon className="w-4 h-4" />
              </button>
              <div className="hidden sm:flex items-center gap-2">
                <div className="w-20">
                  <CustomSlider
                    min={0}
                    max={1}
                    step={0.02}
                    value={isMuted ? 0 : volume}
                    onChange={handleVolumeChange}
                    ariaLabel="Volumen del video"
                  />
                </div>
                <span className="w-8 font-mono text-[11px] tabular-nums text-[#94A3B8]">
                  {Math.round((isMuted ? 0 : volume) * 100)}%
                </span>
              </div>
            </div>

            {/* Timestamp */}
            <div className="ml-1.5 font-mono text-[11px] sm:text-xs tabular-nums text-[#CBD5E1] whitespace-nowrap">
              <span>{formatMediaTime(currentTime)}</span>
              <span className="text-[#64748B] mx-1">/</span>
              <span className="text-[#94A3B8]">{formatMediaTime(duration)}</span>
            </div>
          </div>

          {/* Right group: Speed, Loop, PiP, Fullscreen */}
          <div className="flex items-center gap-1 shrink-0">
            {/* Playback Speed */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setSpeedMenuOpen((prev) => !prev)}
                aria-label={m.preview.video.playbackSpeed}
                title={m.preview.video.playbackSpeed}
                className={`cf-press cf-btn min-w-[2.75rem] rounded-lg border px-2 py-1 text-center font-mono text-[11px] font-medium cursor-pointer ${
                  playbackRate !== 1
                    ? "bg-blue-500/20 text-blue-300 border-blue-500/40"
                    : "border-transparent text-[#CBD5E1] hover:text-white hover:bg-[#1C2233]/90"
                }`}
              >
                {playbackRate}x
              </button>

              {speedMenuOpen && (
                <div className="absolute right-0 bottom-9 z-30 w-24 rounded-xl border border-[#23293B] bg-[#10131C]/95 backdrop-blur-xl p-1 shadow-2xl">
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

            <button
              type="button"
              onClick={toggleLoop}
              aria-label={isLooping ? m.preview.video.disableLoop : m.preview.video.repeatVideo}
              title={isLooping ? m.preview.video.loopEnabled : m.preview.video.repeatVideo}
              className={`cf-press cf-btn rounded-lg border p-1.5 cursor-pointer ${
                isLooping
                  ? "bg-blue-500/20 text-blue-300 border-blue-500/40"
                  : "border-transparent text-[#CBD5E1] hover:text-white hover:bg-[#1C2233]/90"
              }`}
            >
              <Repeat className="w-4 h-4" />
            </button>

            {pipSupported && (
              <button
                type="button"
                onClick={togglePictureInPicture}
                aria-label={m.preview.pictureInPicture}
                title={m.preview.pictureInPicture}
                className={`cf-press cf-btn hidden sm:inline-flex rounded-lg p-1.5 cursor-pointer ${
                  isPip
                    ? "bg-blue-500/20 text-blue-300"
                    : "text-[#CBD5E1] hover:text-white hover:bg-[#1C2233]/90"
                }`}
              >
                <PictureInPicture2 className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={
                isFullscreen
                  ? "Salir de pantalla completa (F)"
                  : m.preview.video.playerFullscreenF
              }
              title={
                isFullscreen
                  ? m.preview.exitFullscreen
                  : m.preview.video.fullscreenF
              }
              className="cf-press cf-btn rounded-lg p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1C2233]/90 cursor-pointer"
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
