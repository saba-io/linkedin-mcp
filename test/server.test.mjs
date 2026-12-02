import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { resolveImage } from "../dist/image.js";
import { publishImagePost } from "../dist/linkedin-image.js";

const entry = new URL("../dist/index.js", import.meta.url).pathname;

function rpc(messages) {
  // Empty HOME so a real token on the developer's machine is never used.
  const home = mkdtempSync(tmpdir() + "/lm-home-");
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: ["pipe", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    const replies = new Map();
    let buf = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("timeout")); }, 15000);
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        const m = JSON.parse(line);
        if (m.id != null) replies.set(m.id, m);
        if (replies.size === messages.filter((x) => x.id != null).length) {
          clearTimeout(timer);
          child.kill();
          resolve(replies);
        }
      }
    });
    child.on("error", reject);
    for (const m of messages) child.stdin.write(JSON.stringify(m) + "\n");
  });
}

const init = {
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } },
};
const ready = { jsonrpc: "2.0", method: "notifications/initialized" };

test("server lists get_profile, create_post and create_image_post", async () => {
  const r = await rpc([init, ready, { jsonrpc: "2.0", id: 2, method: "tools/list" }]);
  const names = r.get(2).result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["create_image_post", "create_post", "get_profile"]);
});

test("create_post rejects empty text before touching the network", async () => {
  const r = await rpc([
    init, ready,
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "create_post", arguments: { text: "" } } },
  ]);
  const res = r.get(2);
  assert.ok(res.error || res.result?.isError, "validation error expected");
});

test("tools fail with a clear message when not authenticated", async () => {
  const r = await rpc([
    init, ready,
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_profile", arguments: {} } },
  ]);
  const res = r.get(2);
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /Not authenticated/);
});

test("create_image_post requires exactly one supported image input", async () => {
  const r = await rpc([init, ready, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "create_image_post", arguments: { text: "Test", imageAltText: "Test image" } } }]);
  assert.equal(r.get(2).result.isError, true);
  assert.match(r.get(2).result.content[0].text, /exactly one/);
});

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=", "base64");

test("image inputs accept public HTTPS, raw base64 and data URLs", async () => {
  const url = "https://images.example.com/sample.png";
  const request = async (target, init) => {
    assert.equal(target.href, url);
    assert.equal(init.redirect, "manual");
    assert.deepEqual(init.headers, { Accept: "image/jpeg,image/png,image/gif" });
    return new Response(png, { headers: { "content-type": "image/png" } });
  };
  for (const image of [
    await resolveImage({ url }, request),
    await resolveImage({ base64: png.toString("base64") }),
    await resolveImage({ base64: `data:image/png;base64,${png.toString("base64")}` }),
  ]) {
    assert.equal(image.mimeType, "image/png");
    assert.deepEqual(Buffer.from(image.bytes), png);
  }
});

test("image input blocks literal IPs, redirects and oversized streamed bodies", async () => {
  const request = async () => assert.fail("Image URL reached the network");
  for (const url of ["https://127.0.0.1/a", "https://[::1]/a", "https://host.localhost./a"]) {
    await assert.rejects(resolveImage({ url }, request), /public DNS hostname/);
  }
  const url = "https://images.example.com/sample.png";
  await assert.rejects(resolveImage({ url }, async () => Response.redirect(url)), /final HTTPS URL/);
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(5 * 1024 * 1024 + 1)); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(resolveImage({ url }, async () => new Response(stream)), /5 MiB/);
  assert.equal(cancelled, true);
  await assert.rejects(resolveImage({ base64: "data:image/png;base64,???" }), /valid base64/);
  await assert.rejects(resolveImage({ base64: `data:image/gif;base64,${png.toString("base64")}` }), /declared type/);
});

const author = "urn:li:person:test-member";
const imageId = "urn:li:image:test-image";
const uploadUrl = "https://www.linkedin.com/dms-uploads/test/uploaded-image/0?ut=test";

test("image posting uses the LinkedIn Images and Posts API contract", async (t) => {
  const replies = [
    Response.json({ value: { image: imageId, uploadUrl } }),
    new Response(null, { status: 201 }),
    new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:123" } }),
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => replies.shift());
  const image = await resolveImage({ base64: png.toString("base64") });
  assert.equal(await publishImagePost("test-token", author, "Test post", "CONNECTIONS", image, "Alt"), "urn:li:share:123");
  const [initialize, upload, post] = fetch.mock.calls.map(({ arguments: args }) => args);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(initialize[0], "https://api.linkedin.com/rest/images?action=initializeUpload");
  assert.equal(initialize[1].method, "POST");
  assert.equal(initialize[1].headers["LinkedIn-Version"], "202611");
  assert.deepEqual(JSON.parse(initialize[1].body), { initializeUploadRequest: { owner: author } });
  assert.equal(upload[0].href, uploadUrl);
  assert.equal(upload[1].method, "PUT");
  assert.deepEqual(upload[1].headers, { Authorization: "Bearer test-token", "Content-Type": "image/png" });
  assert.deepEqual(Buffer.from(upload[1].body), png);
  assert.equal(post[0], "https://api.linkedin.com/rest/posts");
  assert.equal(post[1].method, "POST");
  const payload = JSON.parse(post[1].body);
  assert.deepEqual(payload.content, { media: { id: imageId, altText: "Alt" } });
  assert.equal(payload.visibility, "CONNECTIONS");
  for (const [, request] of [initialize, upload, post]) assert.equal(request.redirect, "error");
});

test("image posting stops before publish when the upload is unsafe or fails", async (t) => {
  const image = await resolveImage({ base64: png.toString("base64") });
  const send = () => publishImagePost("test-token", author, "Test post", "PUBLIC", image, "Alt");
  const fetch = t.mock.method(globalThis, "fetch");
  fetch.mock.mockImplementation(async () => Response.json({
    value: { image: imageId, uploadUrl: "https://example.com/dms-uploads/test" },
  }));
  await assert.rejects(send(), /unsafe image upload URL/);
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.resetCalls();
  fetch.mock.mockImplementationOnce(async () => Response.json({ value: { image: imageId, uploadUrl } }));
  fetch.mock.mockImplementation(async () => new Response(null, { status: 403 }));
  await assert.rejects(send(), /upload failed \(HTTP 403\)/);
  assert.equal(fetch.mock.callCount(), 2);
});
