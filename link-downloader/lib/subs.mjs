// 🧽 자막 자리 찾기: 영상을 촘촘히 나눠 장면 사진을 뽑고, Claude가 장면마다 자막 상자를 찾음 (영상 하나에 한 번만 물어봄)
// - 영상 내내 같은 자리에 나오는 자막(예: 아래쪽 말자막)은 영상 전체에서 지움
// - 가끔 다른 자리에 나오는 자막은 그 장면 앞뒤 시간에만 지움 (from~to 초)
// 좌표는 모두 0~1 비율

import Anthropic from "@anthropic-ai/sdk";

export const MAX_BOXES = 60;

export const PER_SHEET = 12;

/** 영상 길이에 맞춘 장면 사진 시각: 약 2.5초마다, 12~72장 (격자 한 장에 12칸) */
export function frameTimes(duration) {
  const d = duration && duration > 1 ? duration : 4;
  const n = Math.min(6, Math.max(1, Math.ceil(d / 2.5 / PER_SHEET))) * PER_SHEET;
  return Array.from({ length: n }, (_, i) => +((d * (i + 0.5)) / n).toFixed(2));
}

/** 격자 모양: 세로 영상은 가로 4칸 × 세로 3칸, 가로 영상은 가로 3칸 × 세로 4칸 */
export const gridFor = (width, height) => (width && height && width > height ? { cols: 3, rows: 4 } : { cols: 4, rows: 3 });

const PROMPT = (count, cols, rows, W, H) => `첨부한 이미지 ${count}장은 각각, 같은 영상에서 시간 순서대로 뽑은 프레임 ${cols * rows}장을 가로 ${cols}칸 × 세로 ${rows}칸 격자로 빈틈없이 붙인 것입니다.
격자의 각 칸마다, 영상 위에 덧입혀진 자막 글자(말하는 내용·설명 문구·제목 글자)가 차지하는 영역을 모두 찾으세요.
- 글자 줄 전체를 빈틈없이 덮는 상자. 두 줄이면 두 줄을 한 상자로. 상자는 한 칸을 넘지 않게.
- 제품·그릇·포장에 인쇄된 글자, 간판, 화면 속 실제 물체의 글자는 자막이 아니므로 제외.
- 작은 로고·캐릭터 스티커·계정 표시는 제외.
- 각 격자 이미지의 크기는 가로 ${W} × 세로 ${H} 픽셀이고, 한 칸은 가로 ${W / cols} × 세로 ${H / rows} 픽셀입니다.
- 좌표는 그 격자 이미지의 픽셀 단위 [x1, y1, x2, y2] (왼쪽 위 모서리가 0,0 · x는 0~${W}, y는 0~${H}).
- 자막이 없는 칸은 건너뜀.
형식: {"sheets": [{"s": 0, "boxes": [[40, 400, 250, 440], [330, 910, 540, 950]]}, {"s": 1, "boxes": []}]}`;

const SCHEMA = {
  type: "object",
  properties: {
    sheets: {
      type: "array",
      items: {
        type: "object",
        properties: { s: { type: "integer" }, boxes: { type: "array", items: { type: "array", items: { type: "number" } } } },
        required: ["s", "boxes"],
        additionalProperties: false,
      },
    },
  },
  required: ["sheets"],
  additionalProperties: false,
};

