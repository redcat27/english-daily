// 线上最终验收：嵌套 button、水合错误、三类喇叭、系统音计数
import { chromium } from "@playwright/test";
const URL = "https://english.lulunote.top";
const browser = await chromium.launch();
const context = await browser.newContext({
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
});
const page = await context.newPage();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 140)); });
page.on("pageerror", (e) => errors.push("pageerror:" + String(e).slice(0, 140)));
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
      w.__probe.playCalls.push(1);
      const p = realPlay();
      p.then(() => w.__probe.playing.push({ dur: Math.round(el.duration * 100) / 100, muted: el.muted, vol: el.volume })).catch(() => {});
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
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(4000);

console.log("嵌套 button 数 =", await page.evaluate(() => document.querySelectorAll("button button").length), "(应为 0)");
console.log("控制台错误 =", errors.length ? errors.slice(0, 3) : "无");

async function probe(label, fn, wait = 3500) {
  await page.evaluate(() => { window.__probe.systemSpeech = []; window.__probe.playCalls = []; window.__probe.playing = []; });
  await fn();
  await page.waitForTimeout(wait);
  const r = await page.evaluate(() => ({
    sys: window.__probe.systemSpeech.length,
    plays: window.__probe.playCalls.length,
    playing: window.__probe.playing.slice(),
    badge: (Array.from(document.querySelectorAll(".chip")).map((c) => c.textContent).find((t) => t && t.includes("音色")) || "").trim(),
    err: (document.querySelector(".audio-error") || {}).textContent || "",
  }));
  console.log(label + " | 系统音=" + r.sys + " AI播放=" + JSON.stringify(r.playing) + " 徽标=" + JSON.stringify(r.badge) + (r.err ? " 错误=" + r.err.trim().slice(0,40) : ""));
}

await probe("今日新词  ", async () => { await page.locator(".card.word").first().getByRole("button", { name: "朗读单词" }).click({ timeout: 10000 }); });
await probe("情景对话  ", async () => { await page.locator(".line").first().getByRole("button", { name: "朗读" }).click({ timeout: 10000 }); });
await probe("今日短文  ", async () => { await page.locator(".para").first().getByRole("button", { name: "朗读第 1 段" }).click({ timeout: 10000 }); });
await probe("短文第2段 ", async () => { await page.locator(".para").nth(1).getByRole("button", { name: "朗读第 2 段" }).click({ timeout: 10000 }); });
await probe("例句(展开卡)", async () => {
  await page.locator(".card.word").first().locator(".word-toggle").click();
  await page.waitForTimeout(400);
  await page.locator(".card.word").first().getByRole("button", { name: "朗读例句" }).click({ timeout: 10000 });
});
await browser.close();
