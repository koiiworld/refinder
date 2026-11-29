// 🔗 링크로 영상 받기: 쇼핑몰 상품 페이지 글자에서 영상 파일 주소 찾기
import { test } from "node:test";
import assert from "node:assert/strict";
const { findVideoUrls } = await import("../lib/page-video.mjs");

const base = new URL("https://shop.example.com/item/123.html");

test("og:video · video 태그 · JSON 안의 주소(\\/ · \\u002F)를 찾고 mp4를 먼저", () => {
  const html = `<meta property="og:video" content="https://cdn.example.com/a/main.mp4?x=1&amp;y=2">
  <video poster="p.jpg" src="/media/clip.mp4"></video>
  <script>window.data={"videoUrl":"https:\\/\\/v.example.com\\/hls\\/index.m3u8","play_url":"\\u002F\\u002Fcloud.example.com\\u002Fplay\\u002Fb.mp4"}</script>`;
  const urls = findVideoUrls(html, base);
  assert.equal(urls[0], "https://cdn.example.com/a/main.mp4?x=1&y=2");
  assert.ok(urls.includes("https://shop.example.com/media/clip.mp4"));
  assert.ok(urls.includes("https://cloud.example.com/play/b.mp4"));
  assert.equal(urls.at(-1), "https://v.example.com/hls/index.m3u8");
});

test("영상이 없으면 빈 목록 · 사진·스크립트 주소는 영상이 아님 · 같은 주소는 한 번만", () => {
  assert.deepEqual(findVideoUrls(`<img src="https://a.example.com/x.jpg"><script src="/mp4.js"></script>`, base), []);
  const twice = findVideoUrls(`"url":"https://a.example.com/v.mp4" https://a.example.com/v.mp4`, base);
  assert.deepEqual(twice, ["https://a.example.com/v.mp4"]);
});

test("미리보기용 파일보다 본 영상이 먼저", () => {
  const urls = findVideoUrls(`https://a.example.com/preview/s.mp4 "videoUrl":"https://a.example.com/full/v.mp4"`, base);
  assert.equal(urls[0], "https://a.example.com/full/v.mp4");
});
