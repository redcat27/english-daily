CREATE TABLE IF NOT EXISTS "english"."tts_cache" (
    "key" VARCHAR(64) NOT NULL,
    "bytes" BYTEA NOT NULL,
    "size" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tts_cache_pkey" PRIMARY KEY ("key")
);
CREATE INDEX IF NOT EXISTS "tts_cache_createdAt_idx" ON "english"."tts_cache"("createdAt");
