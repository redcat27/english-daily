import { audioKey, cacheGet, cachePut, memoryGet, prefetchAudio } from "./audio-cache";

export type PlaybackState = "loading" | "playing" | "idle" | "error";
export type AudioSource = "model" | "system" | "unknown";

type AudioCache = { read: (text: string) => Promise<Blob | null>; write?: (text: string, blob: Blob) => Promise<void> };
type Options = {
  forceSystem?: boolean;
  speed?: number;
  /** 单个词条的音标，传给后端做发音覆盖 */
  phonetic?: string;
  cache?: AudioCache;
  onState: (state: PlaybackState, message?: string) => void;
  onSource?: (source: AudioSource) => void;
};
type Playback = { stop: () => void; utterance?: SpeechSynthesisUtterance };

let active: Playback | undefined;

const sourceListeners = new Set<(source: AudioSource) => void>();

/** 订阅"当前用的什么音源"，用于在界面上显示 AI 音色 / 系统音色 */
export function onAudioSource(listener: (source: AudioSource) => void): () => void {
  sourceListeners.add(listener);
  return () => {
    sourceListeners.delete(listener);
  };
}

function notifySource(source: AudioSource) {
  for (const listener of sourceListeners) listener(source);
}

// iOS 解锁：HTMLMediaElement 在用户手势之外调用 play() 会被拒绝。
// 先在点击手势里同步播一段 50ms 静音，之后异步拿到模型音频也能正常播放。
let unlocked = false;

function silentWav(): Blob {
  const sampleRate = 8000;
  const samples = 400; // 50ms
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const writeText = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeText(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, samples * 2, true);
  return new Blob([buffer], { type: "audio/wav" });
}

/** 在用户手势里同步调用，解锁后续异步播放 */
export function unlockAudio() {
  if (unlocked || typeof window === "undefined") return;
  unlocked = true;
  try {
    const audio = getModelAudio();
    const url = URL.createObjectURL(silentWav());
    audio.pause();
    // silentWav 全是零采样，正常音量播放也听不到任何声音，
    // 所以这里不需要压音量（压音量会让后续真实音频也静音）。
    audio.muted = false;
    audio.volume = 1;
    audio.src = url;
    const result = audio.play();
    if (result && typeof result.then === "function") {
      result.catch(() => undefined);
    }
    setTimeout(() => {
      try {
        // 已经被真实音频顶替时才回收静音 URL；
        // 不清空 src、不调用 load()，避免重置 iOS 的播放解锁状态
        if (audio.src !== url) URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }, 1500);
  } catch {
    /* ignore */
  }
}

export function stopPronunciation() {
  active?.stop();
}

/** 预取本页要朗读的文本，让 iOS 点击时能同步播放模型音色 */
export function primePronunciations(
  texts: (string | { text: string; phonetic?: string })[],
  speed = 1,
  onProgress?: (loaded: number, total: number) => void
) {
  return prefetchAudio(texts, { concurrency: 8, speed, onDone: onProgress });
}

// iOS 对游离的 Audio 元素很挑：必须挂在文档里，而且要复用同一个元素，
// 否则 play() 会被静默拒绝（听不到声音）。
let modelAudio: HTMLAudioElement | null = null;

function getModelAudio(): HTMLAudioElement {
  if (!modelAudio) {
    modelAudio = new window.Audio();
    modelAudio.preload = "auto";
    modelAudio.setAttribute("playsinline", "true");
    modelAudio.style.display = "none";
    document.body.appendChild(modelAudio);
  }
  return modelAudio;
}

/** 播放已经取到手的模型音频（必须同步调用，才能保住 iOS 的用户手势） */
function playModelBlob(
  blob: Blob,
  report: (state: PlaybackState) => void,
  finish: (error?: string) => void,
  registerCleanup: (fn: () => void) => void
) {
  const url = URL.createObjectURL(blob);
  const audio = getModelAudio();
  audio.pause();
  audio.muted = false;
  audio.volume = 1;
  audio.src = url;
  registerCleanup(() => {
    audio.onplaying = null;
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    // 不清空 src：保留 iOS 已解锁的媒体元素，下一段音频可以直接播
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }, 1000);
  });
  audio.onplaying = () => report("playing");
  audio.onended = () => finish();
  audio.onerror = () => finish("AI 音频播放失败，请再点一次重试。");
  report("loading");
  const result = audio.play();
  if (result && typeof result.then === "function") {
    result.catch(() => finish("播放未启动，请再点一次重试。"));
  }
}

