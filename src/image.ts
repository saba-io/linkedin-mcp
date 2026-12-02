const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = "image/jpeg,image/png,image/gif";
const SIZE_ERROR = "Image exceeds the 5 MiB file-size limit.";

export interface ResolvedImage { bytes: Uint8Array<ArrayBuffer>; mimeType: string }

function mimeFromBytes(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, i) => bytes[i] === byte)) return "image/png";
  const gifHeader = String.fromCharCode(...bytes.subarray(0, 6));
  if (gifHeader === "GIF87a" || gifHeader === "GIF89a") return "image/gif";
  return undefined;
}

async function readImage(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Image URL did not return a successful response (HTTP ${response.status}). Use the final HTTPS URL.`);
  }
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
    await response.body?.cancel();
    throw new Error(SIZE_ERROR);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The image is empty.");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_IMAGE_BYTES) {
        await reader.cancel();
        throw new Error(SIZE_ERROR);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function resolveImage(
  { url, base64 }: { url?: string; base64?: string },
  request: (url: URL, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): Promise<ResolvedImage> {
  let bytes: Uint8Array<ArrayBuffer>;
  let declaredType: string | undefined;
  if (url) {
    let target: URL;
    try { target = new URL(url); }
    catch { throw new Error("imageUrl must be a valid URL."); }
    if (target.origin !== `https://${target.hostname}` || target.username || target.password) {
      throw new Error("imageUrl must be an HTTPS URL without embedded credentials or a custom port.");
    }
    const hostname = target.hostname.replace(/\.$/, "");
    if (!hostname.includes(".") || hostname.endsWith(".localhost") || hostname.endsWith(".local") ||
        hostname.endsWith(".internal") || hostname.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(hostname)) {
      throw new Error("imageUrl must use a public DNS hostname.");
    }
    const response = await request(target, {
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: IMAGE_TYPES },
    });
    declaredType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    bytes = await readImage(response);
  } else if (base64) {
    let data = base64.trim();
    const dataUrl = data.match(/^data:(image\/[^;,]+);base64,([\s\S]*)$/i);
    if (dataUrl) {
      declaredType = dataUrl[1].toLowerCase();
      data = dataUrl[2];
    }
    data = data.replace(/\s/g, "");
    if (Math.floor(data.replace(/=+$/, "").length * 3 / 4) > MAX_IMAGE_BYTES) throw new Error(SIZE_ERROR);
    let binary: string;
    try {
      binary = atob(data);
    } catch {
      throw new Error("imageBase64 is not valid base64 data.");
    }
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } else {
    throw new Error("Provide exactly one of imageUrl or imageBase64.");
  }
  if (!bytes.byteLength) throw new Error("The image is empty.");
  const mimeType = mimeFromBytes(bytes);
  if (!mimeType) throw new Error("Image content must be JPEG, PNG or GIF.");
  if (declaredType && declaredType !== "application/octet-stream" && declaredType !== mimeType) {
    throw new Error("Image declared type does not match its file signature.");
  }
  return { bytes, mimeType };
}
