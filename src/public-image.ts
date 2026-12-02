import { lookup } from "node:dns";
import { get } from "node:https";
import { BlockList } from "node:net";
import { Readable } from "node:stream";

const reserved = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) {
  reserved.addSubnet(address, prefix);
}
const globalIPv6 = new BlockList();
globalIPv6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) {
  reserved.addSubnet(address, prefix, "ipv6");
}

export function fetchPublicImage(url: URL, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = get(url, {
      agent: false,
      signal: init.signal ?? undefined,
      headers: Object.fromEntries(new Headers(init.headers)),
      // Validate the addresses the socket will actually use.
      lookup(hostname, options, callback) {
        lookup(hostname, { all: true }, (error, addresses) => {
          if (error) return callback(error, []);
          const publicAddresses = addresses.filter(({ address, family }) =>
            family === 4 ? !reserved.check(address) : globalIPv6.check(address, "ipv6") && !reserved.check(address, "ipv6"),
          );
          if (!publicAddresses.length) {
            return callback(new Error("imageUrl must resolve to a public network address."), []);
          }
          if (options.all) return callback(null, publicAddresses);
          const { address, family } = publicAddresses[0];
          return callback(null, address, family);
        });
      },
    }, (response) => {
      const code = response.statusCode ?? 502;
      const status = code >= 200 && code <= 599 ? code : 502;
      const headers = new Headers();
      for (let i = 0; i < response.rawHeaders.length; i += 2) {
        headers.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
      }
      if (status >= 300 || status === 204 || status === 205) {
        response.destroy();
        resolve(new Response(null, { status, headers }));
        return;
      }
      const body = Readable.toWeb(response, { strategy: { size: (chunk: Uint8Array) => chunk.byteLength } });
      resolve(new Response(body as ReadableStream<Uint8Array>, { status, headers }));
    });
    request.on("error", reject);
  });
}