// iOS 的 speak() 必须在原始点击调用栈内执行，前面不能 await 缓存或网络。
export function startPronunciation(text: string, options: Options): () => void {
  stopPronunciation();
  let cancelled = false;
  let cleanup = () => {};
  const playback: Playback = {
    stop: () => {
      if (cancelled) return;
      cancelled = true;
      if (active === playback) active = undefined;
      cleanup();
      options.onState("idle");
    },
  };
  active = playback;
  const finish = (error?: string) => {
    if (cancelled) return;
    cancelled = true;
    if (active === playback) active = undefined;
    cleanup();
    options.onState(error ? "error" : "idle", error);
  };
  const report = (state: PlaybackState) => {
    if (!cancelled) options.onState(state);
  };

  const speakNow = (source: AudioSource = "system") => {
    if (typeof window === "undefined" || !window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      finish("当前浏览器无法朗读，请使用 Safari 打开后重试。");
      return;
    }
    const speech = window.speechSynthesis;
    try {
      const utterance = new window.SpeechSynthesisUtterance(text.trim());
      playback.utterance = utterance;
      utterance.lang = "en-US";
      // 系统朗读的语速和模型语速保持大致一致
      utterance.rate = Math.max(0.5, Math.min(1.6, speed * 0.95));
      utterance.volume = 1;
      const voices = speech.getVoices().filter((voice) => /^en[-_]/i.test(voice.lang));
      const voice =
        voices.find((voice) => /^en-US$/i.test(voice.lang) && /samantha|natural|enhanced|premium/i.test(voice.name)) ||
        voices.find((voice) => /^en-US$/i.test(voice.lang)) ||
        voices[0];
      if (voice) utterance.voice = voice;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let started = false;
      cleanup = () => {
        clearTimeout(timer);
        utterance.onstart = null;
        utterance.onend = null;
        utterance.onerror = null;
        speech.cancel();
        playback.utterance = undefined;
      };
      utterance.onstart = () => {
        started = true;
        clearTimeout(timer);
        options.onSource?.(source);
        notifySource(source);
        report("playing");
      };
      utterance.onend = () => finish();
      utterance.onerror = () => finish("未能播放。请调高媒体音量、检查静音及蓝牙输出，再点击重试。");
      report("loading");
      speech.cancel();
      speech.speak(utterance);
      speech.resume();
      if (!cancelled && !started) timer = setTimeout(() => finish("朗读未启动。请再次点击；仍无声时请在 Safari 中打开。"), 8000);
    } catch {
      finish("朗读未启动，请再次点击重试。");
    }
  };

  if (!text.trim()) {
    finish("没有可朗读的内容。");
    return () => playback.stop();
  }

  // 在用户手势里同步解锁音频会话，之后异步播放模型音频也能成功
  unlockAudio();

  const speed = options.speed ?? 1;
  const hint = options.phonetic || "";
  const cacheKey = audioKey(text, speed, hint);

  // 1) 内存里已有模型音频：直接同步播放（iOS 也能用上 MiniMax 音色）
  const primed = memoryGet(cacheKey);
  if (!options.forceSystem && primed) {
    options.onSource?.("model");
    notifySource("model");
    playModelBlob(
      primed,
      report,
      (error) => {
        if (!error) return finish();
        finish("AI 音频播放失败，请再点一次重试。");
      },
      (fn) => {
        cleanup = fn;
      }
    );
    return () => playback.stop();
  }

  // 2) 用户显式要求系统朗读（默认永远用 AI 音色）
  if (options.forceSystem) {
    options.onSource?.("system");
    notifySource("system");
    speakNow("system");
    return () => playback.stop();
  }

  report("loading");
  const abort = new AbortController();
  cleanup = () => abort.abort();
  void (async () => {
    try {
      let blob = (await options.cache?.read(cacheKey).catch(() => null)) ?? memoryGet(cacheKey) ?? null;
      if (cancelled) return;
      if (!blob) {
        const response = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            speed,
            ...(hint ? { word: text, phonemes: hint } : {}),
          }),
          // 服务端最长允许 180s，客户端不要过早掐断，避免"加载失败"
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60000)]),
        });
        if (!response.ok || !response.headers.get("content-type")?.startsWith("audio/")) {
          finish("AI 音频暂时取不到，请稍后再点一次重试。");
          return;
        }
        blob = await response.blob();
        if (!blob.size) throw new Error("empty audio");
        if (options.cache?.write) void options.cache.write(cacheKey, blob).catch(() => {});
      }
      if (cancelled) return;
      options.onSource?.("model");
    notifySource("model");
      playModelBlob(
        blob,
        report,
        (error) => {
          if (!error) return finish();
          finish("AI 音频播放失败，请再点一次重试。");
        },
        (fn) => {
          cleanup = fn;
        }
      );
    } catch {
      if (!cancelled) finish("AI 音频加载失败，请再点一次重试。");
    }
  })();

  return () => playback.stop();
}

export { cacheGet, cachePut };

