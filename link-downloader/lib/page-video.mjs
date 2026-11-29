// 받기 도구(yt-dlp)가 모르는 사이트(쇼핑몰 상품 페이지 등): 페이지 안에 적힌 영상 파일 주소를 직접 찾음
// - 공개 페이지에 그대로 적힌 주소만 봄 (로그인·보호 장치를 넘지 않음)
import dns from "node:dns/promises";
import net from "node:net";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36";

/** 페이지 글자에서 영상 주소 후보를 찾음: mp4 먼저, 그다음 m3u8. 미리보기용 파일보다 본 영상이 먼저 */
export function findVideoUrls(html, base) {
  // JSON 안에 들어 있는 주소 풀기: \/ · / · &amp;
  const text = html
    .replace(/\\u002f/gi, "/")
    .replace(/\\u0026/gi, "&")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x2F;/gi, "/");
  const found = [];
  const seen = new Set();
  const add = (raw, score) => {
    let s = raw.trim().replace(/[\\'")\]}>,;]+$/, "");
    if (s.startsWith("//")) s = `${base.protocol}${s}`;
    let u;
    try {
      u = new URL(s, base);
    } catch {
      return;
    }
    if (!/^https?:$/.test(u.protocol)) return;
    const ext = /\.(mp4|m4v|mov|m3u8)$/i.exec(u.pathname)?.[1]?.toLowerCase();
    if (!ext || seen.has(u.href)) return;
    seen.add(u.href);
    found.push({ url: u.href, score: score + (ext === "m3u8" ? 0 : 5) - (/preview|thumb|poster|loading|placeholder/i.test(u.pathname) ? 20 : 0) });
  };
  // 1) 페이지가 '이게 영상'이라고 알려 주는 곳
  for (const m of text.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:video(?::url|:secure_url)?|twitter:player:stream)["'][^>]*>/gi)) {
    const c = /content=["']([^"']+)["']/i.exec(m[0]);
    if (c) add(c[1], 30);
  }
  for (const m of text.matchAll(/<(?:video|source)\b[^>]*?\bsrc=["']([^"']+)["']/gi)) add(m[1], 20);
  // 2) 상품 정보(JSON) 안의 영상 주소 칸
  for (const m of text.matchAll(/"(?:video_?url|videoUrl|video_?src|videoSrc|play_?url|playUrl|contentUrl|masterUrl|url)"\s*:\s*"([^"]+?\.(?:mp4|m4v|mov|m3u8)[^"]*)"/gi)) add(m[1], 15);
  // 3) 그 밖에 어디든 적힌 영상 파일 주소
  for (const m of text.matchAll(/(?:https?:)?\/\/[^\s"'<>\\]+?\.(?:mp4|m4v|mov|m3u8)(?:\?[^\s"'<>\\]*)?/gi)) add(m[0], 10);
  return found.sort((a, b) => b.score - a.score).map((f) => f.url).slice(0, 5);
}

function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:");
}

/** 내부망 주소는 받지 않음 (테스트는 ALLOW_LOCAL=1) */
export async function assertPublicUrl(u) {
  if (!/^https?:$/.test(u.protocol)) throw new Error("https:// 로 시작하는 링크만 쓸 수 있어요.");
  if (process.env.ALLOW_LOCAL === "1") return;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((r) => r.address);
  if (!ips.length || ips.some(privateIp)) throw new Error("이 주소는 받을 수 없어요.");
}

/** 페이지를 열어 영상 주소 후보와 페이지 제목을 돌려줌. 못 찾으면 빈 목록 + 이유 */
export async function pageVideos(raw) {
  let u = new URL(raw);
  for (let i = 0; i < 5; i++) {
    await assertPublicUrl(u);
    const res = await fetch(u, { headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml", "accept-language": "ko-KR,ko;q=0.9,en;q=0.8" }, redirect: "manual", signal: AbortSignal.timeout(20_000) });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      u = new URL(loc, u);
      continue;
    }
    if (!res.ok) return { page: u.href, title: "", urls: [], why: `페이지가 열리지 않았어요 (HTTP ${res.status}). 사이트가 자동 접속을 막은 것 같아요.` };
    if (/login|passport|signin/i.test(u.hostname + u.pathname)) return { page: u.href, title: "", urls: [], why: "로그인해야 보이는 페이지예요." };
    if (/^video\/|mpegurl/i.test(res.headers.get("content-type") ?? "")) return { page: u.href, title: "", urls: [u.href], why: "" };
    const html = (await res.text()).slice(0, 6_000_000);
    const title = (/<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i.exec(html)?.[1] ?? /<title[^>]*>([^<]+)<\/title>/i.exec(html)?.[1] ?? "").trim();
    const urls = [];
    for (const c of findVideoUrls(html, u)) {
      try {
        await assertPublicUrl(new URL(c));
        urls.push(c);
      } catch {
        /* 내부망 주소는 버림 */
      }
    }
    return { page: u.href, title, urls, why: urls.length ? "" : "페이지 안에서 영상 파일을 찾지 못했어요. (로그인해야 보이거나, 영상이 없는 페이지일 수 있어요)" };
  }
  return { page: u.href, title: "", urls: [], why: "페이지 이동이 너무 많아요." };
}
