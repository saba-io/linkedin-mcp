#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadToken } from "./config.js";
import { resolveImage } from "./image.js";

const API = "https://api.linkedin.com";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

async function li(path: string, init: RequestInit = {}) {
  const { access_token } = loadToken();
  const r = await fetch(API + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${access_token}`,
      "X-Restli-Protocol-Version": "2.0.0",
      "LinkedIn-Version": "202601",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`LinkedIn API ${r.status}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

async function registerAndUploadImage(author: string, bytes: Uint8Array, mimeType: string) {
  const token = loadToken().access_token;
  const registered = await li("/rest/assets?action=registerUpload", {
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
  };;
  const uploadUrl = value.uploadMechanism["com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"].uploadUrl;
  const r = await fetch(uploadUrl, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": mimeType },
    body: bytes,
  });
  if (!r.ok) {
    const text = await r.text();
    throw new Error(`LinkedIn image upload ${r.status}: ${text.slice(0, 300)}`);
  }
  return value.asset;
}

const server = new McpServer({ name: "linkedin-mcp", version: "0.2.0" });

server.tool(
  "get_profile",
  "Get the authenticated member's basic LinkedIn profile (name, email, picture, locale).",
  async () => {
    const me = await li("/v2/userinfo");
    return { content: [{ type: "text", text: JSON.stringify(me, null, 2) }] };
  },
);

server.tool(
  "create_post",
  "Publish a text post to the authenticated member's LinkedIn feed.",
  {
    text: z.string().min(1).max(3000),
    visibility: z.enum(["PUBLIC", "CONNECTIONS"]).default("PUBLIC"),
  },
  async ({ text, visibility }) => {
    const me = await li("/v2/userinfo");
    const body = {
      author: `urn:li:person:${me.sub}`,
      lifecycleState: "PUBLISHED",
      specificContent: {
        "com.linkedin.ugc.ShareContent": {
          shareCommentary: { text },
          shareMediaCategory: "NONE",
        },
      },
      visibility: { "com.linkedin.ugc.MemberNetworkVisibility": visibility },
    };
    const res = await li("/v2/ugcPosts", { method: "POST", body: JSON.stringify(body) });
    return { content: [{ type: "text", text: `Posted: ${res.id ?? "ok"}` }] };
  },
);

server.tool(
  "create_image_post",
  "Publish a complete image post to LinkedIn. Pass either imageUrl (public HTTPS) or imageBase64 (raw base64 or a data:image/...;base64,... URL). Gemini desktop/app output must be downloaded or copied by the MCP client and passed as one of these inputs; this server does not call Gemini or assume it exposes a persistent URL.",
  {
    text: z.string().min(1).max(3000).describe("Complete post text, including title, description, hashtags and source links"),
    imageUrl: z.string().url().optional().describe("Public HTTPS URL for the generated image"),
    imageBase64: z.string().min(1).max(7_000_000).optional().describe("Generated image as raw base64 or a data:image/...;base64,... URL"),
    imageAltText: z.string().min(1).max(1000).describe("Meaningful alternative text for the image"),
    visibility: z.enum(["PUBLIC", "CONNECTIONS"]).default("PUBLIC"),
  },
  async ({ text, imageUrl, imageBase64, imageAltText, visibility }) => {
    if (Boolean(imageUrl) === Boolean(imageBase64)) {
      throw new Error("Provide exactly one of imageUrl or imageBase64.");
    }
    const me = await li("/v2/userinfo");
    const author = `urn:li:person:${me.sub}`;
    const image = await resolveImage({ url: imageUrl, base64: imageBase64 }, MAX_IMAGE_BYTES);
    const asset = await registerAndUploadImage(author, image.bytes, image.mimeType);
    const body = {
      author,
      commentary: text,
      visibility,
      distribution: { feedDistribution: "MAIN_FEED" },
      lifecycleState: "PUBLISHED",
      content: { media: [{ id: asset, altText: imageAltText }] },
    };
    const res = await li("/rest/posts", { method: "POST", body: JSON.stringify(body) });
    return { content: [{ type: "text", text: `Posted: ${(res as { id?: string }).id ?? "ok"}` }] };
  },
);

await server.connect(new StdioServerTransport());
