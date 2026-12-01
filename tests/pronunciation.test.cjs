require('./load-typescript.cjs');
const { test, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');

let player;
let audioCache;
const previousWindow = global.window;
const previousDocument = global.document;

afterEach(() => {
  player?.stopPronunciation();
  mock.restoreAll();
  if (previousWindow === undefined) delete global.window; else global.window = previousWindow;
  if (previousDocument === undefined) delete global.document; else global.document = previousDocument;
});

/** 重新加载发音模块，避免上一条用例的媒体元素/缓存残留 */
function reload() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes('pronunciation') || key.includes('audio-cache')) delete require.cache[key];
  }
}

/** 造一个浏览器环境：记录系统朗读与 HTMLAudio 播放行为 */
function browser(options = {}) {
  const spoken = [];
  const played = [];
  const synthesis = { cancel() {}, resume() {}, getVoices: () => [], speak: (utterance) => spoken.push(utterance) };
  const instances = [];

  class FakeAudio {
    constructor() {
      this.src = '';
      this.muted = false;
      this.volume = 1;
      this.paused = true;
      instances.push(this);
    }
    pause() { this.paused = true; }
    removeAttribute() {}
    setAttribute() {}
    play() {
      this.paused = false;
      played.push(this);
      if (options.rejectPlay) return Promise.reject(new DOMException('blocked', 'NotAllowedError'));
      // 模拟浏览器：真正开始播放后触发 onplaying
      queueMicrotask(() => this.onplaying && this.onplaying());
      return Promise.resolve();
    }
  }

  global.window = {
    navigator: { userAgent: options.userAgent || 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile Safari/604.1', platform: options.platform || 'iPhone', maxTouchPoints: 5 },
    speechSynthesis: synthesis,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    Audio: FakeAudio,
  };
  global.document = { body: { appendChild() {} } };
  if (!global.URL.createObjectURL) global.URL.createObjectURL = () => 'blob:mock';
  if (!global.URL.revokeObjectURL) global.URL.revokeObjectURL = () => undefined;

  reload();
  player = require('../src/lib/pronunciation.ts');
  audioCache = require('../src/lib/audio-cache.ts');
  return { spoken, played, instances };
}

test('点击播放时永远不会自动使用系统朗读（iPhone 同样只走 AI 音色）', () => {
  const { spoken, played } = browser();
  const blob = new Blob(['ai-audio'], { type: 'audio/mpeg' });
  audioCache.memorySet(audioCache.audioKey('Hello there.', 1, ''), blob);
  player.startPronunciation('Hello there.', { onState() {} });
  assert.equal(spoken.length, 0, '不得自动朗读系统语音');
  assert.equal(played.length, 1, '必须播放 AI 生成的音频');
});

test('缓存未命中时走 /api/tts 取模型音频，同样不碰系统朗读', async () => {
  const { spoken } = browser();
  const blob = new Blob(['ai-audio'], { type: 'audio/mpeg' });
  mock.method(globalThis, 'fetch', async () => new Response(blob, { headers: { 'content-type': 'audio/mpeg' } }));
  const source = await new Promise((resolve, reject) => {
    player.startPronunciation('Good morning.', {
      onState: (state) => { if (state === 'playing') resolve('model'); if (state === 'error') reject(new Error('playback failed')); },
    });
  });
  assert.equal(source, 'model');
  assert.equal(spoken.length, 0, '取不到模型音频也不得自动回落系统朗读');
});

test('播放被浏览器拒绝时给出可重试提示，而不是切到系统音', async () => {
  const { spoken } = browser({ rejectPlay: true });
  const blob = new Blob(['ai-audio'], { type: 'audio/mpeg' });
  audioCache.memorySet(audioCache.audioKey('Hello.', 1, ''), blob);
  const error = await new Promise((resolve) => {
    player.startPronunciation('Hello.', { onState: (state, message) => { if (state === 'error') resolve(message); } });
  });
  assert.match(error, /再点一次/);
  assert.equal(spoken.length, 0);
});

test('解锁音频不会把音量压成 0（否则后续 AI 音频全程静音）', () => {
  const { instances } = browser();
  const blob = new Blob(['ai-audio'], { type: 'audio/mpeg' });
  audioCache.memorySet(audioCache.audioKey('Hi.', 1, ''), blob);
  player.startPronunciation('Hi.', { onState() {} });
  const audio = instances[instances.length - 1];
  assert.equal(audio.volume, 1);
  assert.equal(audio.muted, false);
});

test('只有用户显式要求系统朗读时才用系统语音', () => {
  const { spoken } = browser();
  player.startPronunciation('Hello.', { forceSystem: true, onState() {} });
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].lang, 'en-US');
  assert.equal(spoken[0].volume, 1);
});

test('系统朗读被拒绝时不会静默成功，而是报错让用户重试', () => {
  const { spoken } = browser();
  const states = [];
  player.startPronunciation('Hello.', { forceSystem: true, onState: (state, error) => states.push({ state, error }) });
  spoken[0].onerror({ error: 'not-allowed' });
  assert.equal(states.at(-1).state, 'error');
  assert.ok(states.at(-1).error);
});

test('系统朗读长时间不启动时给出错误而不是假装在播放', (context) => {
  browser();
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const states = [];
  player.startPronunciation('Hello.', { forceSystem: true, onState: (state) => states.push(state) });
  context.mock.timers.tick(8000);
  assert.equal(states.at(-1), 'error');
  context.mock.timers.reset();
});
