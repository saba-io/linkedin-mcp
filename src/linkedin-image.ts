import type { ResolvedImage } from "./image.js";

const API = "https://api.linkedin.com";

export async function publishImagePost(
  token: string,
  author: string,
  text: string,
  visibility: "PUBLIC" | "CONNECTIONS",
  image: ResolvedImage,
  altText: string,
) {
  const authorization = `Bearer ${token}`;
  const headers = {
    Authorization: authorization,
    "LinkedIn-Version": "202611",
    "X-Restli-Protocol-Version": "2.0.0",
    "Content-Type": "application/json",
  };
  const initialized = await fetch(API + "/rest/images?action=initializeUpload", {
    method: "POST",
    redirect: "error",
    headers,
    body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
  });
  if (!initialized.ok) throw new Error(`LinkedIn image initialization failed (HTTP ${initialized.status}).`);
  const { value } = (await initialized.json()) as { value?: { image?: string; uploadUrl?: string } };
  if (typeof value?.image !== "string" || !value.image.startsWith("urn:li:image:") ||
      typeof value.uploadUrl !== "string") {
    throw new Error("LinkedIn did not return a valid image upload destination.");
  }
  let uploadUrl: URL;
  try { uploadUrl = new URL(value.uploadUrl); }
  catch { throw new Error("LinkedIn returned an invalid image upload URL."); }
  if (uploadUrl.origin !== "https://www.linkedin.com" ||
      uploadUrl.username || uploadUrl.password || !uploadUrl.pathname.startsWith("/dms-uploads/")) {
    throw new Error("LinkedIn returned an unsafe image upload URL.");
  }
  const uploaded = await fetch(uploadUrl, {
    method: "PUT",
    redirect: "error",
    headers: { Authorization: authorization, "Content-Type": image.mimeType },
    body: image.bytes,
  });
  if (!uploaded.ok) throw new Error(`LinkedIn image upload failed (HTTP ${uploaded.status}).`);

  const posted = await fetch(API + "/rest/posts", {
    method: "POST",
    redirect: "error",
    headers,
    body: JSON.stringify({
      author,
      commentary: text,
      visibility,
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
      content: { media: { id: value.image, altText } },
    }),
  });
  if (!posted.ok) throw new Error(`LinkedIn image post failed (HTTP ${posted.status}).`);
  return posted.headers.get("x-restli-id") ?? "ok";
}
