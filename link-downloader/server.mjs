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
import { authUrl, connect, disconnect, driveOn, driveSet, uploadToDrive } from "./lib/drive.mjs";
import { askMac, claim, finish, relayOn } from "./lib/relay.mjs";
import { MAX_BOXES, PER_SHEET, findSubtitleBoxes, frameTimes, gridFor } from "./lib/subs.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3200;
const PASSWORD = process.env.SITE_PASSWORD?.trim() || "";
// 인터넷에 올릴 때(REQUIRE_PASSWORD=1)는 비밀번호 없이 열리지 않게
const LOCKED = process.env.REQUIRE_PASSWORD === "1" && !PASSWORD;
const KEEP_MS = 60 * 60 * 1000;
const MAX_RUNNING = 2;
const MAX_SIZE = process.env.MAX_FILESIZE || "1G";
// 맥이 대신 받기: 인터넷 서버(Render)는 막힌 링크를 맥에 부탁하고, 맥(RELAY_WORKER=1)은 부탁을 받아 처리
const ASK_MAC = relayOn() && (!!process.env.RENDER || process.env.RELAY_FORCE === "1");
const IS_MAC_WORKER = relayOn() && process.env.RELAY_WORKER === "1";
const PUBLIC_BASE = (process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, "");
const RELAY_WAIT_MS = 10 * 60 * 1000;
// 구글 허용 화면에서 돌아올 주소 (구글 클라우드의 '승인된 리디렉션 URI'에 똑같이 적어야 함)
const GOOGLE_REDIRECT = `${(process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, "")}/api/google/callback`;
const googleStates = new Map(); // 허용 화면에 다녀오는 동안만 쓰는 확인 코드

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
    // 화질: 짧은 변 기준 1080까지 (세로 영상도 같은 기준), mp4 먼저. 크기를 알 수 없는 초대형 원본 파일은 뒤로 밀림
    "-S", "res:1080,vcodec:h264,acodec:aac,ext:mp4:m4a",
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
  // 로그인해야 보이는 영상: 이 컴퓨터의 브라우저에 로그인된 내 계정으로 한 번 더 (내 컴퓨터에서 켰을 때만 · COOKIES_FROM_BROWSER=chrome 처럼 켬)
  // 로그인 없이 먼저 해 보고, 로그인이 필요하다고 할 때만 씀. 로그인 정보는 이 컴퓨터 밖으로 나가지 않음
  const browser = process.env.COOKIES_FROM_BROWSER?.trim();
  if (!src && browser && /log ?in|sign in|private|cookies|not available|restricted|members?.only|age/i.test(r.err)) {
    job.message = "내 계정으로 다시 받는 중…";
    for (const f of fs.readdirSync(job.dir)) fs.rmSync(path.join(job.dir, f), { recursive: true, force: true });
    const r2 = await run(ytdlpPath(), [...base, "--cookies-from-browser", browser, job.url], job.dir);
    if (r2.code === 0 && findSrc(job.dir)) {
      r = r2;
      src = findSrc(job.dir);
      try {
        const info = JSON.parse(r.out.trim().split("\n").pop() || "{}");
        title = info.title && !/^Video by /.test(info.title) ? info.title : (info.description || "").split("\n")[0] || info.title || "";
      } catch {
        /* 제목 없이 */
      }
    } else if (/keychain|could not (find|copy|decrypt)|permission|database/i.test(r2.err)) job.cookieWhy = "브라우저의 로그인 정보를 읽지 못했어요. 맥에서 뜨는 허용 창을 확인해 주세요.";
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
  const tooBig = /File is larger than max-filesize/i.test(r.out + r.err);
  if ((!src || process.env.RELAY_FORCE === "1") && ASK_MAC && !job.fromRelay && !tooBig) {
    // 인터넷 서버에서는 막힘 → 맥(집 인터넷)에 부탁하고 기다림
    try {
      const token = crypto.randomBytes(24).toString("hex");
      for (const f of fs.readdirSync(job.dir)) fs.rmSync(path.join(job.dir, f), { recursive: true, force: true });
      await askMac(job.id, job.url, token, PUBLIC_BASE);
      job.relay = { token, at: Date.now() };
      job.status = "running";
      job.message = "이 사이트는 인터넷 서버를 막아서, 맥이 대신 받는 중이에요… (맥이 켜져 있어야 해요)";
      return;
    } catch (e) {
      console.error("맥에 부탁하지 못함:", e.message);
    }
  }
  if (!src) {
    const why = r.err.split("\n").filter((l) => /ERROR/.test(l)).pop() ?? r.err.trim().split("\n").pop() ?? "";
    job.status = "error";
    job.message = bot
      ? "사이트가 '로봇이 아닌지 확인'을 요구해서 받지 못했어요. 잠시 뒤 다시 해 보세요."
      : /login|private|cookies|not available|removed/i.test(why)
        ? job.cookieWhy || (browser ? "내 계정으로도 볼 수 없는 영상이에요. 브라우저에서 그 사이트에 로그인되어 있는지 확인해 주세요." : "비공개이거나 로그인이 필요한 영상이에요.")
        : tooBig
          ? `영상이 너무 커요 (최대 ${MAX_SIZE}).`
          : pageWhy || why.replace(/^ERROR:\s*/, "").slice(0, 200) || "영상을 받지 못했어요.";
    fs.rmSync(job.dir, { recursive: true, force: true });
    return;
  }
  job.title = safeName(title) || new URL(job.url).hostname;
  job.file = path.join(job.dir, await playable(job, src, (out) => run(ytdlpPath(), [...base, "-f", "b", "-o", out, job.url], job.dir)));
  job.size = fs.statSync(job.file).size;
  job.status = "ready";
  job.message = "";
}

