"use client";
import { useRouter } from "next/navigation";
import { usePlayerStore } from "@/app/store/usePlayerStore";
import { 
  Play, Pause, SkipForward, SkipBack, Volume2, X, Maximize2, Minimize2,
  Shuffle, Repeat, Loader2, Eye, Heart, MessageSquare, Send, Download, Lock,
  Music, Video
} from "lucide-react";
import { useEffect, useRef, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { createClient } from "@/utils/supabase/client";
import Link from "next/link";

// -------------------------------------------------------------
// MP4 -> MP3 CONVERTER (ffmpeg.wasm, runs in the browser)
// Loaded lazily, only the first time a user picks "Audio (MP3)"
// -------------------------------------------------------------
let ffmpegInstance: any = null;

async function getFFmpeg() {
  if (ffmpegInstance) return ffmpegInstance;
  const { FFmpeg } = await import("@ffmpeg/ffmpeg");
  const { toBlobURL } = await import("@ffmpeg/util");
  const ff = new FFmpeg();
  const base = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd";
  await ff.load({
    coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript"),
    wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm"),
  });
  ffmpegInstance = ff;
  return ff;
}

function saveBlob(blob: Blob, filename: string) {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => window.URL.revokeObjectURL(url), 5000);
}

// Auto-hide tuning for the bottom player bar (desktop / mouse only)
const BAR_REVEAL_ZONE_PX = 30;    // thin strip at the very bottom edge of the screen that reveals the bar
const BAR_FIRST_HIDE_MS = 3000;   // how long the bar stays visible when a song starts
const BAR_LEAVE_HIDE_MS = 800;    // how long after the cursor leaves the zone before the bar slides down
const FS_CONTROLS_HIDE_MS = 3000; // fullscreen: how long the overlay bar stays up after a tap

