// ☁️ 구글 드라이브로 보내기: 한 번 '연결'(구글 화면에서 허용)해 두면 받은 영상을 드라이브의 폴더에 올림
// - 권한은 drive.file 뿐: 이 사이트가 올린 파일·만든 폴더만 볼 수 있고, 드라이브의 다른 파일은 못 봄
// - 연결 정보(다시 쓰는 열쇠)는 데이터베이스가 있으면 표 link_settings 에, 없으면 이 컴퓨터의 파일에 둠
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getSetting, relayOn, setSetting } from "./relay.mjs";

const AUTH_URL = () => process.env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = () => process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";
const API = () => (process.env.GOOGLE_API_BASE || "https://www.googleapis.com").replace(/\/$/, "");
const FOLDER = () => process.env.DRIVE_FOLDER?.trim() || "링크 영상";
const TOKEN_FILE = () => process.env.GOOGLE_TOKEN_FILE || path.join(os.homedir(), ".link-downloader-google.json");
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const FOLDER_TYPE = "application/vnd.google-apps.folder";

const id = () => process.env.GOOGLE_CLIENT_ID?.trim() || "";
const secret = () => process.env.GOOGLE_CLIENT_SECRET?.trim() || "";
/** 구글 연결에 필요한 값(GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET)이 들어 있는지 */
export const driveSet = () => !!id() && !!secret();

let access = null; // { token, until, refresh }
let cache = null; // { at, value: {refresh, folder} | null }
async function load(fresh = false) {
  if (!fresh && cache && Date.now() - cache.at < 30_000) return cache.value;
  let value = null;
  try {
    const raw = relayOn() ? await getSetting("google") : fs.existsSync(TOKEN_FILE()) ? fs.readFileSync(TOKEN_FILE(), "utf8") : null;
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = cache?.value ?? null; // 잠깐 못 읽으면 알던 값 그대로
  }
  cache = { at: Date.now(), value };
  return value;
}
async function save(value) {
  const raw = value ? JSON.stringify(value) : null;
  if (relayOn()) await setSetting("google", raw);
  else if (raw) fs.writeFileSync(TOKEN_FILE(), raw, { mode: 0o600 });
  else fs.rmSync(TOKEN_FILE(), { force: true });
  cache = { at: Date.now(), value };
}

/** 연결돼 있는지 */
export async function driveOn() {
  return driveSet() && !!(await load())?.refresh;
}

/** 구글 허용 화면 주소 */
export function authUrl(redirect, state) {
  const q = new URLSearchParams({ client_id: id(), redirect_uri: redirect, response_type: "code", scope: SCOPE, access_type: "offline", prompt: "consent", state });
  return `${AUTH_URL()}?${q}`;
}

