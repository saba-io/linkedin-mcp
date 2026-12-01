const API = "https://api.linkedin.com";

async function li(path: string, token: string, init: RequestInit = {}) {
  const r = await fetch(API + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Restli-Protocol-Version": "2.0.0",
      "LinkedIn-Version": "202601",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`LinkedIn API ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

export interface UploadImageResult { id: string }

export async function createImagePost(token: string, sub: string, text: string, visibility: "PUBLIC" | "CONNECTIONS", image: { bytes: Uint8Array; mimeType: string }, altText: string) {
  const author = `urn:li:person:${sub}`;
  const registered = await li("/rest/assets?action=registerUpload", token, {
    method: "POST",
    body: JSON.stringify({
      registerUploadRequest: {
        recipes: ["urn:li:digitalmediaRecipe:feedshare-image"],
        owner: author,
        serviceRelationships: [{ relationshipType: "OWNER", identifier: "urn:li:userGeneratedContent" }],
      },
    }),
  });
  const value = registered.value as {
    asset: string;
    uploadMechanism: { "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest": { uploadUrl: string } };
  };
  const uploadUrl = value.uploadMechanism["com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"].uploadUrl;
  const upload = await fetch(uploadUrl, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": image.mimeType }, body: image.bytes });
  if (!upload.ok) throw new Error(`LinkedIn image upload ${upload.status}: ${(await upload.text()).slice(0, 300)}`);
  const res = await li("/rest/posts", token, {
    method: "POST",
    body: JSON.stringify({
      author,
      commentary: text,
      visibility,
      distribution: { feedDistribution: "MAIN_FEED" },
      lifecycleState: "PUBLISHED",
      content: { media: [{ id: value.asset, altText }] },
    }),
  });
  return (res as { id?: string }).id ?? "ok";
}
