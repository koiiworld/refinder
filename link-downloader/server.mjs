// 🔗 링크 영상 받기 — 혼자 도는 작은 사이트 (DB·저장소 없음)
// 링크 넣기 → yt-dlp 로 받기(모르는 사이트는 페이지 안의 영상 주소를 찾아서) → 브라우저로 파일 내려주기 → 1시간 뒤 서버에서 지움
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { assertPublicUrl, pageVideos } from "./lib/page-video.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3200;
const PASSWORD = process.env.SITE_PASSWORD?.trim() || "";
// 인터넷에 올릴 때(REQUIRE_PASSWORD=1)는 비밀번호 없이 열리지 않게
const LOCKED = process.env.REQUIRE_PASSWORD === "1" && !PASSWORD;
const KEEP_MS = 60 * 60 * 1000;
const MAX_RUNNING = 2;
const MAX_SIZE = process.env.MAX_FILESIZE || "1G";

function ffmpegPath() {
  if (process.env.FFMPEG_PATH?.trim()) return process.env.FFMPEG_PATH.trim();
  try {
    const p = createRequire(import.meta.url)("ffmpeg-static");
    if (p && fs.existsSync(p)) return p;
  } catch {
    /* 아래로 */
  }
  for (const p of ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"]) if (fs.existsSync(p)) return p;
  return "ffmpeg";
}
function ytdlpPath() {
  if (process.env.YTDLP_PATH?.trim()) return process.env.YTDLP_PATH.trim();
  for (const p of [path.join(ROOT, "bin", "yt-dlp"), "/opt/homebrew/bin/yt-dlp", "/usr/local/bin/yt-dlp"]) if (fs.existsSync(p)) return p;
  return "yt-dlp";
}

function run(cmd, args, cwd, timeoutMs = 15 * 60 * 1000) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, PATH: `${path.dirname(ffmpegPath())}:${process.env.PATH ?? ""}` } });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out = (out + d).slice(-200_000)));
    p.stderr.on("data", (d) => (err = (err + d).slice(-20_000)));
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => (clearTimeout(t), resolve({ code: 1, out, err: `${path.basename(cmd)} 실행 실패: ${e.message}` })));
    p.on("close", (code) => (clearTimeout(t), resolve({ code: code ?? 1, out, err })));
  });
}

/** @type {Map<string, {id:string,url:string,status:"queued"|"running"|"ready"|"error",message:string,title:string,file:string|null,size:number|null,dir:string,at:number}>} */
const jobs = new Map();
const queue = [];
let running = 0;

const safeName = (s) => s.replace(/[\\/:*?"<>|\n\r\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
const findSrc = (dir) => fs.readdirSync(dir).find((f) => /^src\.(mp4|mkv|webm|mov|m4v)$/.test(f));

async function download(job) {
  job.status = "running";
  job.message = "영상 받는 중…";
  fs.mkdirSync(job.dir, { recursive: true });
  const base = [
    "--no-playlist", "--no-warnings", "--no-progress", "-j", "--no-simulate", "--retries", "2", "--extractor-retries", "1", "--socket-timeout", "20",
    "-f", "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
    "--merge-output-format", "mp4", "--ffmpeg-location", ffmpegPath(), "--max-filesize", MAX_SIZE, "-o", "src.%(ext)s",
  ];
  let r = await run(ytdlpPath(), [...base, job.url], job.dir);
  let src = r.code === 0 ? findSrc(job.dir) : undefined;
  let title = "";
  try {
    const info = JSON.parse(r.out.trim().split("\n").pop() || "{}");
    title = info.title && !/^Video by /.test(info.title) ? info.title : (info.description || "").split("\n")[0] || info.title || "";
  } catch {
    /* 제목 없이 */
  }
  const bot = /confirm you.?re not a bot|Sign in to confirm|not a bot/i.test(r.err);
  let pageWhy = "";
  if (!src && !bot) {
    // 받기 도구가 모르는 사이트: 페이지 안에 적힌 영상 파일 주소로 다시
    job.message = "페이지 안에서 영상 찾는 중…";
    const found = await pageVideos(job.url).catch((e) => ({ page: job.url, title: "", urls: [], why: e.message }));
    pageWhy = found.why;
    for (const direct of found.urls) {
      for (const f of fs.readdirSync(job.dir)) fs.rmSync(path.join(job.dir, f), { recursive: true, force: true });
      const r2 = await run(ytdlpPath(), [...base, "--referer", found.page, direct], job.dir);
      src = r2.code === 0 ? findSrc(job.dir) : undefined;
      if (src) {
        title = found.title;
        break;
      }
    }
  }
  if (!src) {
    const why = r.err.split("\n").filter((l) => /ERROR/.test(l)).pop() ?? r.err.trim().split("\n").pop() ?? "";
    job.status = "error";
    job.message = bot
      ? "사이트가 '로봇이 아닌지 확인'을 요구해서 받지 못했어요. 잠시 뒤 다시 해 보세요."
      : /login|private|cookies|not available|removed/i.test(why)
        ? "비공개이거나 로그인이 필요한 영상이에요."
        : /File is larger than max-filesize/i.test(r.out + r.err)
          ? `영상이 너무 커요 (최대 ${MAX_SIZE}).`
          : pageWhy || why.replace(/^ERROR:\s*/, "").slice(0, 200) || "영상을 받지 못했어요.";
    fs.rmSync(job.dir, { recursive: true, force: true });
    return;
  }
  job.title = safeName(title) || new URL(job.url).hostname;
  job.file = path.join(job.dir, src);
  job.size = fs.statSync(job.file).size;
  job.status = "ready";
  job.message = "";
}

function pump() {
  while (running < MAX_RUNNING && queue.length) {
    const job = queue.shift();
    running++;
    download(job)
      .catch((e) => {
        job.status = "error";
        job.message = String(e.message || e).slice(0, 200);
      })
      .finally(() => {
        running--;
        pump();
      });
  }
}

// 1시간 지난 파일은 지움 (서버에 쌓이지 않게)
setInterval(() => {
  for (const [id, j] of jobs) {
    if (Date.now() - j.at < KEEP_MS || j.status === "running" || j.status === "queued") continue;
    fs.rmSync(j.dir, { recursive: true, force: true });
    jobs.delete(id);
  }
}, 60_000).unref();

const token = () => crypto.createHmac("sha256", PASSWORD).update("link-downloader").digest("hex");
const authed = (req) => !PASSWORD || (req.headers.cookie ?? "").split(/;\s*/).includes(`ld=${token()}`);
const json = (res, status, data) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
};
const readBody = (req) =>
  new Promise((resolve) => {
    let s = "";
    req.on("data", (d) => {
      s += d;
      if (s.length > 20_000) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(s || "{}"));
      } catch {
        resolve({});
      }
    });
  });
