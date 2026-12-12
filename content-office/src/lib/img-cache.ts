import "server-only";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * 📦 이미지 디스크 캐시 (Supabase 데이터 전송량 줄이기, 2026-12-12)
 * - generated_images 의 사진은 한 번 저장하면 바뀌지 않음 → 한 번 DB에서 꺼낸 사진은 서버 임시 폴더에 보관
 * - 블로그 독자가 /api/img/<id> 사진을 볼 때마다 Supabase에서 꺼내던 것을, 서버가 켜져 있는 동안 처음 한 번만 꺼냄
 * - Render 무료 서버는 재배포·재시작 때 임시 폴더가 비워짐 → 그때 다시 한 번씩만 꺼냄
 * - 넘치면 오래 저장된 것부터 지움 (CACHE_MAX_BYTES)
 */

export type CachedImage = { mime: string; data: Buffer | Uint8Array; provider: string };

const CACHE_DIR = path.join(os.tmpdir(), "co-img-cache");
const CACHE_MAX_BYTES = 200 * 1024 * 1024;
const ID_RE = /^img_[0-9a-f]{24}$/;

const g = globalThis as unknown as { __imgCacheBytes?: number; __imgCacheTrim?: Promise<void> | null };

const files = (id: string) => ({ bin: path.join(CACHE_DIR, `${id}.bin`), meta: path.join(CACHE_DIR, `${id}.json`) });

export async function readCachedImage(id: string): Promise<CachedImage | null> {
  if (!ID_RE.test(id)) return null;
  const f = files(id);
  try {
    // .json 은 .bin 을 다 쓴 뒤에 만들므로, .json 이 있으면 파일이 온전함
    const meta = JSON.parse(await fs.readFile(f.meta, "utf8")) as { mime?: unknown; provider?: unknown };
    if (typeof meta.mime !== "string" || typeof meta.provider !== "string") return null;
    const data = await fs.readFile(f.bin);
    return { mime: meta.mime, provider: meta.provider, data };
  } catch {
    return null;
  }
}

export async function writeCachedImage(id: string, img: CachedImage) {
  if (!ID_RE.test(id)) return;
  const f = files(id);
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    const tmp = `${f.bin}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, img.data);
    await fs.rename(tmp, f.bin);
    await fs.writeFile(f.meta, JSON.stringify({ mime: img.mime, provider: img.provider }));
    g.__imgCacheBytes = (await cacheBytes()) + img.data.length;
    if (g.__imgCacheBytes > CACHE_MAX_BYTES && !g.__imgCacheTrim) {
      g.__imgCacheTrim = trim().finally(() => {
        g.__imgCacheTrim = null;
      });
    }
  } catch {
    /* 캐시 실패는 무시 (다음에 DB에서 다시 꺼냄) */
  }
}

async function list() {
  const names = await fs.readdir(CACHE_DIR).catch(() => [] as string[]);
  const out: { id: string; size: number; mtime: number }[] = [];
  for (const n of names) {
    if (!n.endsWith(".bin")) continue;
    const st = await fs.stat(path.join(CACHE_DIR, n)).catch(() => null);
    if (st) out.push({ id: n.slice(0, -4), size: st.size, mtime: st.mtimeMs });
  }
  return out;
}

async function cacheBytes() {
  if (g.__imgCacheBytes === undefined) g.__imgCacheBytes = (await list()).reduce((s, x) => s + x.size, 0);
  return g.__imgCacheBytes;
}

/** 한도의 80%가 될 때까지 오래된 것부터 지움 */
async function trim() {
  const all = (await list()).sort((a, b) => a.mtime - b.mtime);
  let total = all.reduce((s, x) => s + x.size, 0);
  for (const x of all) {
    if (total <= CACHE_MAX_BYTES * 0.8) break;
    const f = files(x.id);
    await fs.rm(f.meta, { force: true }).catch(() => {});
    await fs.rm(f.bin, { force: true }).catch(() => {});
    total -= x.size;
  }
  g.__imgCacheBytes = total;
}