/** 아이폰·맥이 못 트는 형식(VP9·AV1 등)이면 어디서나 틀어지는 형식(H.264 + AAC, mp4)으로 → 쓸 파일 이름 */
const codecs = async (dir, f) => {
  const info = (await run(ffmpegPath(), ["-hide_banner", "-i", f], dir, 30_000)).err;
  return { v: /Video: (\w+)/.exec(info)?.[1], a: /Audio: (\w+)/.exec(info)?.[1] };
};
const plays = (f, { v, a }) => /^(h264|hevc)$/.test(v ?? "") && /\.(mp4|m4v|mov)$/i.test(f) && (!a || /^(aac|mp3)$/.test(a));
async function playable(job, src, refetch) {
  const c = await codecs(job.dir, src);
  if (!c.v || plays(src, c)) return src;
  const swap = (f) => {
    fs.rmSync(path.join(job.dir, src), { force: true });
    fs.renameSync(path.join(job.dir, f), path.join(job.dir, "src.mp4"));
    return "src.mp4";
  };
  // 1) 같은 영상의 '한 파일짜리' 판은 보통 H.264 라서 그걸로 다시 받음 (바꾸는 작업 없이 빠름 · 인스타는 720p)
  job.message = "아이폰에서도 틀어지는 형식으로 다시 받는 중…";
  const alt = (await refetch("alt.%(ext)s")).code === 0 ? fs.readdirSync(job.dir).find((f) => /^alt\./.test(f)) : undefined;
  if (alt && plays(alt, await codecs(job.dir, alt))) return swap(alt);
  for (const f of fs.readdirSync(job.dir)) if (/^alt\./.test(f)) fs.rmSync(path.join(job.dir, f), { force: true });
  // 2) 그런 판이 없으면 직접 바꿈. 인터넷 서버는 메모리가 작아서 가볍게(720p·한 줄 작업)
  job.message = "어디서나 틀어지는 형식으로 바꾸는 중…";
  const small = !!process.env.RENDER;
  const out = "conv.mp4";
  const r = await run(ffmpegPath(), [
    "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
    ...(small ? ["-vf", "scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)'", "-threads", "1", "-preset", "ultrafast", "-crf", "23"] : ["-preset", "veryfast", "-crf", "20"]),
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out,
  ], job.dir);
  if (r.code !== 0 || !fs.existsSync(path.join(job.dir, out))) return src; // 못 바꾸면 받은 그대로
  return swap(out);
}

