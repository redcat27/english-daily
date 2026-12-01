// 应用 tts_cache 迁移（幂等）
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { readFileSync } = require('fs');
function loadEnv(file){const out={};for(const l of readFileSync(file,'utf8').split(/\r?\n/)){const t=l.trim();if(!t||t.startsWith('#'))continue;const e=t.indexOf('=');if(e<0)continue;const k=t.slice(0,e).trim();let v=t.slice(e+1).trim();if(v.startsWith('"')||v.startsWith("'")){const q=v[0];const i=v.indexOf(q,1);v=i>0?v.slice(1,i):v.slice(1);}else{const h=v.indexOf(' #');v=h>=0?v.slice(0,h).trim():v;}if(v)out[k]=v;}return out;}
const env = loadEnv('.env');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
(async () => {
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "english"."tts_cache" (
    "key" VARCHAR(64) NOT NULL,
    "bytes" BYTEA NOT NULL,
    "size" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tts_cache_pkey" PRIMARY KEY ("key"))`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "tts_cache_createdAt_idx" ON "english"."tts_cache"("createdAt")`);
  const rows = await prisma.$queryRawUnsafe(`SELECT table_name::text AS table_name FROM information_schema.tables WHERE table_schema='english' ORDER BY table_name`);
  console.log('english 表: ' + rows.map(r => r.table_name).join(', '));
  await prisma.$disconnect();
})().catch(e => { console.error('ERR ' + e.message); process.exit(1); });

