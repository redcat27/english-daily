import { createHash } from "node:crypto";
import { synthesizeSpeech, isMiniMaxConfigured, TTS_SPEED, TTS_VOICE } from "@/lib/minimax";
import { getPrisma, isDatabaseConfigured } from "@/lib/db";

export const maxDuration = 180;

// 服务端音频缓存：同一段文本第二次直接秒回，同时省掉 MiniMax 的一次计费
const CACHE_TTL_DAYS = 14;
const CACHE_MAX_ROWS = 1200;

type Bytes = Uint8Array<ArrayBuffer>;

/** Buffer -> 独立 ArrayBuffer 支撑的 Uint8Array（Node 24 的泛型要求） */
function toBytes(buffer: Buffer): Bytes {
  const arrayBuffer = new ArrayBuffer(buffer.length);
  new Uint8Array(arrayBuffer).set(buffer);
  return new Uint8Array(arrayBuffer);
}

function toBlob(bytes: Bytes, mime: string): Blob {
  return new Blob([bytes], { type: mime });
}

function cacheKey(text: string, speed: number, phonemes: string) {
  return createHash("sha256")
    .update(`${TTS_VOICE}|${speed}|${phonemes}|${text}`)
    .digest("hex");
}

async function readCache(key: string): Promise<Bytes | null> {
  if (!isDatabaseConfigured()) return null;
  try {
    const row = await getPrisma().ttsCache.findUnique({ where: { key } });
    if (!row) return null;
    return toBytes(Buffer.from(row.bytes));
  } catch {
    return null;
  }
}

async function writeCache(key: string, bytes: Bytes) {
  if (!isDatabaseConfigured()) return;
  try {
    const prisma = getPrisma();
    await prisma.ttsCache.upsert({
      where: { key },
      update: { bytes, size: bytes.length },
      create: { key, bytes, size: bytes.length },
    });
    // 顺手清理：过期条目 + 数量上限（免费额度友好）
    const cutoff = new Date(Date.now() - CACHE_TTL_DAYS * 86400000);
    await prisma.ttsCache.deleteMany({ where: { createdAt: { lt: cutoff } } });
    const count = await prisma.ttsCache.count();
    if (count > CACHE_MAX_ROWS) {
      const stale = await prisma.ttsCache.findMany({
        orderBy: { createdAt: "asc" },
        take: count - CACHE_MAX_ROWS,
        select: { key: true },
      });
      if (stale.length) {
        await prisma.ttsCache.deleteMany({ where: { key: { in: stale.map((row) => row.key) } } });
      }
    }
  } catch (error) {
    console.error("[tts] 写缓存失败:", error);
  }
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const text = String(body?.text || "").slice(0, 600);
  if (!text) return Response.json({ ok: false, error: "text required" }, { status: 400 });

  // 语速由用户控制：0.6（很慢）~ 1.4（偏快），默认沿用服务端配置的语速
  const requested = Number(body?.speed);
  const speed = Number.isFinite(requested) && requested > 0
    ? Math.max(0.6, Math.min(1.4, requested))
    : TTS_SPEED;

  // 音标覆盖：单词播放时按页面上显示的音标发音
  const word = typeof body?.word === "string" ? body.word.trim().slice(0, 60) : "";
  const phonemes = typeof body?.phonemes === "string"
    ? body.phonemes.trim().replace(/^\/+|\/+$/g, "").slice(0, 80)
    : "";
  const pronunciation = word && phonemes ? [{ word, phonemes }] : undefined;

  const key = cacheKey(text, speed, phonemes);
  const cached = await readCache(key);
  if (cached && cached.length) {
    return new Response(toBlob(cached, "audio/mpeg"), {
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "public, max-age=604800",
        "X-Tts-Cache": "hit",
      },
    });
  }

  if (!isMiniMaxConfigured()) {
    return Response.json({ ok: false, error: "MiniMax 未配置" }, { status: 503 });
  }

  try {
    const result = await synthesizeSpeech(text, { speed, pronunciation });
    if (!result) return Response.json({ ok: false, error: "TTS 无音频" }, { status: 502 });
    const bytes = toBytes(result.audio);
    await writeCache(key, bytes);
    return new Response(toBlob(bytes, result.mime), {
      headers: {
        "Content-Type": result.mime,
        "Cache-Control": "public, max-age=604800",
        "X-Tts-Cache": "miss",
      },
    });
  } catch (error) {
    console.error("[tts] 失败:", error);
    return Response.json({ ok: false, error: "TTS 失败" }, { status: 502 });
  }
}
