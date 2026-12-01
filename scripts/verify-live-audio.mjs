// 重点验证：缓存未命中（改语速使缓存键失效）后首次点击，是否仍走 AI 音频而不是系统音
import { chromium } from "@playwright/test";

const URL = "https://english.lulunote.top";
const browser = await chromium.launch();
const context = await browser.newContext({
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
});
const page = await context.newPage();
await page.addInitScript(() => {
  const w = window;
  w.__probe = { systemSpeech: [], playCalls: [], playing: [] };
  const realSpeak = window.speechSynthesis.speak.bind(window.speechSynthesis);
  window.speechSynthesis.speak = (u) => { w.__probe.systemSpeech.push(u.text); return realSpeak(u); };
  const RealAudio = window.Audio;
  window.Audio = function (...args) {
    const el = new RealAudio(...args);
    const realPlay = el.play.bind(el);
    el.play = function () {
      w.__probe.playCalls.push({ muted: el.muted, volume: el.volume, t: Date.now() });
      const p = realPlay();
      p.then(() => w.__probe.playing.push({ cur: el.currentTime, dur: el.duration, muted: el.muted, vol: el.volume })).catch(() => {});
      return p;
    };
    return el;
  };
  window.Audio.prototype = RealAudio.prototype;
});
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user: "teefs" }) });
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(4000);

// 改语速 => 缓存键变化 => 内存/IndexedDB 全部失效，模拟"点的时候还没预取"
const slider = page.locator(".speed-range").first();
await slider.evaluate((el) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(el, "1.25");
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.waitForTimeout(600);
console.log("当前语速:", await page.locator(".speed-range").first().inputValue());

async function probe(label, locator) {
  await page.evaluate(() => { window.__probe.systemSpeech = []; window.__probe.playCalls = []; window.__probe.playing = []; });
  const btn = locator.getByRole("button", { name: /朗读/ }).first();
  await btn.click({ timeout: 15000 });
  await page.waitForTimeout(5000);
  const res = await page.evaluate(() => ({
    system: window.__probe.systemSpeech.slice(),
    plays: window.__probe.playCalls.length,
    playing: window.__probe.playing.slice(),
    badge: (Array.from(document.querySelectorAll(".chip")).map((c) => c.textContent).find((t) => t && t.includes("音色")) || "").trim(),
    status: (document.querySelector(".audio-error") || {}).textContent || "",
  }));
  console.log("### " + label);
  console.log("   系统朗读次数 = " + res.system.length);
  console.log("   AI 音频 play 调用 = " + res.plays);
  console.log("   播放状态 = " + JSON.stringify(res.playing));
  console.log("   徽标 = " + JSON.stringify(res.badge));
  if (res.status) console.log("   错误提示 = " + res.status.trim().slice(0, 60));
}

await probe("改语速后首次点短文", page.locator(".para").first());
await probe("改语速后首次点对话", page.locator(".line").first());

// 新词卡需要展开
const wordCard = page.locator(".word").first();
await wordCard.locator(".word-top").click();
await page.waitForTimeout(500);
await probe("改语速后首次点新词", page.locator(".word").first());

await browser.close();