export default function Player() {
  const { 
    currentSong, 
    isPlaying, 
    isLoading, 
    setIsPlaying, 
    setIsLoading,
    isExpanded, 
    setIsExpanded,
    playNext,
    playPrevious,
    incrementView
  } = usePlayerStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef<HTMLVideoElement>(null); 
  const downloadMenuRef = useRef<HTMLDivElement>(null);
  const supabase = createClient();
  const [mounted, setMounted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isShuffle, setIsShuffle] = useState(false);
  const [isRepeat, setIsRepeat] = useState(false);
  const [hasIncrementedView, setHasIncrementedView] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  
  const [isMiniPlayer, setIsMiniPlayer] = useState(false);
  
  // States for Subscriptions and Comments Layout
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [commentInput, setCommentInput] = useState("");
  const [comments, setComments] = useState<any[]>([]);
  
  // Auth Intercept State
  const [showAuthModal, setShowAuthModal] = useState(false);

  // Like state (one like per user per song)
  const [isLiked, setIsLiked] = useState(false);
  const [isLiking, setIsLiking] = useState(false);

  // Download menu states
  const [showDownloadMenu, setShowDownloadMenu] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadLabel, setDownloadLabel] = useState("");
  const [downloadError, setDownloadError] = useState("");

  // Auto-hiding bottom bar
  const [isBarHidden, setIsBarHidden] = useState(false);
  const barHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepBarOpenRef = useRef(false);
  const barRef = useRef<HTMLDivElement>(null);

  // Fullscreen overlay controls (tap the video to show / hide)
  const [showFsControls, setShowFsControls] = useState(true);
  const fsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [fsFill, setFsFill] = useState(true); // fullscreen: true = fill the whole screen (default), false = fit (no crop)

  const pokeFsControls = useCallback(() => {
    setShowFsControls(true);
    if (fsTimer.current) clearTimeout(fsTimer.current);
    fsTimer.current = setTimeout(() => setShowFsControls(false), FS_CONTROLS_HIDE_MS);
  }, []);

  const activeMediaUrl = currentSong?.audio_url || currentSong?.media_url;

  const fsBarVisible = !isFullscreen || showFsControls;

  const fmt = (sec: number) => {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const r = Math.floor(sec % 60).toString().padStart(2, "0");
    return `${m}:${r}`;
  };

  useEffect(() => { setMounted(true); }, []);

  // Fullscreen controls: show on entering fullscreen, then fade after a few seconds
  useEffect(() => {
    if (isFullscreen) pokeFsControls();
    else setShowFsControls(true);
    return () => {
      if (fsTimer.current) clearTimeout(fsTimer.current);
    };
  }, [isFullscreen, pokeFsControls]);

  // Close download menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (downloadMenuRef.current && !downloadMenuRef.current.contains(e.target as Node)) {
        setShowDownloadMenu(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // -------------------------------------------------------------
  // AUTO-HIDE BOTTOM BAR
  // Slides down out of the way, and slides back up when the cursor
  // is moved to the bottom edge of the screen. Touch devices keep
  // the bar visible all the time.
  // -------------------------------------------------------------
  useEffect(() => {
    // Keep the bar open while the user is interacting with it
    keepBarOpenRef.current = showDownloadMenu || isDownloading || isLoading;
    if (keepBarOpenRef.current) setIsBarHidden(false);
  }, [showDownloadMenu, isDownloading, isLoading]);

  useEffect(() => {
    if (typeof window === "undefined" || !currentSong) return;

    const canHover = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (!canHover) {
      setIsBarHidden(false);
      return;
    }

    const clearTimer = () => {
      if (barHideTimer.current) {
        clearTimeout(barHideTimer.current);
        barHideTimer.current = null;
      }
    };

    const scheduleHide = (delay: number) => {
      clearTimer();
      barHideTimer.current = setTimeout(() => {
        barHideTimer.current = null;
        if (!keepBarOpenRef.current) setIsBarHidden(true);
      }, delay);
    };

    // Show the bar when a song starts, then tuck it away
    setIsBarHidden(false);
    scheduleHide(BAR_FIRST_HIDE_MS);

    // True while the user is typing in a text box that is NOT part of the player
    const isTypingOutsideBar = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const isTextField = el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
      return isTextField && !barRef.current?.contains(el);
    };

    const onMouseMove = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const overBar = !!(target && barRef.current?.contains(target));
      // Pointing at a text box (or anything marked data-player-ignore) never reveals the bar
      const overIgnored = !!target?.closest?.(
        "input, textarea, select, [contenteditable='true'], [data-player-ignore]"
      );
      const atEdge = e.clientY >= window.innerHeight - BAR_REVEAL_ZONE_PX;

      if (overBar || (atEdge && !overIgnored && !isTypingOutsideBar())) {
        clearTimer();
        setIsBarHidden(false);
      } else if (!barHideTimer.current) {
        scheduleHide(BAR_LEAVE_HIDE_MS);
      }
    };

    // Cursor pushed off the very bottom of the window
    const onLeaveWindow = (e: MouseEvent) => {
      if (e.clientY >= window.innerHeight - 20 && !isTypingOutsideBar()) {
        clearTimer();
        setIsBarHidden(false);
      }
    };

    // Clicking into a text box (chat, comments, search) tucks the bar away so it never covers what you type
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el || barRef.current?.contains(el)) return;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) {
        clearTimer();
        if (!keepBarOpenRef.current) setIsBarHidden(true);
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    document.documentElement.addEventListener("mouseleave", onLeaveWindow);
    document.addEventListener("focusin", onFocusIn);

    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      document.documentElement.removeEventListener("mouseleave", onLeaveWindow);
      document.removeEventListener("focusin", onFocusIn);
      clearTimer();
    };
  }, [currentSong?.id]);

  // Sync fullscreen status (also unlocks orientation when the user exits
  // with the system swipe gesture instead of our button)
  useEffect(() => {
    const handleFullscreenChange = () => {
      const active = !!document.fullscreenElement;
      setIsFullscreen(active);
      if (!active) {
        try { (screen.orientation as any)?.unlock?.(); } catch {}
      }
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
    };
  }, []);

  useEffect(() => {
    if (isPlaying && currentSong && !hasIncrementedView) {
      incrementView(currentSong.id);
      setHasIncrementedView(true);
    }
  }, [isPlaying, currentSong?.id, hasIncrementedView, incrementView]);

  useEffect(() => {
    setHasIncrementedView(false);
    setIsSubscribed(false); 
    fetchComments();
  }, [currentSong?.id]);

  // Check whether the signed-in user already liked the current song
  useEffect(() => {
    const checkLiked = async () => {
      setIsLiked(false);
      if (!currentSong) return;

      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { data } = await supabase
        .from("song_likes")
        .select("song_id")
        .eq("song_id", currentSong.id)
        .eq("user_id", user.id)
        .maybeSingle();

      setIsLiked(!!data);
    };
    checkLiked();
  }, [currentSong?.id]);

  useEffect(() => {
    const video = mediaRef.current;
    if (!video || !activeMediaUrl) return;
    
    video.volume = volume;

    if (video.src !== activeMediaUrl) {
      video.src = activeMediaUrl;
      video.load();
    }

    if (isPlaying) {
      const playTimeout = setTimeout(() => {
        video.play().catch((err) => {
          if (err.name !== "AbortError") console.error("Playback failed:", err);
        });
      }, 10);
      return () => clearTimeout(playTimeout);
    } else {
      video.pause();
    }
  }, [isPlaying, activeMediaUrl, volume]);

  // -------------------------------------------------------------
  // 1. BLUETOOTH SPEAKER & REMOTE CONTROL (MediaSession API)
  // -------------------------------------------------------------
  useEffect(() => {
    if (!("mediaSession" in navigator) || !currentSong) return;

    // Set metadata on connected Bluetooth devices / Lock screen
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentSong.title,
      artist: currentSong.artist_name || "Zabus Africa",
      album: "Zabus Media",
      artwork: [
        { src: currentSong.cover_url || "/favicon.ico", sizes: "512x512", type: "image/png" }
      ]
    });

    // Handle remote hardware actions (Bluetooth buttons, headphone controls)
    navigator.mediaSession.setActionHandler("play", () => setIsPlaying(true));
    navigator.mediaSession.setActionHandler("pause", () => setIsPlaying(false));
    navigator.mediaSession.setActionHandler("previoustrack", () => playPrevious());
    navigator.mediaSession.setActionHandler("nexttrack", () => playNext());
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (details.seekTime && mediaRef.current) {
        mediaRef.current.currentTime = details.seekTime;
        setCurrentTime(details.seekTime);
      }
    });

    return () => {
      navigator.mediaSession.setActionHandler("play", null);
      navigator.mediaSession.setActionHandler("pause", null);
      navigator.mediaSession.setActionHandler("previoustrack", null);
      navigator.mediaSession.setActionHandler("nexttrack", null);
      navigator.mediaSession.setActionHandler("seekto", null);
    };
  }, [currentSong, setIsPlaying, playNext, playPrevious]);

  // Update MediaSession Position State for Bluetooth progress sliders
  useEffect(() => {
    if ("mediaSession" in navigator && duration > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration: duration,
          playbackRate: mediaRef.current?.playbackRate || 1,
          position: currentTime
        });
      } catch (e) {
        // Ignored if position state is updated too rapidly
      }
    }
  }, [currentTime, duration]);

  // -------------------------------------------------------------
  // 2. KEYBOARD CONTROLS (Spacebar, Arrows, M, F)
  // -------------------------------------------------------------
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore keybindings if typing in form inputs, textareas, or editable elements
      const target = e.target as HTMLElement;
      if (
        target.tagName === "INPUT" || 
        target.tagName === "TEXTAREA" || 
        target.isContentEditable
      ) {
        return;
      }

      switch (e.code) {
        case "Space":
        case "KeyK":
          e.preventDefault();
          setIsPlaying(!isPlaying);
          break;
        case "ArrowLeft":
          e.preventDefault();
          if (e.shiftKey) {
            playPrevious();
          } else if (mediaRef.current) {
            const newTime = Math.max(0, mediaRef.current.currentTime - 5);
            mediaRef.current.currentTime = newTime;
            setCurrentTime(newTime);
          }
          break;
        case "ArrowRight":
          e.preventDefault();
          if (e.shiftKey) {
            playNext();
          } else if (mediaRef.current) {
            const newTime = Math.min(duration, mediaRef.current.currentTime + 5);
            mediaRef.current.currentTime = newTime;
            setCurrentTime(newTime);
          }
          break;
        case "ArrowUp":
          e.preventDefault();
          setVolume((prev) => Math.min(1, Number((prev + 0.1).toFixed(2))));
          break;
        case "ArrowDown":
          e.preventDefault();
          setVolume((prev) => Math.max(0, Number((prev - 0.1).toFixed(2))));
          break;
        case "KeyM":
          e.preventDefault();
          setVolume((prev) => (prev > 0 ? 0 : 1));
          break;
        case "KeyF":
          e.preventDefault();
          toggleFullscreen();
          break;
        default:
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPlaying, duration, setIsPlaying, playNext, playPrevious]);

  const togglePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsPlaying(!isPlaying);
  };

  // Fullscreen + auto-landscape.
  // Orientation lock works on Android Chrome only; it is silently skipped
  // on browsers that don't support it (e.g. iPhone Safari).
  const toggleFullscreen = async (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const el: any = containerRef.current || document.documentElement;
    try {
      if (!document.fullscreenElement) {
        await (el.requestFullscreen?.() ?? el.webkitRequestFullscreen?.());
        try {
          await (screen.orientation as any)?.lock?.("landscape");
        } catch {
          /* orientation lock unsupported: fullscreen still works */
        }
      } else {
        try { (screen.orientation as any)?.unlock?.(); } catch {}
        await (document.exitFullscreen?.() ?? (document as any).webkitExitFullscreen?.());
      }
    } catch {}
  };

  const handleEnded = () => {
    if (isRepeat && mediaRef.current) {
      mediaRef.current.currentTime = 0;
      mediaRef.current.play();
    } else {
      playNext();
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = Number(e.target.value);
    setCurrentTime(time);
    if (mediaRef.current) mediaRef.current.currentTime = time;
  };

  const handleToggleSubscribe = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsSubscribed(!isSubscribed);
  };

  const handleMinimize = () => {
    setIsExpanded(false); 
    setIsMiniPlayer(true);
  };

  const fetchComments = async () => {
    if (!currentSong) return;

    const { data, error } = await supabase
      .from("comments")
      .select(`
        id,
        comment,
        created_at,
        profiles (
          username
        )
      `)
      .eq("song_id", currentSong.id)
      .order("created_at", { ascending: true });

    if (error) {
      console.error(error);
      return;
    }

    setComments(data || []);
  };

  const handleSendComment = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!commentInput.trim() || !currentSong) return;

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      setShowAuthModal(true);
      return;
    }

    const { error } = await supabase.from("comments").insert({
      song_id: currentSong.id,
      user_id: user.id,
      comment: commentInput.trim(),
    });

    if (error) {
      console.log("COMMENT ERROR:", error);
      if (error.code === "23503") {
        alert("Comment submission failed: Account record setup incomplete.");
      } else {
        alert(error.message);
      }
      return;
    }

    setCommentInput("");
    fetchComments();
  };

  // -------------------------------------------------------------
  // LIKES (one like per user, toggled through the toggle_song_like RPC)
  // -------------------------------------------------------------
  const handleLike = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!currentSong || isLiking) return;

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      setShowAuthModal(true);
      return;
    }

    setIsLiking(true);
    const { data, error } = await supabase.rpc("toggle_song_like", {
      p_song_id: currentSong.id,
    });
    setIsLiking(false);

    if (error) {
      console.error("LIKE ERROR:", error);
      return;
    }

    const result: any = Array.isArray(data) ? data[0] : data;
    if (!result) return;

    setIsLiked(!!result.new_liked);
    usePlayerStore.setState((state: any) => ({
      currentSong: state.currentSong
        ? { ...state.currentSong, likes: result.new_likes }
        : state.currentSong,
    }));
  };

  // -------------------------------------------------------------
  // 3. DOWNLOADS (MP4 direct, MP3 converted in-browser)
  // -------------------------------------------------------------
  const getBaseFileName = () => {
    const safeTitle = (currentSong?.title || "song")
      .replace(/[\\/:*?"<>|]/g, "")
      .trim()
      .replace(/\s+/g, "_");
    return `${safeTitle}_Zabus`;
  };

  const handleToggleDownloadMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isDownloading) return;
    setDownloadError("");
    setShowDownloadMenu((prev) => !prev);
  };

  const handleDownloadMp4 = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!activeMediaUrl || !currentSong) return;

    setIsDownloading(true);
    setDownloadError("");
    setDownloadLabel("Downloading video...");

    try {
      const response = await fetch(activeMediaUrl);
      if (!response.ok) throw new Error("Fetch failed");
      const blob = await response.blob();
      saveBlob(blob, `${getBaseFileName()}.mp4`);
      setShowDownloadMenu(false);
    } catch (error) {
      window.open(activeMediaUrl, "_blank");
      setShowDownloadMenu(false);
    } finally {
      setIsDownloading(false);
    }
  };

  const handleDownloadMp3 = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!activeMediaUrl || !currentSong) return;

    setIsDownloading(true);
    setDownloadError("");
    setDownloadLabel("Preparing converter...");

    let ff: any = null;
    const onProgress = ({ progress }: { progress: number }) => {
      const pct = Math.min(100, Math.max(0, Math.round(progress * 100)));
      setDownloadLabel(`Converting ${pct}%`);
    };

    try {
      const { fetchFile } = await import("@ffmpeg/util");
      ff = await getFFmpeg();
      ff.on("progress", onProgress);

      setDownloadLabel("Fetching audio...");
      await ff.writeFile("input.mp4", await fetchFile(activeMediaUrl));

      setDownloadLabel("Converting 0%");
      await ff.exec([
        "-i", "input.mp4",
        "-vn",
        "-c:a", "libmp3lame",
        "-b:a", "192k",
        "-metadata", `title=${currentSong.title || ""}`,
        "-metadata", `artist=${currentSong.artist_name || "Zabus Africa"}`,
        "output.mp3",
      ]);

      const data = await ff.readFile("output.mp3");
      const blob = new Blob([data as unknown as BlobPart], { type: "audio/mpeg" });
      saveBlob(blob, `${getBaseFileName()}.mp3`);

      await ff.deleteFile("input.mp4");
      await ff.deleteFile("output.mp3");
      setShowDownloadMenu(false);
    } catch (error) {
      console.error("MP3 conversion failed:", error);
      setDownloadError("Conversion failed. Try MP4 instead.");
    } finally {
      if (ff) ff.off("progress", onProgress);
      setIsDownloading(false);
    }
  };

  if (!currentSong || !mounted) return null;

  return createPortal(
    <div ref={containerRef}>
      <AnimatePresence>
        {(isExpanded && !isMiniPlayer && !isFullscreen) && (
          <motion.div 
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black z-[99999990] flex flex-col h-dvh w-screen overflow-hidden pb-[calc(9rem+env(safe-area-inset-bottom))] lg:pb-28"
          >
            {/* Header */}
            <div className="h-16 px-4 md:px-6 flex items-center justify-between bg-zinc-950 border-b border-white/5 flex-shrink-0">
              <span className="text-orange-500 font-bold tracking-tight text-sm">Zabus</span>
              <button 
                onClick={handleMinimize} 
                className="bg-orange-500 hover:bg-orange-600 px-4 py-1.5 rounded-full text-white text-xs font-semibold flex items-center gap-2 transition-colors shadow-lg cursor-pointer"
              >
                Minimize <X size={16} />
              </button>
            </div>
            
            {/* Content Container Frame */}
            <div className="flex-1 flex flex-col lg:flex-row p-4 md:p-6 lg:p-8 gap-6 overflow-hidden min-h-0">
                {/* Visualizer Video Section Placeholder */}
                <div className="w-full lg:flex-[3] aspect-video rounded-2xl md:rounded-3xl flex items-center justify-center bg-zinc-950/50 border border-white/5 overflow-hidden max-h-[35vh] sm:max-h-[45vh] lg:max-h-full self-center">
                   {isLoading && (
                     <div className="flex flex-col items-center gap-4">
                        <Loader2 className="animate-spin text-orange-500 w-12 h-12" />
                        <span className="text-zinc-400 font-normal text-xs animate-pulse">loading...</span>
                     </div>
                   )}
                </div>
                
                {/* Details Frame */}
                <div className="flex-1 flex flex-col gap-4 min-w-[300px] lg:max-w-[450px] h-full overflow-hidden">
                  <div className="bg-zinc-900/80 p-4 md:p-6 rounded-2xl md:rounded-3xl border border-white/5 flex justify-between items-center flex-shrink-0">
                    <div className="truncate pr-4">
                      <h2 className={`text-lg md:text-xl font-bold truncate ${isLoading ? 'animate-pulse text-zinc-500' : 'text-white'}`}>
                        {isLoading ? "Assembling Track..." : currentSong.title}
                      </h2>
                      <p className="text-orange-500 font-medium text-xs truncate">{currentSong.artist_name}</p>
                    </div>

                    <div className="flex gap-4 border-l border-white/10 pl-4 flex-shrink-0">
                      <div className="flex flex-col items-center">
                        <div className="flex items-center gap-1.5 text-zinc-400">
                          <Eye size={16} className="md:size-[18px]" />
                          <span className="font-semibold text-xs">{currentSong.views ? currentSong.views.toLocaleString() : 0}</span>
                        </div>
                        <span className="text-xs text-zinc-400 font-normal">Views</span>
                      </div>

                      <button 
                        onClick={handleLike}
                        disabled={isLiking}
                        className="flex flex-col items-center group"
                      >
                        <div className="flex items-center gap-1.5 text-zinc-400 group-hover:text-red-500 transition-colors">
                          <Heart 
                            size={16} 
                            className={`md:size-[18px] group-active:scale-125 transition-transform ${
                              isLiked ? "fill-red-500 text-red-500" : ""
                            }`} 
                          />
                          <span className="font-semibold text-xs">{currentSong.likes ? currentSong.likes.toLocaleString() : 0}</span>
                        </div>
                        <span className="text-xs text-zinc-400 font-normal">Likes</span>
                      </button>
                    </div>
                  </div>

                  {/* Comments Panel */}
                  <div className="bg-zinc-900/40 p-4 rounded-2xl border border-white/5 flex-1 flex flex-col overflow-hidden min-h-0">
                    <div className="border-b border-white/5 pb-2 mb-2 flex justify-between items-center flex-shrink-0">
                      <span className="text-xs font-semibold text-zinc-400">Comments</span>
                      <span className="text-xs text-zinc-400 bg-white/5 px-2 py-0.5 rounded-full">{comments.length} chats</span>
                    </div>

                    <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-2.5 mb-3 custom-scrollbar min-h-0">
                      {comments.map((comment) => (
                        <div key={comment.id} className="text-xs bg-white/5 p-2 rounded-xl border border-white/[0.02]">
                          <span className="font-semibold text-orange-400 block mb-0.5">@{comment.profiles?.username || "anonymous"}</span>
                          <p className="text-zinc-300 leading-relaxed">{comment.comment}</p>
                        </div>
                      ))}
                    </div>

                    <form onSubmit={handleSendComment} className="flex gap-2 items-center bg-zinc-950 p-2 rounded-xl border border-white/10 flex-shrink-0">
                      <input 
                        type="text"
                        value={commentInput}
                        onChange={(e) => setCommentInput(e.target.value)}
                        placeholder="Add your public comment..."
                        className="bg-transparent border-none text-xs flex-1 px-2 py-1 text-white placeholder-zinc-500 focus:outline-none"
                      />
                      <button 
                        type="submit" 
                        className="p-1.5 bg-orange-500 hover:bg-orange-600 rounded-lg text-white transition-colors flex-shrink-0"
                      >
                        <Send size={12} />
                      </button>
                    </form>
                  </div>
                </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Floating Video Window */}
      <div 
        onClick={(e) => {
            if (isFullscreen) {
                // In fullscreen a tap shows / hides the controls instead of pausing
                e.stopPropagation();
                if (showFsControls) setShowFsControls(false);
                else pokeFsControls();
                return;
            }
            if (isMiniPlayer) {
                setIsMiniPlayer(false);
                setIsExpanded(true);
            } else {
                togglePlay(e);
            }
        }}
        onDoubleClick={toggleFullscreen}
        className={`fixed transition-all duration-300 ease-in-out cursor-pointer group shadow-2xl overflow-hidden ${
          isFullscreen
          ? 'fixed inset-0 z-[99999998] w-full h-full rounded-none bg-black'
          : isMiniPlayer 
            ? `z-[99999998] ${isBarHidden ? 'bottom-4' : 'bottom-[calc(9.5rem+env(safe-area-inset-bottom))] lg:bottom-24'} right-4 md:right-8 w-44 md:w-80 aspect-video rounded-xl border-2 border-orange-500/80 bg-black shadow-orange-500/10 shadow-2xl` 
            : isExpanded 
              ? 'z-[99999995] top-[80px] left-4 right-4 lg:left-[48px] lg:right-auto w-[calc(100%-32px)] lg:w-[calc(75%-72px)] h-auto aspect-video rounded-2xl md:rounded-3xl opacity-100' 
              : 'z-[-1] bottom-24 left-6 w-0 h-0 opacity-0 pointer-events-none'
        }`}
      >
        {/* Fit mode: blurred cover art fills the side bars instead of plain black */}
        {isFullscreen && !fsFill && currentSong.cover_url && (
          <img
            src={currentSong.cover_url}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-40 blur-3xl"
          />
        )}
        <video 
          ref={mediaRef}
          preload="auto"
          crossOrigin="anonymous" 
          controls={false}
          onLoadedData={() => setIsLoading(false)}
          onPlaying={() => setIsLoading(false)} 
          onWaiting={() => setIsLoading(true)} 
          onTimeUpdate={() => setCurrentTime(mediaRef.current?.currentTime || 0)}
          onLoadedMetadata={() => setDuration(mediaRef.current?.duration || 0)}
          onEnded={handleEnded}
          className={`w-full h-full ${isFullscreen && !fsFill ? "object-contain" : "object-cover"} bg-transparent transition-opacity duration-500 ${isLoading ? 'opacity-30' : 'opacity-100'}`}
          playsInline
        />

        {/* Fullscreen button lives on the video itself (in fullscreen the overlay has its own exit button) */}
        {!isMiniPlayer && !isFullscreen && (
          <button
            onClick={toggleFullscreen}
            onDoubleClick={(e) => e.stopPropagation()}
            aria-label="Fullscreen"
            className="absolute bottom-2 right-2 z-10 rounded-full bg-black/60 p-2 text-white backdrop-blur hover:bg-orange-500 transition-colors"
          >
            <Maximize2 size={18} />
          </button>
        )}

        {isMiniPlayer && (
          <div className="absolute inset-0 bg-black/40 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity flex items-center justify-between p-2 pointer-events-none">
            <span className="text-xs text-white font-semibold bg-black/70 px-2 py-1 rounded">Expand</span>
            <button 
              onClick={(e) => {
                e.stopPropagation();
                setIsMiniPlayer(false);
                setIsExpanded(false);
              }}
              className="p-1.5 bg-black/80 hover:bg-orange-500 rounded-full text-white pointer-events-auto transition-colors"
              title="Close Video Window"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {!isMiniPlayer && !isFullscreen && (
          <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity bg-black/20 pointer-events-none">
            {isPlaying ? <Pause size={48} className="text-white/50" /> : <Play size={48} className="text-white/50" />}
          </div>
        )}
      </div>

      {/* Fullscreen overlay controls (YouTube-style): title + exit on top, transport in the middle, seek bar at the bottom.
          The container ignores pointer events so taps on empty areas reach the video (which toggles the controls). */}
      {isFullscreen && (() => {
        const pe = fsBarVisible ? "pointer-events-auto" : "pointer-events-none";
        return (
          <div
            onPointerDown={pokeFsControls}
            className={`fixed inset-0 z-[99999999] pointer-events-none transition-opacity duration-300 ${
              fsBarVisible ? "opacity-100" : "opacity-0"
            }`}
          >
            <div className="absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/70 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/80 to-transparent" />

            {/* Top row */}
            <div className="absolute inset-x-0 top-0 flex items-center gap-3 pt-3 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-white">{currentSong.title}</p>
                <p className="truncate text-xs text-zinc-300">{currentSong.artist_name}</p>
              </div>
              <button
                onClick={() => { setFsFill(!fsFill); pokeFsControls(); }}
                className={`${pe} rounded-full bg-black/50 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur transition-colors hover:bg-orange-500`}
              >
                {fsFill ? "Fit" : "Fill"}
              </button>
              <button
                onClick={toggleFullscreen}
                aria-label="Exit fullscreen"
                className={`${pe} rounded-full bg-black/50 p-2 text-white backdrop-blur transition-colors hover:bg-orange-500`}
              >
                <Minimize2 size={18} />
              </button>
            </div>

            {/* Centre transport */}
            <div className="absolute inset-0 flex items-center justify-center gap-10 sm:gap-16">
              <button onClick={playPrevious} aria-label="Previous" className={`${pe} rounded-full bg-black/40 p-3 text-white backdrop-blur`}>
                <SkipBack size={22} fill="white" />
              </button>
              <button
                onClick={() => { setIsPlaying(!isPlaying); pokeFsControls(); }}
                aria-label={isPlaying ? "Pause" : "Play"}
                className={`${pe} rounded-full bg-black/50 p-4 text-white backdrop-blur`}
              >
                {isLoading ? (
                  <Loader2 size={32} className="animate-spin" />
                ) : isPlaying ? (
                  <Pause size={32} fill="white" />
                ) : (
                  <Play size={32} fill="white" className="ml-0.5" />
                )}
              </button>
              <button onClick={playNext} aria-label="Next" className={`${pe} rounded-full bg-black/40 p-3 text-white backdrop-blur`}>
                <SkipForward size={22} fill="white" />
              </button>
            </div>

            {/* Time + seek bar */}
            <div className="absolute inset-x-0 bottom-0 pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
              <span className="text-xs font-medium tabular-nums text-white">
                {fmt(currentTime)} / {fmt(duration)}
              </span>
              <input
                type="range"
                min="0"
                max={duration || 0}
                step="0.1"
                value={currentTime}
                onChange={(e) => { handleSeek(e); pokeFsControls(); }}
                className={`${pe} block h-6 w-full cursor-pointer accent-orange-500`}
              />
            </div>
          </div>
        );
      })()}

      {/* Persistent Audio Bar.
          Normal: sits above the phone tab bar; slides down when idle on desktop.
          Fullscreen: overlays the bottom of the video and fades after a few seconds; tap the video to bring it back. */}
      <div
        ref={barRef}
        onFocusCapture={() => setIsBarHidden(false)}
        className={`fixed bottom-[calc(4rem+env(safe-area-inset-bottom))] lg:bottom-0 left-0 right-0 h-20 md:h-24 bg-black/95 border-t border-white/10 px-4 md:px-6 flex items-center justify-between z-[99999999] backdrop-blur-xl transition-transform duration-300 ease-in-out ${isFullscreen ? "hidden" : ""} ${
          isBarHidden ? "translate-y-[calc(100%-3px)]" : "translate-y-0"
        }`}
      >
        {/* Thin progress line that stays visible while the bar is tucked away */}
        <div
          className={`absolute top-0 left-0 h-[3px] bg-orange-500 transition-opacity duration-300 pointer-events-none ${
            isBarHidden && !isFullscreen ? "opacity-100" : "opacity-0"
          }`}
          style={{ width: `${(currentTime / (duration || 1)) * 100}%` }}
        />

        <div className="flex items-center gap-3 md:gap-4 w-[30%] sm:w-[28%] md:w-[30%]">
          <div className="relative group flex-shrink-0">
            <img 
              src={currentSong.cover_url} 
              className={`h-10 w-10 md:h-12 md:w-12 rounded-lg object-cover border border-white/10 cursor-pointer transition-all duration-500 ${isLoading ? 'blur-sm scale-90' : 'blur-0 scale-100'}`} 
              onClick={() => {
                setIsMiniPlayer(false);
                setIsExpanded(true);
              }} 
            />
            {isLoading && <Loader2 size={16} className="absolute inset-0 m-auto animate-spin text-orange-500" />}
          </div>
          <div className="hidden sm:block truncate pr-2">
            <h4 className={`text-xs font-semibold truncate ${isLoading ? 'animate-pulse text-zinc-500' : 'text-white'}`}>
              {isLoading ? "Loading..." : currentSong.title}
            </h4>
            
            <div className="flex items-center gap-2 mt-0.5 max-w-full">
              <p className="text-xs text-zinc-400 font-normal truncate max-w-[60%]">
                {currentSong.artist_name}
              </p>
              <button 
                onClick={handleToggleSubscribe}
                className={`text-xs px-2 py-0.5 rounded-full transition-all duration-300 flex-shrink-0 font-semibold ${
                  isSubscribed 
                    ? 'bg-zinc-800 text-zinc-400 border border-white/5' 
                    : 'bg-orange-500 hover:bg-orange-600 text-white'
                }`}
              >
                {isSubscribed ? "Subscribed" : "Subscribe"}
              </button>
            </div>
          </div>
          
          <button 
            onClick={(e) => {
              e.stopPropagation();
              setIsMiniPlayer(false);
              setIsExpanded(true);
            }}
            className="text-zinc-500 hover:text-white transition-colors ml-1 hidden md:block flex-shrink-0"
          >
            <MessageSquare size={15} />
          </button>
        </div>

        <div className="flex flex-col items-center gap-1 md:gap-2 w-[55%] sm:w-[50%] md:w-[40%]">
          <div className="flex items-center gap-4 md:gap-6">
            <Shuffle size={16} onClick={() => setIsShuffle(!isShuffle)} className={`cursor-pointer hidden sm:block ${isShuffle ? 'text-orange-500' : 'text-zinc-500 hover:text-white'}`} />
            <SkipBack onClick={playPrevious} className="text-zinc-400 hover:text-white cursor-pointer" size={18} />
            
            <button 
              onClick={(e) => {
                e.stopPropagation();
                setIsPlaying(!isPlaying);
              }} 
              className="bg-white p-2 md:p-2.5 rounded-full hover:scale-110 active:scale-95 transition"
            >
              {isLoading ? (
                <Loader2 size={18} className="animate-spin text-black" />
              ) : isPlaying ? (
                <Pause fill="black" size={18} className="text-black"/>
              ) : (
                <Play fill="black" size={18} className="text-black ml-0.5"/>
              )}
            </button>

            <SkipForward onClick={playNext} className="text-zinc-400 hover:text-white cursor-pointer" size={18} />
            <Repeat size={16} onClick={() => setIsRepeat(!isRepeat)} className={`cursor-pointer hidden sm:block ${isRepeat ? 'text-orange-500' : 'text-zinc-500 hover:text-white'}`} />
          </div>
          
          <div className="relative w-full group flex items-center h-4">
            <input 
              type="range" min="0" max={duration || 0} value={currentTime} onChange={handleSeek}
              className="absolute w-full h-1 bg-zinc-800 rounded-full appearance-none cursor-pointer z-10 opacity-0 group-hover:opacity-100 transition-opacity accent-orange-500"
            />
            <div className="absolute w-full h-1 bg-zinc-800 rounded-full overflow-hidden">
              <div 
                className={`h-full bg-orange-500 transition-all duration-100 ${isLoading ? 'animate-pulse opacity-50' : ''}`} 
                style={{ width: `${(currentTime / (duration || 1)) * 100}%` }} 
              />
            </div>
          </div>
        </div>

        {/* Right Controls Bar (fullscreen buttons moved onto the video) */}
        <div className="w-[15%] sm:w-[22%] md:w-[30%] flex justify-end items-center gap-2 md:gap-4">
            {/* Download button with MP3 / MP4 switcher */}
            <div ref={downloadMenuRef} className="relative">
              <button 
                onClick={handleToggleDownloadMenu} 
                className={`transition-colors ${showDownloadMenu || isDownloading ? 'text-orange-500' : 'text-zinc-500 hover:text-white'}`}
                title="Download"
              >
                {isDownloading ? (
                  <Loader2 size={18} className="animate-spin text-orange-500" />
                ) : (
                  <Download size={18} />
                )}
              </button>

              {(showDownloadMenu || isDownloading) && (
                <div 
                  onClick={(e) => e.stopPropagation()}
                  className="absolute bottom-full right-0 mb-4 w-48 rounded-xl border border-white/10 bg-zinc-950 p-1.5 shadow-2xl z-[100000000]"
                >
                  {isDownloading ? (
                    <p className="px-3 py-2 text-xs text-zinc-300 animate-pulse">{downloadLabel}</p>
                  ) : (
                    <>
                      <button
                        onClick={handleDownloadMp3}
                        className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-white hover:bg-white/10 transition-colors"
                      >
                        <Music size={15} className="text-orange-500" /> Audio (MP3)
                      </button>
                      <button
                        onClick={handleDownloadMp4}
                        className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-white hover:bg-white/10 transition-colors"
                      >
                        <Video size={15} className="text-orange-500" /> Video (MP4)
                      </button>
                      {downloadError && (
                        <p className="px-3 py-1.5 text-xs text-red-400">{downloadError}</p>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="hidden md:flex items-center">
                <Volume2 size={18} className="text-orange-500 mr-2" />
                <input 
                  type="range" 
                  min="0" 
                  max="1" 
                  step="0.01" 
                  value={volume} 
                  onChange={(e) => setVolume(Number(e.target.value))} 
                  className="w-16 lg:w-24 accent-orange-500 cursor-pointer" 
                />
            </div>
        </div>
      </div>

      {/* Auth Modal Overlay */}
      <AnimatePresence>
        {showAuthModal && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/80 backdrop-blur-md z-[100000000] flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-[#0a0a0a] border border-white/10 w-full max-w-md rounded-[2.5rem] p-8 sm:p-12 shadow-[0_0_50px_rgba(249,115,22,0.15)] relative"
            >
              <div className="flex justify-between items-center mb-8">
                <h2 className="text-xl font-bold text-orange-500 tracking-tight">
                  Access Denied
                </h2>
                <button onClick={() => setShowAuthModal(false)} className="text-zinc-500 hover:text-white transition-all">
                  <X size={24} />
                </button>
              </div>
              <div className="text-center py-4">
                <Lock className="text-orange-500 mx-auto mb-5 animate-bounce" size={44} />
                <p className="font-normal text-zinc-400 mb-8 px-2 text-xs sm:text-sm leading-relaxed">
                  Login to join the community, like songs and post public comments
                </p>
                <Link 
                  href="/login" 
                  onClick={() => {
                    setShowAuthModal(false);
                    setIsExpanded(false);    // close the full-screen player so the login page is visible
                    setIsMiniPlayer(false);  // and hide the floating video; music keeps playing in the bar
                  }}
                  className="block w-full bg-white text-black font-semibold text-xs tracking-wide py-4 rounded-xl hover:bg-orange-500 hover:text-white transition-all text-center"
                >
                  Sign In Now
                </Link>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>,
    document.body
  );
}