/** ffmpeg 출력에서 길이·해상도·소리 유무 읽기 */
async function probe(file) {
  const r = await run(ffmpegPath(), ["-hide_banner", "-i", file], path.dirname(file), 30_000);
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(r.err);
  const v = /Video: [^\n]*?(\d{2,5})x(\d{2,5})/.exec(r.err);
  const rot = /rotation of (-?\d+)/.exec(r.err) ?? /rotate\s*:\s*(-?\d+)/.exec(r.err);
  let w = v ? Number(v[1]) : null, h = v ? Number(v[2]) : null;
  if (rot && Math.abs(Number(rot[1])) % 180 === 90 && w && h) [w, h] = [h, w];
  return { duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null, width: w, height: h, hasAudio: /Audio: /.test(r.err) };
}

/** 받은 뒤: 길이·크기 확인 + 타임라인에 깔 장면 사진 띠(10칸) */
async function afterReady(job) {
  Object.assign(job, await probe(job.file));
  if (!job.duration || job.kind === "edit") return;
  const r = await run(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", "-i", job.file, "-vf", `fps=${(10 / job.duration).toFixed(5)},scale=-2:72,tile=10x1`, "-frames:v", "1", "-q:v", "5", "strip.jpg"], job.dir, 120_000);
  job.strip = r.code === 0 && fs.existsSync(path.join(job.dir, "strip.jpg"));
}

/** 화면에 입혀진 자막 자리를 Claude가 찾음: 장면 12~36장을 격자 사진으로 붙여 한 번만 물어봄 → 상자 목록(0~1 비율, 가끔 나오는 자리는 from~to 초) */
async function detectSubs(job) {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) throw Object.assign(new Error("AI(Claude)가 연결되지 않아 자막 자리를 자동으로 찾지 못해요. 노란 상자를 직접 맞춰 주세요."), { status: 503 });
  const dur = job.duration && job.duration > 1 ? job.duration : 4;
  const times = frameTimes(dur);
  const { cols, rows } = gridFor(job.width, job.height);
  const dir = path.join(job.dir, "subs");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    // 격자 한 칸 너비: 격자 한 장의 긴 변이 1568 픽셀을 넘지 않게 (넘으면 AI 쪽에서 줄여 보면서 좌표가 어긋남)
    const cell = cols === 4 ? 288 : 480;
    for (const [i, t] of times.entries()) {
      const r = await run(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(t), "-i", job.file, "-frames:v", "1", "-vf", `scale=${cell}:-2`, "-q:v", "4", `f${String(i).padStart(2, "0")}.jpg`], dir, 30_000);
      // 끝부분 등에서 못 뽑힌 칸은 앞 장면으로 채움 (격자 칸 수를 맞추기 위해)
      const f = path.join(dir, `f${String(i).padStart(2, "0")}.jpg`);
      if ((r.code !== 0 || !fs.existsSync(f)) && i > 0) fs.copyFileSync(path.join(dir, `f${String(i - 1).padStart(2, "0")}.jpg`), f);
      if (!fs.existsSync(f)) throw new Error("영상에서 장면 사진을 뽑지 못했어요.");
    }
    const sheets = [];
    for (let n = 0; n * PER_SHEET < times.length; n++) {
      const r = await run(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", "-start_number", String(n * PER_SHEET), "-i", "f%02d.jpg", "-frames:v", "1", "-vf", `tile=${cols}x${rows}`, "-q:v", "4", `sheet${n}.jpg`], dir, 30_000);
      if (r.code !== 0) throw new Error("장면 사진을 붙이지 못했어요.");
      sheets.push(fs.readFileSync(path.join(dir, `sheet${n}.jpg`)).toString("base64"));
    }
    const size = await probe(path.join(dir, "sheet0.jpg"));
    if (!size.width || !size.height) throw new Error("장면 사진 크기를 읽지 못했어요.");
    const out = await findSubtitleBoxes(sheets, cols, rows, times, dur, size.width, size.height);
    console.log(`자막 찾기: 장면 ${times.length}장 · 상자 ${out.boxes.length}개 · ${out.usage.model} 입력 ${out.usage.input} / 출력 ${out.usage.output} 토큰`);
    return out.boxes;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 편집본 만들기: 앞뒤 자르기 · 배속 · 소리 끄기 · 자막 자리 지우기 */
async function edit(job) {
  job.status = "running";
  job.message = "편집하는 중…";
  fs.mkdirSync(job.dir, { recursive: true });
  const { src, opts, meta } = job.edit;
  if (!fs.existsSync(src)) throw new Error("원본 영상이 지워졌어요. 링크를 다시 넣어 주세요.");
  const vf = [];
  for (const b of meta.width && meta.height ? opts.boxes : []) {
    const W = meta.width, H = meta.height;
    const x = Math.max(1, Math.round(b.x * W)), y = Math.max(1, Math.round(b.y * H));
    const w = Math.max(4, Math.min(W - x - 1, Math.round(b.w * W))), h = Math.max(4, Math.min(H - y - 1, Math.round(b.h * H)));
    // 가끔 나오는 자리는 그 시간대에만 지움 (잘라 낸 앞부분만큼 시각을 당김)
    const from = b.from == null ? null : Math.max(0, b.from - opts.start), to = b.to == null ? null : b.to - opts.start;
    if (to != null && to <= 0) continue;
    vf.push(`delogo=x=${x}:y=${y}:w=${w}:h=${h}` + (from == null ? "" : `:enable='between(t,${from.toFixed(2)},${to.toFixed(2)})'`));
  }
  if (opts.speed !== 1) vf.push(`setpts=PTS/${opts.speed}`);
  const trimmed = opts.start > 0 || opts.end != null;
  const mute = opts.mute || !meta.hasAudio;
  // 배속 소리: 한 번에 0.5~2배까지만 되므로 나눠서
  const tempo = [];
  for (let s = opts.speed; s !== 1; ) {
    const step = Math.min(2, Math.max(0.5, s));
    tempo.push(`atempo=${step}`);
    s = Math.abs(s / step - 1) < 0.001 ? 1 : s / step;
  }
  const args = ["-hide_banner", "-loglevel", "error", "-y", ...(opts.start > 0 ? ["-ss", String(opts.start)] : []), ...(opts.end != null ? ["-to", String(opts.end)] : []), "-i", src, "-map", "0:v:0", "-sn"];
  if (vf.length || trimmed) args.push(...(vf.length ? ["-vf", vf.join(",")] : []), "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p");
  else args.push("-c:v", "copy");
  if (mute) args.push("-an");
  else args.push("-map", "0:a:0", ...(tempo.length ? ["-af", tempo.join(",")] : []), "-c:a", "aac", "-b:a", "128k");
  args.push("-movflags", "+faststart", "out.mp4");
  const r = await run(ffmpegPath(), args, job.dir, 30 * 60 * 1000);
  const out = path.join(job.dir, "out.mp4");
  if (r.code !== 0 || !fs.existsSync(out)) throw new Error(`편집하지 못했어요. ${r.err.trim().split("\n").slice(-2).join(" ").slice(0, 160)}`);
  job.file = out;
  job.size = fs.statSync(out).size;
  Object.assign(job, await probe(out));
  job.status = "ready";
  job.message = "";
}

/** 받은(편집한) 영상을 구글 드라이브 폴더에 올림 — 화면을 닫아도 서버가 끝까지 올림 */
function driveUp(job) {
  if (job.drive?.status === "uploading" || job.drive?.status === "done") return;
  job.drive = { status: "uploading" };
  uploadToDrive(job.file, `${job.title}${path.extname(job.file) || ".mp4"}`)
    .then((r) => (job.drive = { status: "done", link: r.link }))
    .catch((e) => {
      job.drive = { status: "error", message: String(e.message || e).slice(0, 200) };
      console.error("드라이브 올리기 실패:", e.message);
    });
}
const onReady = (job) => afterReady(job).catch(() => {}).then(() => job.toDrive && driveUp(job));

function pump() {
  while (running < MAX_RUNNING && queue.length) {
    const job = queue.shift();
    running++;
    (job.kind === "edit" ? edit(job).then(() => job.toDrive && driveUp(job)) : download(job).then(() => job.status === "ready" && onReady(job)))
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
    if (j.relay && j.status === "running" && Date.now() - j.relay.at > RELAY_WAIT_MS) {
      // 맥이 10분 안에 답하지 않음
      j.relay = null;
      j.status = "error";
      j.message = "맥이 꺼져 있는 것 같아요. 맥을 켠 뒤 '다시'를 눌러 주세요.";
      finish(j.id).catch(() => {});
      continue;
    }
    if (Date.now() - j.at < KEEP_MS || j.status === "running" || j.status === "queued" || j.drive?.status === "uploading") continue;
    if ([...jobs.values()].some((e) => e.edit?.src === j.file && (e.status === "running" || e.status === "queued"))) continue;
    fs.rmSync(j.dir, { recursive: true, force: true });
    jobs.delete(id);
  }
}, 60_000).unref();

