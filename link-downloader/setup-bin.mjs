// 받기 도구(yt-dlp)를 bin/ 에 받아 둠 (서버에 올릴 때 빌드 단계에서 실행). 이미 있으면 건너뜀.
import fs from "node:fs";
import path from "node:path";

const dir = path.join(import.meta.dirname, "bin");
const file = path.join(dir, "yt-dlp");
const name = process.platform === "darwin" ? "yt-dlp_macos" : process.platform === "linux" ? (process.arch === "arm64" ? "yt-dlp_linux_aarch64" : "yt-dlp_linux") : null;
if (!name) {
  console.log("[setup-bin] 이 운영체제는 자동 설치를 지원하지 않아요:", process.platform);
} else if (fs.existsSync(file) && fs.statSync(file).size > 1_000_000) {
  console.log("[setup-bin] yt-dlp 이미 있음");
} else {
  fs.mkdirSync(dir, { recursive: true });
  const res = await fetch(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${name}`, { redirect: "follow" });
  if (!res.ok) throw new Error(`yt-dlp 받기 실패: HTTP ${res.status}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  fs.chmodSync(file, 0o755);
  console.log("[setup-bin] yt-dlp 설치 완료", fs.statSync(file).size);
}
