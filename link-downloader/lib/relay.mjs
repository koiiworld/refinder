// 🔁 맥이 대신 받기: 인터넷 서버(Render)에서 사이트가 막은 링크를 맥(집 인터넷)이 받아서 돌려줌
// - 연락 창구는 기존 앱과 같은 데이터베이스의 표 link_relay (링크·일회용 확인 코드만 잠깐 적어 둠, 영상은 안 넣음)
// - 인터넷 서버: askMac 으로 부탁을 적음 → 맥: claim 으로 가져가 받은 뒤 서버로 파일을 올림 → finish 로 지움
import { createRequire } from "node:module";

let pool;
export const relayOn = () => !!process.env.DATABASE_URL?.trim();

async function db() {
  if (pool) return pool;
  let pg;
  try {
    pg = createRequire(import.meta.url)("pg");
  } catch {
    // 맥에서는 따로 설치하지 않고 기존 앱에 설치된 것을 씀
    pg = createRequire(new URL("../../content-office/package.json", import.meta.url))("pg");
  }
  const url = process.env.DATABASE_URL.trim();
  const p = new pg.Pool({ connectionString: url, max: 2, idleTimeoutMillis: 30_000, ssl: /supabase|sslmode=require/.test(url) ? { rejectUnauthorized: false } : undefined });
  p.on("error", () => {});
  await p.query(`CREATE TABLE IF NOT EXISTS link_relay (
    id text PRIMARY KEY, url text NOT NULL, token text NOT NULL, base text NOT NULL,
    status text NOT NULL DEFAULT 'waiting', created_at timestamptz NOT NULL DEFAULT now())`);
  // 데이터베이스의 공개 접속 통로로는 이 표를 못 보게 잠금
  await p.query("ALTER TABLE link_relay ENABLE ROW LEVEL SECURITY");
  // 사이트 설정 한두 개를 적어 두는 표 (구글 드라이브 연결 정보) — 마찬가지로 공개 통로로는 못 보게 잠금
  await p.query("CREATE TABLE IF NOT EXISTS link_settings (key text PRIMARY KEY, value text NOT NULL)");
  await p.query("ALTER TABLE link_settings ENABLE ROW LEVEL SECURITY");
  pool = p;
  return pool;
}

/** 인터넷 서버: 맥에 부탁 적기 */
export async function askMac(id, url, token, base) {
  await (await db()).query("INSERT INTO link_relay (id, url, token, base) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING", [id, url, token, base]);
}

/** 맥: 기다리는 부탁 하나 가져가기 (10분 넘은 건 버림) */
export async function claim() {
  const d = await db();
  await d.query("DELETE FROM link_relay WHERE created_at < now() - interval '1 hour'");
  const r = await d.query(`UPDATE link_relay SET status='claimed' WHERE id = (
    SELECT id FROM link_relay WHERE status='waiting' AND created_at > now() - interval '10 minutes'
    ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id, url, token, base`);
  return r.rows[0] ?? null;
}

export async function finish(id) {
  await (await db()).query("DELETE FROM link_relay WHERE id=$1", [id]);
}

/** 설정 읽기·쓰기 (값이 null 이면 지움) */
export async function getSetting(key) {
  return (await (await db()).query("SELECT value FROM link_settings WHERE key=$1", [key])).rows[0]?.value ?? null;
}
export async function setSetting(key, value) {
  const d = await db();
  if (value == null) await d.query("DELETE FROM link_settings WHERE key=$1", [key]);
  else await d.query("INSERT INTO link_settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [key, value]);
}