/** 허용 뒤 돌아온 코드로 연결 정보 받아서 저장 */
export async function connect(code, redirect) {
  const r = await fetch(TOKEN_URL(), { method: "POST", body: new URLSearchParams({ client_id: id(), client_secret: secret(), code, redirect_uri: redirect, grant_type: "authorization_code" }), signal: AbortSignal.timeout(20_000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.refresh_token) throw new Error(`구글 연결에 실패했어요 (${d.error || r.status}).`);
  access = null;
  await save({ refresh: d.refresh_token });
}

export async function disconnect() {
  access = null;
  await save(null);
}

async function accessToken() {
  const s = await load(true);
  if (!s?.refresh) throw new Error("구글 드라이브가 연결되지 않았어요.");
  if (access && access.refresh === s.refresh && Date.now() < access.until) return access.token;
  const r = await fetch(TOKEN_URL(), { method: "POST", body: new URLSearchParams({ client_id: id(), client_secret: secret(), refresh_token: s.refresh, grant_type: "refresh_token" }), signal: AbortSignal.timeout(20_000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) {
    if (d.error === "invalid_grant") {
      access = null;
      await save(null);
      throw new Error("구글 드라이브 연결이 풀렸어요. '구글 드라이브 연결'을 다시 눌러 주세요.");
    }
    throw new Error(`구글에 연결하지 못했어요 (${d.error || r.status}).`);
  }
  access = { token: d.access_token, until: Date.now() + (Number(d.expires_in) || 3600) * 1000 - 60_000, refresh: s.refresh };
  return access.token;
}

/** 올릴 폴더: 전에 만든 게 살아 있으면 그대로, 없거나 휴지통에 있으면 새로 찾거나 만듦 */
async function folderId(tok) {
  const auth = { authorization: `Bearer ${tok}` };
  const s = await load();
  if (s.folder) {
    const r = await fetch(`${API()}/drive/v3/files/${encodeURIComponent(s.folder)}?fields=id,trashed`, { headers: auth, signal: AbortSignal.timeout(20_000) });
    if (r.ok && (await r.json()).trashed !== true) return s.folder;
    if (!r.ok && r.status !== 404) throw new Error(`드라이브 폴더를 확인하지 못했어요 (HTTP ${r.status}).`);
  }
  const name = FOLDER();
  const q = `name='${name.replace(/['\\]/g, "\\$&")}' and mimeType='${FOLDER_TYPE}' and trashed=false`;
  const f = await fetch(`${API()}/drive/v3/files?${new URLSearchParams({ q, fields: "files(id)", spaces: "drive" })}`, { headers: auth, signal: AbortSignal.timeout(20_000) });
  if (!f.ok) throw new Error(`드라이브 폴더를 찾지 못했어요 (HTTP ${f.status}).`);
  let folder = (await f.json()).files?.[0]?.id;
  if (!folder) {
    const c = await fetch(`${API()}/drive/v3/files?fields=id`, { method: "POST", headers: { ...auth, "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify({ name, mimeType: FOLDER_TYPE }), signal: AbortSignal.timeout(20_000) });
    if (!c.ok) throw new Error(`드라이브에 폴더를 만들지 못했어요 (HTTP ${c.status}).`);
    folder = (await c.json()).id;
  }
  await save({ ...s, folder });
  return folder;
}

/** 파일을 드라이브 폴더에 올림 → { id, link } */
export async function uploadToDrive(file, name) {
  const tok = await accessToken();
  const folder = await folderId(tok);
  const size = fs.statSync(file).size;
  const type = /\.webm$/i.test(file) ? "video/webm" : /\.mp4$/i.test(file) ? "video/mp4" : "application/octet-stream";
  // 큰 파일도 되는 방식: 먼저 올릴 자리를 받고, 그 자리로 파일을 흘려보냄
  const init = await fetch(`${API()}/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink`, {
    method: "POST",
    headers: { authorization: `Bearer ${tok}`, "content-type": "application/json; charset=UTF-8", "x-upload-content-type": type, "x-upload-content-length": String(size) },
    body: JSON.stringify({ name, parents: [folder] }),
    signal: AbortSignal.timeout(30_000),
  });
  const to = init.headers.get("location");
  if (!init.ok || !to) {
    const why = (await init.json().catch(() => ({}))).error?.message ?? "";
    throw new Error(/quota|storage/i.test(why) ? "구글 드라이브 저장 공간이 부족해요." : `드라이브에 올리지 못했어요 (HTTP ${init.status}).`);
  }
  const put = await fetch(to, { method: "PUT", headers: { "content-type": type, "content-length": String(size) }, body: fs.createReadStream(file), duplex: "half" });
  const d = await put.json().catch(() => ({}));
  if (!put.ok || !d.id) throw new Error(/quota|storage/i.test(d.error?.message ?? "") ? "구글 드라이브 저장 공간이 부족해요." : `드라이브에 올리다가 끊겼어요 (HTTP ${put.status}).`);
  return { id: d.id, link: d.webViewLink || `https://drive.google.com/file/d/${d.id}/view` };
}
