// 구글 드라이브 올리기: 가짜 구글 서버로 연결 → 폴더 만들기 → 올리기 → 폴더가 휴지통에 가면 새로 만들기 → 연결 풀림
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drive-test-"));
const st = { folders: new Map(), files: [], refreshOk: true, calls: [] };
const fake = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  st.calls.push(`${req.method} ${u.pathname}`);
  const send = (code, data, headers = {}) => (res.writeHead(code, { "content-type": "application/json", ...headers }), res.end(JSON.stringify(data)));
  if (u.pathname === "/token") {
    const q = new URLSearchParams(body.toString());
    if (q.get("grant_type") === "authorization_code") return q.get("code") === "good" ? send(200, { refresh_token: "r1", access_token: "a1", expires_in: 3600 }) : send(400, { error: "invalid_grant" });
    return st.refreshOk && q.get("refresh_token") === "r1" ? send(200, { access_token: "a1", expires_in: 3600 }) : send(400, { error: "invalid_grant" });
  }
  if (req.headers.authorization !== "Bearer a1" && !u.pathname.startsWith("/session")) return send(401, {});
  if (u.pathname === "/drive/v3/files" && req.method === "GET") return send(200, { files: [...st.folders].filter(([, f]) => !f.trashed).map(([id]) => ({ id })) });
  if (u.pathname === "/drive/v3/files" && req.method === "POST") {
    const id = `folder${st.folders.size + 1}`;
    st.folders.set(id, { ...JSON.parse(body), trashed: false });
    return send(200, { id });
  }
  const one = /^\/drive\/v3\/files\/(.+)$/.exec(u.pathname);
  if (one) return st.folders.has(one[1]) ? send(200, { id: one[1], trashed: st.folders.get(one[1]).trashed }) : send(404, {});
  if (u.pathname === "/upload/drive/v3/files") {
    st.pending = { ...JSON.parse(body), len: req.headers["x-upload-content-length"] };
    return send(200, {}, { location: `http://127.0.0.1:${fake.address().port}/session/1` });
  }
  if (u.pathname === "/session/1" && req.method === "PUT") {
    st.files.push({ ...st.pending, bytes: body.length });
    return send(200, { id: `file${st.files.length}`, webViewLink: `https://drive.example/file${st.files.length}` });
  }
  send(404, {});
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${fake.address().port}`;
Object.assign(process.env, { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "sec", GOOGLE_TOKEN_URL: `${base}/token`, GOOGLE_API_BASE: base, GOOGLE_TOKEN_FILE: path.join(dir, "g.json"), DATABASE_URL: "" });
const { authUrl, connect, disconnect, driveOn, uploadToDrive } = await import("../lib/drive.mjs");
const video = path.join(dir, "v.mp4");
fs.writeFileSync(video, Buffer.alloc(300_000, 7));
test.after(() => (fake.close(), fs.rmSync(dir, { recursive: true, force: true })));

test("연결 전에는 꺼져 있고, 허용 화면 주소에 필요한 값이 들어 있다", async () => {
  assert.equal(await driveOn(), false);
  const q = new URL(authUrl("http://localhost:3200/api/google/callback", "abc")).searchParams;
  assert.equal(q.get("scope"), "https://www.googleapis.com/auth/drive.file");
  assert.equal(q.get("access_type"), "offline");
  assert.equal(q.get("state"), "abc");
  await assert.rejects(uploadToDrive(video, "a.mp4"), /연결되지 않았어요/);
});

test("잘못된 코드는 연결되지 않는다", async () => {
  await assert.rejects(connect("bad", "http://x/cb"), /실패/);
  assert.equal(await driveOn(), false);
});

test("연결하면 폴더를 만들고 파일을 통째로 올린다 · 두 번째는 같은 폴더", async () => {
  await connect("good", "http://x/cb");
  assert.equal(await driveOn(), true);
  assert.equal(fs.statSync(process.env.GOOGLE_TOKEN_FILE).mode & 0o777, 0o600);
  const r = await uploadToDrive(video, "첫 영상.mp4");
  assert.equal(r.link, "https://drive.example/file1");
  assert.deepEqual(st.files[0], { name: "첫 영상.mp4", parents: ["folder1"], len: "300000", bytes: 300_000 });
  assert.equal(st.folders.get("folder1").name, "링크 영상");
  await uploadToDrive(video, "b.mp4");
  assert.equal(st.folders.size, 1);
  assert.deepEqual(st.files[1].parents, ["folder1"]);
});

test("폴더를 휴지통에 버렸으면 새 폴더를 만들어 올린다", async () => {
  st.folders.get("folder1").trashed = true;
  await uploadToDrive(video, "c.mp4");
  assert.deepEqual(st.files[2].parents, ["folder2"]);
});

test("구글에서 연결이 풀리면 알려 주고 꺼진 상태가 된다", async () => {
  st.refreshOk = false;
  await disconnect();
  await connect("good", "http://x/cb");
  await assert.rejects(uploadToDrive(video, "d.mp4"), /연결이 풀렸어요/);
  assert.equal(await driveOn(), false);
});