let client;
/** 격자 사진 묶음을 Claude에 물어봄 → 격자별 상자(픽셀 [x1,y1,x2,y2]) + 쓴 토큰 */
async function ask(sheets, cols, rows, W, H) {
  client ??= new Anthropic(); // 키는 환경변수 ANTHROPIC_API_KEY 에서 읽음
  let res;
  try {
    res = await client.beta.messages.create({
      model: process.env.SUBS_MODEL?.trim() || "claude-opus-5-5",
      max_tokens: 16000,
      // 안전 분류기가 요청을 거절하면 서버가 알아서 다른 모델로 한 번 더 시도
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      // 위치만 찾는 단순한 일이라 낮은 노력 단계로 (빠르고 저렴)
      output_config: { effort: process.env.SUBS_EFFORT?.trim() || "low", format: { type: "json_schema", schema: SCHEMA } },
      system: "당신은 영상 프레임에서 '화면에 입혀진 자막 글자'의 위치를 찾는 도우미입니다.",
      messages: [
        {
          role: "user",
          content: [...sheets.flatMap((data, i) => [{ type: "text", text: `격자 ${i}` }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data } }]), { type: "text", text: PROMPT(sheets.length, cols, rows, W, H) }],
        },
      ],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error("Claude 키가 맞지 않아요. ANTHROPIC_API_KEY 를 확인해 주세요.");
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error("이 Claude 키로는 쓸 수 없는 기능이에요.");
    if (e instanceof Anthropic.RateLimitError) throw new Error("Claude 사용량 한도에 걸렸어요. 잠시 뒤 다시 하거나 상자를 직접 맞춰 주세요.");
    if (e instanceof Anthropic.APIConnectionError) throw new Error("Claude에 연결하지 못했어요. 잠시 뒤 다시 해 주세요.");
    if (e instanceof Anthropic.APIError) throw new Error(`Claude가 응답하지 않았어요 (HTTP ${e.status}). 상자를 직접 맞춰 주세요.`);
    throw e;
  }
  if (res.stop_reason === "refusal") throw new Error("Claude가 이 영상의 자막 찾기를 거절했어요. 상자를 직접 맞춰 주세요.");
  if (res.stop_reason === "max_tokens") throw new Error("Claude 답이 중간에 끊겼어요. 상자를 직접 맞춰 주세요.");
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Claude 답을 읽지 못했어요. 상자를 직접 맞춰 주세요.");
  }
  return { sheets: raw.sheets ?? [], usage: { model: res.model, input: res.usage.input_tokens, output: res.usage.output_tokens } };
}

/** 격자 픽셀 상자 → 칸(프레임)별 상자(그 프레임 기준 0~1) */
export function cellBoxes(sheetsOut, sheetCount, cols, rows, W, H) {
  const perFrame = Array.from({ length: sheetCount * cols * rows }, () => []);
  for (const sh of sheetsOut) {
    const si = Number(sh.s);
    if (!Number.isInteger(si) || si < 0 || si >= sheetCount) continue;
    for (const b of sh.boxes ?? []) {
      const v = (Array.isArray(b) ? b : b?.box_2d ?? []).map(Number);
      if (v.length !== 4 || !v.every(Number.isFinite)) continue;
      const [x1, y1, x2, y2] = [Math.min(v[0], v[2]) / W, Math.min(v[1], v[3]) / H, Math.max(v[0], v[2]) / W, Math.max(v[1], v[3]) / H];
      // 상자 가운데가 들어 있는 칸의 것으로 보고, 그 칸 안으로 잘라 냄
      const c = Math.min(cols - 1, Math.floor(((x1 + x2) / 2) * cols)), r = Math.min(rows - 1, Math.floor(((y1 + y2) / 2) * rows));
      const fx1 = Math.max(0, x1 * cols - c), fx2 = Math.min(1, x2 * cols - c), fy1 = Math.max(0, y1 * rows - r), fy2 = Math.min(1, y2 * rows - r);
      const box = { x: fx1, y: fy1, w: fx2 - fx1, h: fy2 - fy1 };
      if (box.w > 0.03 && box.h > 0.008 && box.h < 0.35 && box.w * box.h < 0.3) perFrame[si * cols * rows + r * cols + c].push(box);
    }
  }
  return perFrame;
}

/**
 * 장면별 상자 → 지울 상자 목록. 자막마다 그 자막이 보인 시간대에만, 그 자리만 지움.
 * - 이어진 장면에서 같은 자리에 나온 상자는 하나로 이어 붙임 (자막 글이 바뀌어도 줄 위치가 같으면 같은 자리)
 * - 영상 처음부터 끝까지 이어진 자리는 시간 제한 없이 지움
 */
