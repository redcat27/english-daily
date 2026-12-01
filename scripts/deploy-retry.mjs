import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';

function loadEnvFile() {
  const out = {};
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq < 0) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v) out[k] = v;
  }
  return out;
}
const env = { ...process.env, ...loadEnvFile() };
const token = env.VERCEL_TOKEN;
if (!token) { console.error('missing VERCEL_TOKEN'); process.exit(1); }

const vars = ['DATABASE_URL','DIRECT_URL','MINIMAX_API_KEY','MINIMAX_BASE_URL','MINIMAX_CHAT_MODEL','MINIMAX_TTS_MODEL','MINIMAX_TTS_VOICE_ID','MINIMAX_VOICE_ID','MINIMAX_VOICE_SPEED'];

function run(args, label) {
  const r = spawnSync('npx', ['vercel', ...args, '--token', token, '--yes'], {
    cwd: process.cwd(), env, encoding: 'utf8', shell: true,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  appendFileSync('deploy-attempts.log', `\n===== ${label} (status=${r.status}) =====\n${out}\n`);
  return { ok: r.status === 0, out };
}

let deployed = false;
for (let attempt = 1; attempt <= 6 && !deployed; attempt += 1) {
  console.log(`--- deploy attempt ${attempt} ---`);
  const r = run(['deploy', '--prod'], 'deploy');
  if (r.ok) { deployed = true; break; }
  const tail = r.out.trim().split('\n').slice(-3).join(' | ');
  console.log('failed:', tail);
  await new Promise((res) => setTimeout(res, 8000));
}

if (!deployed) { console.log('DEPLOY_FAILED'); process.exit(1); }

for (const name of vars) {
  if (!env[name]) continue;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const r = run(['env', 'add', name, '--value', env[name], '--environment', 'production'], `env:${name}`);
    if (r.ok) break;
    await new Promise((res) => setTimeout(res, 5000));
  }
}

for (let attempt = 1; attempt <= 6; attempt += 1) {
  console.log(`--- final deploy attempt ${attempt} ---`);
  const r = run(['deploy', '--prod'], 'final-deploy');
  if (r.ok) { console.log('DEPLOY_OK'); process.exit(0); }
  await new Promise((res) => setTimeout(res, 8000));
}
console.log('FINAL_DEPLOY_FAILED');
process.exit(1);