const view = (j) => ({ id: j.id, url: j.url, status: j.status, message: j.message, title: j.title, size: j.size });

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  const p = u.pathname;
  try {
    if (p === "/api/health") return json(res, 200, { ok: true });
    if (LOCKED) return json(res, 503, { error: "SITE_PASSWORD 가 설정되지 않아 잠겨 있어요." });
    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(fs.readFileSync(path.join(ROOT, "public", "index.html")));
    }
    if (p === "/api/me") return json(res, 200, { needPassword: !!PASSWORD, ok: authed(req) });
    if (req.method === "POST" && p === "/api/login") {
      const b = await readBody(req);
      const a = Buffer.from(String(b.password ?? "")), c = Buffer.from(PASSWORD);
      if (!PASSWORD || a.length !== c.length || !crypto.timingSafeEqual(a, c)) return json(res, 401, { error: "비밀번호가 달라요." });
      res.setHeader("set-cookie", `ld=${token()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
      return json(res, 200, { ok: true });
    }
    if (!p.startsWith("/api/jobs")) return json(res, 404, { error: "없는 주소예요." });
    if (!authed(req)) return json(res, 401, { error: "비밀번호를 먼저 넣어 주세요." });

    if (req.method === "POST" && p === "/api/jobs") {
      const b = await readBody(req);
      let link;
      try {
        // 공유 글자에 섞인 링크만 골라냄 (샤오홍슈·타오바오 공유 문구)
        link = new URL(/https?:\/\/[^\s"'<>]+/.exec(String(b.url ?? ""))?.[0] ?? "");
        await assertPublicUrl(link);
      } catch (e) {
        return json(res, 400, { error: e.code === "ERR_INVALID_URL" ? "https:// 로 시작하는 링크를 넣어 주세요." : e.message });
      }
      if (queue.length >= 20) return json(res, 429, { error: "받는 중인 영상이 너무 많아요. 잠시 뒤 다시 해 주세요." });
      const id = crypto.randomBytes(12).toString("hex");
      const job = { id, url: link.href, status: "queued", message: "대기 중", title: link.hostname, file: null, size: null, dir: path.join(os.tmpdir(), `linkdl-${id}`), at: Date.now() };
      jobs.set(id, job);
      queue.push(job);
      pump();
      return json(res, 200, view(job));
    }
    const m = /^\/api\/jobs\/([a-f0-9]{24})(\/file)?$/.exec(p);
    const job = m && jobs.get(m[1]);
    if (!job) return json(res, 404, { error: "없거나 지워진 영상이에요. 링크를 다시 넣어 주세요." });
    if (!m[2]) return json(res, 200, view(job));
    if (job.status !== "ready" || !job.file || !fs.existsSync(job.file)) return json(res, 404, { error: "파일이 아직 없거나 지워졌어요." });
    const ext = path.extname(job.file) || ".mp4";
    res.writeHead(200, {
      "content-type": ext === ".mp4" ? "video/mp4" : "application/octet-stream",
      "content-length": String(job.size),
      "content-disposition": `attachment; filename="video${ext}"; filename*=UTF-8''${encodeURIComponent(job.title + ext)}`,
      "cache-control": "no-store",
    });
    return fs.createReadStream(job.file).pipe(res);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: "문제가 생겼어요. 다시 해 주세요." });
    console.error(e);
  }
});
server.listen(PORT, () => console.log(`링크 영상 받기: http://localhost:${PORT}${PASSWORD ? " (비밀번호 사용)" : ""}`));