export function planBoxes(times, perFrame, duration) {
  const n = times.length;
  const step = n > 1 ? times[1] - times[0] : duration;
  const tracks = [];
  let open = [];
  perFrame.forEach((boxes, i) => {
    const next = [];
    for (const b of boxes) {
      const y1 = b.y, y2 = b.y + b.h, x1 = b.x, x2 = b.x + b.w;
      // 바로 앞 장면에 세로로 절반 넘게 겹치고 가로로도 겹치는 자리가 있으면 이어 붙임. 띠가 한없이 두꺼워지지 않게 높이 제한
      const t = open.find((t) => !next.includes(t) && Math.min(t.y2, y2) - Math.max(t.y1, y1) > 0.5 * Math.min(t.y2 - t.y1, b.h) && Math.min(t.x2, x2) > Math.max(t.x1, x1) && Math.max(t.y2, y2) - Math.min(t.y1, y1) <= Math.max(0.12, 1.8 * b.h));
      if (t) {
        Object.assign(t, { y1: Math.min(t.y1, y1), y2: Math.max(t.y2, y2), x1: Math.min(t.x1, x1), x2: Math.max(t.x2, x2), last: i });
        next.push(t);
      } else {
        const fresh = { y1, y2, x1, x2, first: i, last: i };
        tracks.push(fresh);
        next.push(fresh);
      }
    }
    open = next;
  });
  const out = tracks.map((t) => {
    // 가운데 정렬 자막은 글 길이가 바뀌므로 좌우를 넉넉히
    const centered = Math.abs((t.x1 + t.x2) / 2 - 0.5) < 0.12;
    const x1 = Math.max(0, (centered ? Math.min(t.x1, 0.5 - (t.x2 - t.x1) * 0.65) : t.x1) - 0.02), x2 = Math.min(1, (centered ? Math.max(t.x2, 0.5 + (t.x2 - t.x1) * 0.65) : t.x2) + 0.02);
    const y1 = Math.max(0, t.y1 - 0.012), y2 = Math.min(1, t.y2 + 0.012);
    const from = t.first === 0 ? 0 : times[t.first] - step * 0.5, to = t.last === n - 1 ? duration : times[t.last] + step * 0.5;
    const whole = t.first === 0 && t.last === n - 1;
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1, ...(whole ? {} : { from: +from.toFixed(2), to: +to.toFixed(2) }) };
  });
  // 너무 많으면 오래 나온 자리부터
  return out.sort((a, b) => ((b.to ?? duration) - (b.from ?? 0)) - ((a.to ?? duration) - (a.from ?? 0))).slice(0, MAX_BOXES).sort((a, b) => (a.from ?? 0) - (b.from ?? 0));
}

/** sheets: 프레임 12장씩 붙인 격자 사진(JPEG base64) 목록 — 격자 3장(장면 36장)씩 묶어 Claude에 물어봄 (한 번에 너무 많이 보이면 빠뜨림) */
export async function findSubtitleBoxes(sheets, cols, rows, times, duration, W, H) {
  const GROUP = 3, groups = [];
  for (let i = 0; i < sheets.length; i += GROUP) groups.push(sheets.slice(i, i + GROUP));
  const outs = await Promise.all(groups.map((g) => ask(g, cols, rows, W, H)));
  const perFrame = outs.flatMap((o, gi) => cellBoxes(o.sheets, groups[gi].length, cols, rows, W, H)).slice(0, times.length);
  const usage = { model: outs[0].usage.model, input: outs.reduce((a, o) => a + o.usage.input, 0), output: outs.reduce((a, o) => a + o.usage.output, 0) };
  return { perFrame, boxes: planBoxes(times, perFrame, duration), usage };
}