/** 짧은 주소가 가리키는 곳(한 번 이동)을 알아냄. 못 알아내면 원래 주소 그대로 */
async function resolveShort(link) {
  try {
    await assertPublicUrl(link);
    const res = await fetch(link, { method: "GET", redirect: "manual", headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36" }, signal: AbortSignal.timeout(15_000) });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      const to = new URL(loc, link);
      if (/(^|\.)(xiaohongshu|rednote)\.com$/i.test(to.hostname) && !/\/login/i.test(to.pathname)) return to;
    }
  } catch {
    /* 아래로 */
  }
  return link;
}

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
const view = (j) => ({ id: j.id, kind: j.kind ?? "download", url: j.url, status: j.status, message: j.message, title: j.title, size: j.size, duration: j.duration ?? null, width: j.width ?? null, height: j.height ?? null, hasAudio: j.hasAudio ?? null, strip: !!j.strip, drive: j.drive ?? null });
const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);

/** 파일 보내기 (미리보기에서 원하는 지점으로 바로 넘기려면 구간 요청을 받아야 함) */
function sendFile(req, res, file, headers) {
  const size = fs.statSync(file).size;
  const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (r && (r[1] || r[2])) {
    let s = r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2]));
    const e = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
    if (s > e || s >= size) {
      res.writeHead(416, { "content-range": `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, "accept-ranges": "bytes", "content-range": `bytes ${s}-${e}/${size}`, "content-length": String(e - s + 1) });
    return fs.createReadStream(file, { start: s, end: e }).pipe(res);
  }
  res.writeHead(200, { ...headers, "accept-ranges": "bytes", "content-length": String(size) });
  return fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  const p = u.pathname;
  try {
    // version: 지금 돌고 있는 배포의 커밋 앞 7자리 ("업데이트 됐나?" 확인용)
    if (p === "/api/health") return json(res, 200, { ok: true, version: (process.env.RENDER_GIT_COMMIT || "local").slice(0, 7) });
    if (LOCKED) return json(res, 503, { error: "SITE_PASSWORD 가 설정되지 않아 잠겨 있어요." });
    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(fs.readFileSync(path.join(ROOT, "public", "index.html")));
    }
    // drive: "on" 연결됨 · "off" 연결 전(연결 버튼 보임) · "none" 구글 값이 아직 없음
    if (p === "/api/me") return json(res, 200, { needPassword: !!PASSWORD, ok: authed(req), ai: !!process.env.ANTHROPIC_API_KEY?.trim(), mac: ASK_MAC, drive: !driveSet() ? "none" : authed(req) && (await driveOn().catch(() => false)) ? "on" : "off" });
    if (req.method === "POST" && p === "/api/login") {
      const b = await readBody(req);
      const a = Buffer.from(String(b.password ?? "")), c = Buffer.from(PASSWORD);
      if (!PASSWORD || a.length !== c.length || !crypto.timingSafeEqual(a, c)) return json(res, 401, { error: "비밀번호가 달라요." });
      res.setHeader("set-cookie", `ld=${token()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
      return json(res, 200, { ok: true });
    }
    // 맥이 받은 영상을 올리는 곳 (일회용 확인 코드로만 열림)
    const rm = /^\/api\/relay\/([a-f0-9]{24})(\/fail)?$/.exec(p);
    if (rm) {
      const job = jobs.get(rm[1]);
      const a = Buffer.from(u.searchParams.get("token") ?? ""), c = Buffer.from(job?.relay?.token ?? "");
      if (!job?.relay || a.length !== c.length || !crypto.timingSafeEqual(a, c)) return json(res, 404, { error: "없는 부탁이에요." });
      if (rm[2]) {
        const b = await readBody(req);
        job.relay = null;
        job.status = "error";
        job.message = String(b.message || "맥에서도 받지 못했어요.").slice(0, 300);
        return json(res, 200, { ok: true });
      }
      if (req.method !== "PUT") return json(res, 405, { error: "잘못된 요청이에요." });
      fs.mkdirSync(job.dir, { recursive: true });
      const file = path.join(job.dir, "src.mp4");
      let size = 0;
      const out = fs.createWriteStream(file);
      await new Promise((resolve, reject) => {
        req.on("data", (d) => {
          size += d.length;
          if (size > 1100 * 1024 * 1024) req.destroy(new Error("too big"));
        });
        req.on("error", reject);
        out.on("error", reject);
        out.on("finish", resolve);
        req.pipe(out);
      });
      job.relay = null;
      job.title = safeName(u.searchParams.get("title") ?? "") || job.title;
      job.file = file;
      job.size = size;
      job.status = "ready";
      job.message = "";
      onReady(job);
      return json(res, 200, { ok: true });
    }
    // 구글 드라이브 연결: 시작 → 구글 허용 화면 → 돌아옴
    if (p.startsWith("/api/google/")) {
      const back = (code) => (res.writeHead(302, { location: `/?drive=${code}`, "cache-control": "no-store" }), res.end());
      if (!authed(req)) return req.method === "GET" ? back("login") : json(res, 401, { error: "비밀번호를 먼저 넣어 주세요." });
      if (!driveSet()) return req.method === "GET" ? back("none") : json(res, 503, { error: "구글 연결 값이 아직 없어요." });
      if (req.method === "GET" && p === "/api/google/start") {
        for (const [k, at] of googleStates) if (Date.now() - at > 10 * 60 * 1000) googleStates.delete(k);
        const state = crypto.randomBytes(16).toString("hex");
        googleStates.set(state, Date.now());
        res.writeHead(302, { location: authUrl(GOOGLE_REDIRECT, state), "cache-control": "no-store" });
        return res.end();
      }
      if (req.method === "GET" && p === "/api/google/callback") {
        const state = u.searchParams.get("state") ?? "", code = u.searchParams.get("code") ?? "";
        if (!googleStates.delete(state)) return back("retry");
        if (!code) return back("denied");
        try {
          await connect(code, GOOGLE_REDIRECT);
          return back("ok");
        } catch (e) {
          console.error("구글 연결 실패:", e.message);
          return back("fail");
        }
      }
      if (req.method === "POST" && p === "/api/google/disconnect") {
        await disconnect();
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: "없는 주소예요." });
    }
    if (!p.startsWith("/api/jobs")) return json(res, 404, { error: "없는 주소예요." });
    if (!authed(req)) return json(res, 401, { error: "비밀번호를 먼저 넣어 주세요." });

    if (req.method === "POST" && p === "/api/jobs") {
      const b = await readBody(req);
      let link;
      try {
        // 공유 글자에 섞인 링크만 골라냄 (샤오홍슈·타오바오 공유 문구)
        link = new URL(/https?:\/\/[^\s"'<>]+/.exec(String(b.url ?? ""))?.[0] ?? "");
        // 샤오홍슈 짧은 주소(xhslink.com)는 그대로 넣으면 로그인 화면으로 끌려감 → 가리키는 진짜 글 주소로 먼저 풂
        if (/(^|\.)xhslink\.com$/i.test(link.hostname)) link = await resolveShort(link);
        // 샤오홍슈 해외 주소(rednote.com)는 로그인 화면으로 넘어감 → 같은 글의 xiaohongshu.com 주소로 바꿔서 받음
        if (/(^|\.)rednote\.com$/i.test(link.hostname)) link.hostname = "www.xiaohongshu.com";
        await assertPublicUrl(link);
      } catch (e) {
        return json(res, 400, { error: e.code === "ERR_INVALID_URL" ? "https:// 로 시작하는 링크를 넣어 주세요." : e.message });
      }
      if (queue.length >= 20) return json(res, 429, { error: "받는 중인 영상이 너무 많아요. 잠시 뒤 다시 해 주세요." });
      const id = crypto.randomBytes(12).toString("hex");
      const job = { id, url: link.href, status: "queued", message: "대기 중", title: link.hostname, file: null, size: null, dir: path.join(os.tmpdir(), `linkdl-${id}`), at: Date.now(), toDrive: b.drive === true };
      jobs.set(id, job);
      queue.push(job);
      pump();
      return json(res, 200, view(job));
    }
    const m = /^\/api\/jobs\/([a-f0-9]{24})(\/file|\/strip|\/edit|\/subs|\/drive)?$/.exec(p);
    const job = m && jobs.get(m[1]);
    if (!job) return json(res, 404, { error: "없거나 지워진 영상이에요. 링크를 다시 넣어 주세요." });
    if (!m[2] && req.method === "DELETE") {
      // 지우기: 서버에 있는 파일도 바로 지움 (받는 중·편집에 쓰이는 중이면 끝난 뒤에)
      if (job.status === "running") return json(res, 409, { error: "처리 중인 영상은 끝난 뒤에 지울 수 있어요." });
      if (job.drive?.status === "uploading") return json(res, 409, { error: "드라이브에 올리는 중이에요. 끝난 뒤에 지워 주세요." });
      if ([...jobs.values()].some((e) => e.edit?.src === job.file && job.file && (e.status === "running" || e.status === "queued"))) return json(res, 409, { error: "이 영상으로 편집본을 만드는 중이에요. 끝난 뒤에 지워 주세요." });
      const qi = queue.indexOf(job);
      if (qi >= 0) queue.splice(qi, 1);
      fs.rmSync(job.dir, { recursive: true, force: true });
      jobs.delete(job.id);
      return json(res, 200, { ok: true });
    }
    if (!m[2]) return json(res, 200, view(job));
    if (job.status !== "ready" || !job.file || !fs.existsSync(job.file)) return json(res, 404, { error: "파일이 아직 없거나 지워졌어요." });
    if (m[2] === "/strip") {
      const f = path.join(job.dir, "strip.jpg");
      if (!job.strip || !fs.existsSync(f)) return json(res, 404, { error: "없어요." });
      return sendFile(req, res, f, { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" });
    }
    if (m[2] === "/drive") {
      if (req.method !== "POST") return json(res, 405, { error: "잘못된 요청이에요." });
      if (!(await driveOn().catch(() => false))) return json(res, 400, { error: "구글 드라이브가 연결되지 않았어요." });
      driveUp(job);
      return json(res, 200, view(job));
    }
    if (m[2] === "/subs") {
      if (req.method !== "POST") return json(res, 405, { error: "잘못된 요청이에요." });
      try {
        // 같은 영상은 한 번만 물어봄
        job.subs ??= await detectSubs(job);
        return json(res, 200, { boxes: job.subs });
      } catch (e) {
        return json(res, e.status ?? 502, { error: e.message });
      }
    }
    if (m[2] === "/edit") {
      if (req.method !== "POST") return json(res, 405, { error: "잘못된 요청이에요." });
      if (job.kind === "edit") return json(res, 400, { error: "편집본은 다시 편집할 수 없어요. 원본에서 편집해 주세요." });
      if (queue.length >= 20) return json(res, 429, { error: "처리 중인 영상이 너무 많아요. 잠시 뒤 다시 해 주세요." });
      const b = await readBody(req);
      const dur = job.duration ?? 0;
      const start = num(b.start, 0, Math.max(0, dur - 0.2), 0);
      const end = b.end == null || !dur || Number(b.end) >= dur - 0.05 ? null : num(b.end, start + 0.2, dur, null);
      const boxes = (Array.isArray(b.boxes) ? b.boxes : [])
        .filter((x) => x && typeof x === "object")
        .slice(0, MAX_BOXES)
        .map((x) => ({
          x: num(x.x, 0, 0.98, 0), y: num(x.y, 0, 0.98, 0.7), w: num(x.w, 0.02, 1, 1), h: num(x.h, 0.02, 1, 0.15),
          ...(Number.isFinite(Number(x.from)) && Number.isFinite(Number(x.to)) && Number(x.to) > Number(x.from) ? { from: num(x.from, 0, 1e6, 0), to: num(x.to, 0, 1e6, 0) } : {}),
        }));
      const opts = { start, end, speed: num(b.speed, 0.5, 4, 1), mute: b.mute === true, boxes };
      const id = crypto.randomBytes(12).toString("hex");
      const e = { id, kind: "edit", url: job.url, status: "queued", message: "대기 중", title: `${job.title} (편집)`, file: null, size: null, dir: path.join(os.tmpdir(), `linkdl-${id}`), at: Date.now(), toDrive: b.drive === true, edit: { src: job.file, opts, meta: { width: job.width, height: job.height, hasAudio: job.hasAudio } } };
      jobs.set(id, e);
      queue.push(e);
      pump();
      return json(res, 200, view(e));
    }
    const ext = path.extname(job.file) || ".mp4";
    const inline = u.searchParams.get("inline") === "1";
    return sendFile(req, res, job.file, {
      "content-type": ext === ".mp4" ? "video/mp4" : ext === ".webm" ? "video/webm" : "application/octet-stream",
      ...(inline ? {} : { "content-disposition": `attachment; filename="video${ext}"; filename*=UTF-8''${encodeURIComponent(job.title + ext)}` }),
      "cache-control": "no-store",
    });
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: "문제가 생겼어요. 다시 해 주세요." });
    console.error(e);
  }
});
// 맥: 인터넷 서버가 적어 둔 부탁을 5초마다 확인 → 받아서 서버로 올림
async function macWorker() {
  for (;;) {
    let row = null;
    try {
      row = await claim();
    } catch (e) {
      console.error("부탁 확인 실패:", e.message);
      await new Promise((r) => setTimeout(r, 30_000));
      continue;
    }
    if (!row) {
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    const tmp = { id: row.id, url: row.url, fromRelay: true, status: "queued", message: "", title: "", file: null, size: null, dir: path.join(os.tmpdir(), `linkdl-relay-${row.id}`), at: Date.now() };
    try {
      await assertPublicUrl(new URL(row.url));
      await download(tmp);
      const to = `${row.base}/api/relay/${row.id}`;
      if (tmp.status === "ready") {
        const res = await fetch(`${to}?token=${row.token}&title=${encodeURIComponent(tmp.title)}`, { method: "PUT", headers: { "content-type": "video/mp4", "content-length": String(tmp.size) }, body: fs.createReadStream(tmp.file), duplex: "half" });
        if (!res.ok) throw new Error(`올리기 실패 HTTP ${res.status}`);
      } else {
        await fetch(`${to}/fail?token=${row.token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: `맥에서도 받지 못했어요. ${tmp.message}` }) });
      }
    } catch (e) {
      console.error("대신 받기 실패:", e.message);
      await fetch(`${row.base}/api/relay/${row.id}/fail?token=${row.token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "맥에서 받은 영상을 올리지 못했어요. 다시 해 주세요." }) }).catch(() => {});
    }
    fs.rmSync(tmp.dir, { recursive: true, force: true });
    await finish(row.id).catch(() => {});
  }
}
if (IS_MAC_WORKER) macWorker();

// HOST=127.0.0.1 이면 이 컴퓨터에서만 열림 (맥에서 비밀번호 없이 쓸 때)
server.listen(PORT, process.env.HOST?.trim() || undefined, () => console.log(`링크 영상 받기: http://localhost:${PORT}${PASSWORD ? " (비밀번호 사용)" : ""}`));
