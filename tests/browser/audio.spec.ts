import { test, expect } from "@playwright/test";

test.beforeEach(async ({ context, page }) => {
  await context.addCookies([{ name: "english_user", value: "teefs", domain: "127.0.0.1", path: "/" }]);
  await page.addInitScript(() => {
    const state = { inClick: false, spoken: [] as { text: string; inClick: boolean }[], plays: 0, current: null as SpeechSynthesisUtterance | null };
    Object.defineProperty(window, "__audioTest", { value: state });
    document.addEventListener("click", () => {
      state.inClick = true;
      setTimeout(() => { state.inClick = false; }, 0);
    }, true);
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: class { text: string; constructor(text: string) { this.text = text; } },
    });
    Object.defineProperty(window, "speechSynthesis", { value: {
      getVoices: () => [],
      cancel: () => { state.current = null; },
      resume() {},
      speak(utterance: SpeechSynthesisUtterance) {
        state.spoken.push({ text: utterance.text, inClick: state.inClick });
        state.current = utterance;
        setTimeout(() => { utterance.onstart?.(new Event("start") as SpeechSynthesisEvent); }, 10);
      },
    } });
    // 记录 AI 音频播放次数；默认放行，个别用例再改成拒绝
    const original = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function patched(this: HTMLMediaElement) {
      state.plays++;
      return original.call(this);
    };
  });
});

test("点击朗读只走 AI 音色，不会自动调用系统朗读", async ({ page }, info) => {
  test.skip(info.project.name !== "Desktop Chromium");
  await page.goto("/");
  const word = page.locator(".word").first();
  await word.locator(".word-top").click();
  await word.getByRole("button", { name: "朗读", exact: true }).click();
  await expect(page.getByRole("button", { name: "停止朗读" }).first()).toBeVisible();
  const spoken = await page.evaluate(() => Reflect.get(window, "__audioTest").spoken as { text: string }[]);
  expect(spoken).toHaveLength(0);
  await page.getByRole("button", { name: "停止朗读" }).first().click();
});

test("AI 音频取不到时只提示重试，不自动改用系统朗读", async ({ page }, info) => {
  test.skip(info.project.name !== "Desktop Chromium");
  await page.route("**/api/tts", async (route) => route.fulfill({ status: 502, contentType: "application/json", body: "{}" }));
  await page.goto("/");
  const word = page.locator(".word").first();
  await word.locator(".word-top").click();
  await word.getByRole("button", { name: "朗读", exact: true }).click();
  await expect(word.getByRole("status")).toContainText("重试");
  const spoken = await page.evaluate(() => Reflect.get(window, "__audioTest").spoken as { text: string }[]);
  expect(spoken).toHaveLength(0);
});

test("报错之后再点一次仍然走 AI 音色，不会回落系统音", async ({ page }, info) => {
  test.skip(info.project.name !== "Desktop Chromium");
  await page.route("**/api/tts", async (route) => route.fulfill({ status: 502, contentType: "application/json", body: "{}" }));
  await page.goto("/");
  const word = page.locator(".word").first();
  await word.locator(".word-top").click();
  await word.getByRole("button", { name: "朗读", exact: true }).click();
  await expect(word.getByRole("status")).toContainText("重试");
  await word.getByRole("button", { name: "朗读", exact: true }).click();
  const spoken = await page.evaluate(() => Reflect.get(window, "__audioTest").spoken as { text: string }[]);
  expect(spoken).toHaveLength(0);
});

test("用户显式选择系统朗读时才会用到系统语音", async ({ page }, info) => {
  test.skip(info.project.name !== "Desktop Chromium");
  await page.route("**/api/tts", async (route) => route.fulfill({ status: 502, contentType: "application/json", body: "{}" }));
  await page.goto("/");
  const word = page.locator(".word").first();
  await word.locator(".word-top").click();
  await word.getByRole("button", { name: "朗读", exact: true }).click();
  await expect(word.getByRole("status")).toContainText("重试");
  await word.getByRole("button", { name: "使用系统朗读" }).click();
  await expect(page.getByRole("button", { name: "停止朗读" }).first()).toBeVisible();
  const spoken = await page.evaluate(() => Reflect.get(window, "__audioTest").spoken as { text: string }[]);
  expect(spoken.length).toBeGreaterThan(0);
});

test("iPhone 上播放短文和对话不会自动使用系统朗读", async ({ page }, info) => {
  test.skip(info.project.name !== "iPhone WebKit");
  await page.goto("/");
  const line = page.locator(".line").first();
  await line.getByRole("button", { name: "朗读", exact: true }).click();
  await expect(page.getByRole("button", { name: "停止朗读" }).first()).toBeVisible();
  const spoken = await page.evaluate(() => Reflect.get(window, "__audioTest").spoken as { text: string }[]);
  expect(spoken).toHaveLength(0);
});

test("浏览器拒绝播放时暴露错误而不是静默失败", async ({ page }, info) => {
  test.skip(info.project.name !== "Desktop Chromium");
  await page.route("**/api/tts", async (route) => route.fulfill({ status: 200, contentType: "audio/mpeg", body: Buffer.from("test-audio") }));
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("Gesture required", "NotAllowedError"));
  });
  await page.goto("/");
  const word = page.locator(".word").first();
  await word.locator(".word-top").click();
  await word.getByRole("button", { name: "朗读", exact: true }).click();
  await expect(word.getByRole("status")).toContainText("重试");
});
