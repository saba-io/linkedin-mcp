export interface ResolvedImage { bytes: Uint8Array; mimeType: string }

function isPrivateHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^(?:127(?:\.|$)|10(?:\.|$)|0(?:\.|$)|169\.254(?:\.|$)|192\.168(?:\.|$)|100\.(?:6[4-9]|[7-9]\d|1\d\d|2[0-4]\d|25[0-5])(?:\.|$)|198\.18(?:\.|$)|198\.19(?:\.|$)|192\.0\.0(?:\.|$)|192\.0\.2(?:\.|$)|198\.51\.100(?:\.|$)|203\.0\.113(?:\.|$))/.test(h)) return true;
  const m = h.match(/^172\.(\d+)/); if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  if (/^(?:22[4-9]|23[0-9]|24[0-9]|25[0-5])(?:\.|$)/.test(h)) return true;
  if (h.includes(":")) return h === "::1" || h === "::" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe8") || h.startsWith("fe9") || h.startsWith("fea") || h.startsWith("feb") || h.startsWith("2001:db8") || h.startsWith("::ffff:");
  return false;
}

function mimeFromBytes(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return undefined;
}

export async function resolveImage(input: { url?: string; base64?: string }, maxBytes: number): Promise<ResolvedImage> {
  let bytes: Uint8Array;
  let declaredType: string | undefined;
  if (input.url) {
    let u: URL;
    try { u = new URL(input.url); } catch { throw new Error("imageUrl must be a valid URL."); }
    if (u.protocol !== "https:" || u.username || u.password) throw new Error("imageUrl must be an HTTPS URL without embedded credentials.");
    if (isPrivateHostname(u.hostname) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(u.hostname)) throw new Error("imageUrl must not target a private or literal-IP network host.");
    const r = await fetch(u.toString(), { redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { Accept: "image/jpeg,image/png,image/gif,image/webp" } });
    if (!r.ok) throw new Error(`Image URL returned HTTP ${r.status}.`);
    if (r.headers.has("location") || r.type === "opaqueredirect") throw new Error("Image URL redirects are not allowed; use the final HTTPS URL.");
    const length = r.headers.get("content-length");
    if (length && Number(length) > maxBytes) throw new Error(`Image exceeds the ${maxBytes} byte file-size limit.`);
    bytes = new Uint8Array(await r.arrayBuffer());
    declaredType = r.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  } else if (input.base64) {
    let data = input.base64.trim();
    const dataUrl = data.match(/^data:(image\/[^;]+);base64,(.*)$/is);
    if (dataUrl) { declaredType = dataUrl[1].toLowerCase(); data = dataUrl[2]; }
    data = data.replace(/\s/g, "");
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) throw new Error("imageBase64 is not valid base64 data.");
    if (data.length * 3 / 4 > maxBytes) throw new Error(`Image exceeds the ${maxBytes} byte file-size limit.`);
    bytes = Buffer.from(data, "base64");
  } else {
    throw new Error("Provide exactly one of imageUrl or imageBase64.");
  }
  if (bytes.byteLength === 0) throw new Error("The image is empty.");
  if (bytes.byteLength > maxBytes) throw new Error(`Image exceeds the ${maxBytes} byte file-size limit.`);
  const detected = mimeFromBytes(bytes);
  if (!detected) throw new Error("Image content is not a supported JPEG, PNG, GIF or WebP image.");
  if (declaredType && declaredType !== detected) throw new Error("Image declared type does not match its validated file signature.");
  return { bytes, mimeType: detected };
}
