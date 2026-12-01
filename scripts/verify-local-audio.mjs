// 本地验证（生产构建）：嵌套 button 已消除、水合无错、喇叭可点且走 AI 音频
import { chromium } from "@playwright/test";
const BASE = "http://127.0.0.1:3120";
const browser = await chromium.launch();
const context = await browser.newContext({
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
});
const page = await context.newPage();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
page.on("pageerror", (e) => errors.push("pageerror:" + String(e).slice(0, 160)));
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
      w.__probe.playCalls.push({ muted: el.muted, volume: el.volume });
      const p = realPlay();
      p.then(() => w.__probe.playing.push({ dur: Math.round(el.duration * 100) / 100, muted: el.muted, vol: el.volume })).catch((e) => w.__probe.playing.push({ err: String(e).slice(0, 40) }));
      return p;
    };
    return el;
  };
  window.Audio.prototype = RealAudio.prototype;
});
await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user: "teefs" }) });
});
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(3500);

const nested = await page.evaluate(() => document.querySelectorAll("button button").length);
console.log("嵌套 button 数量 =", nested, "(应为 0)");
console.log("控制台错误:", errors.slice(0, 4));

async function probe(label, fn, wait = 3500) {
  await page.evaluate(() => { window.__probe.systemSpeech = []; window.__probe.playCalls = []; window.__probe.playing = []; });
  await fn();
  await page.waitForTimeout(wait);
  const res = await page.evaluate(() => ({
    system: window.__probe.systemSpeech.length,
    plays: window.__probe.playCalls.length,
    playing: window.__probe.playing.slice(),
    status: (document.querySelector(".audio-error") || {}).textContent || "",
  }));
  console.log(label + " => 系统音=" + res.system + " AIplay=" + res.plays + " " + JSON.stringify(res.playing) + (res.status ? " 错误=" + res.status.trim().slice(0, 40) : ""));
}

// 喇叭按钮现在能被 role=button + name 精确命中
await probe("新词-朗读单词", async () => {
  await page.locator(".card.word").first().getByRole("button", { name: "朗读单词" }).click({ timeout: 10000 });
});
await probe("对话-朗读", async () => {
  await page.locator(".line").first().getByRole("button", { name: "朗读" }).click({ timeout: 10000 });
});
await probe("短文-朗读第1段", async () => {
  await page.locator(".para").first().getByRole("button", { name: "朗读第 1 段" }).click({ timeout: 10000 });
});
await browser.close();
