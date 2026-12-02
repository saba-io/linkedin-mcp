#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadToken } from "./config.js";
import { resolveImage } from "./image.js";
import { fetchPublicImage } from "./public-image.js";
import { publishImagePost } from "./linkedin-image.js";

const API = "https://api.linkedin.com";

async function li(path: string, init: RequestInit = {}) {
  const { access_token } = loadToken();
  const r = await fetch(API + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${access_token}`,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`LinkedIn API ${r.status}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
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
  "Publish an image post to LinkedIn. Provide a public HTTPS image URL or base64-encoded image. Show the exact post and image and get confirmation first.",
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
    const image = await resolveImage({ url: imageUrl, base64: imageBase64 }, fetchPublicImage);
    const id = await publishImagePost(loadToken().access_token, author, text, visibility, image, imageAltText);
    return { content: [{ type: "text", text: `Posted: ${id}` }] };
  },
);

await server.connect(new StdioServerTransport());
