import { getGeneratedImage } from "@/lib/image-gen";

/**
 * ChatGPT·Gemini로 만든 이미지 (로그인 없이 공개 — 블로그 글에 넣어도 보이도록. 아이디는 추측하기 어려움)
 * - 사진은 바뀌지 않으므로 브라우저가 이미 가진 사진(If-None-Match)이면 DB를 열지 않고 304
 * - 처음 꺼낸 사진은 서버 임시 폴더에 보관 (img-cache.ts) → 같은 사진을 Supabase에서 다시 꺼내지 않음
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id.replace(/\.(jpe?g|png|webp)$/i, "");
  if (!/^img_[0-9a-f]{24}$/.test(id)) return new Response("not found", { status: 404 });
  const etag = `"${id}"`;
  const cacheControl = "public, max-age=31536000, immutable";
  if ((req.headers.get("if-none-match") ?? "").split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
    return new Response(null, { status: 304, headers: { etag, "cache-control": cacheControl } });
  }
  const img = await getGeneratedImage(id);
  if (!img || (img as { provider?: string }).provider === "capture") return new Response("not found", { status: 404 }); // 루틴 캡처는 비공개
  return new Response(new Uint8Array(img.data), { headers: { "content-type": img.mime, "cache-control": cacheControl, etag } });
}
