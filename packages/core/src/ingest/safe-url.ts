// Link checks before yt-dlp, fetch or ffmpeg read a link.
// A link from an agent or a web page must not make this computer read its own network:
// loopback, link-local, private (RFC 1918), CGNAT, ULA, 0.0.0.0 and the cloud metadata hosts.
// EDITIN_LIVE_ALLOW_PRIVATE_LINKS=1 turns the check off (for a stream on your own network).

import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

/** An error for a link that points at this computer or at a private network. */
export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

/** Host names that give cloud metadata or this computer. */
const BLOCKED_NAMES = new Set(["localhost", "metadata", "metadata.google.internal", "metadata.goog", "instance-data", "instance-data.ec2.internal"]);

/** The 4 numbers of an IPv4 address, or null. */
function v4Parts(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

function blockedV4([a, b, c]: number[]): boolean {
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10/8
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local and the metadata address
    (a === 172 && b! >= 16 && b! <= 31) || // 172.16/12
    (a === 192 && b === 168) || // 192.168/16
    (a === 100 && b! >= 64 && b! <= 127) || // CGNAT 100.64/10
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0/24 (IETF) and TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // 198.18/15 (benchmark)
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a! >= 224 // multicast, 240/4 and 255.255.255.255
  );
}

/** The 8 words of an IPv6 address, or null. */
function v6Words(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  // An IPv4 address at the end ("::ffff:1.2.3.4") becomes 2 words.
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (tail) {
    const p = v4Parts(tail[1]!);
    if (!p) return null;
    text = text.slice(0, -tail[1]!.length) + `${((p[0]! << 8) | p[1]!).toString(16)}:${((p[2]! << 8) | p[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const words = [...head, ...Array<string>(fill).fill("0"), ...rest].map((w) => (/^[0-9a-f]{1,4}$/.test(w) ? parseInt(w, 16) : NaN));
  return words.length === 8 && words.every((w) => !Number.isNaN(w)) ? words : null;
}

function blockedV6(w: number[]): boolean {
  const v4 = (hi: number, lo: number) => blockedV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  const zero = (from: number, to: number) => w.slice(from, to).every((x) => x === 0);
  if (zero(0, 8)) return true; // ::
  if (zero(0, 7) && w[7] === 1) return true; // ::1
  if (zero(0, 5) && w[5] === 0xffff) return v4(w[6]!, w[7]!); // ::ffff:a.b.c.d
  if (zero(0, 4) && w[4] === 0xffff && w[5] === 0) return v4(w[6]!, w[7]!); // SIIT ::ffff:0:a.b.c.d
  if (zero(0, 6)) return v4(w[6]!, w[7]!); // ::a.b.c.d
  if (w[0] === 0x64 && w[1] === 0xff9b && zero(2, 6)) return v4(w[6]!, w[7]!); // NAT64
  if (w[0] === 0x64 && w[1] === 0xff9b && w[2] === 1) {
    // Local NAT64 64:ff9b:1::/48. The IPv4 address can be in bits 48-87 (RFC 6052) or in the last
    // 32 bits. Check both places.
    const rfc6052 = blockedV4([w[3]! >> 8, w[3]! & 255, w[4]! & 255, w[5]! >> 8]);
    return rfc6052 || v4(w[6]!, w[7]!);
  }
  if (w[0] === 0x2002) return v4(w[1]!, w[2]!); // 6to4
  const first = w[0]!;
  return (
    (first & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (first & 0xffc0) === 0xfec0 || // old site-local fec0::/10
    (first & 0xfe00) === 0xfc00 || // ULA fc00::/7 (also the AWS metadata fd00:ec2::254)
    (first & 0xff00) === 0xff00 // multicast
  );
}

/** True for an IP address that is on this computer or a private network. False for a public one. */
export function isBlockedAddress(ip: string): boolean {
  const v4 = v4Parts(ip);
  if (v4) return blockedV4(v4);
  const v6 = v6Words(ip);
  // An address that we cannot read is not safe.
  return v6 ? blockedV6(v6) : true;
}

export type CheckUrlOptions = {
  /** For tests: the DNS lookup. */
  lookup?: (host: string) => Promise<string[]>;
  env?: Record<string, string | undefined>;
};

const dnsLookup = async (host: string) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * Checks a link before a tool reads it: http or https, and a host that resolves only to public
 * addresses. Returns the parsed URL. Throws UnsafeUrlError.
 */
export async function checkUrl(link: string, opts: CheckUrlOptions = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw new UnsafeUrlError(`This is not a link: "${link}".`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new UnsafeUrlError(`Only http and https links are allowed, not ${url.protocol}`);
  if ((opts.env ?? process.env).EDITIN_LIVE_ALLOW_PRIVATE_LINKS === "1") return url;
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const refuse = () => new UnsafeUrlError(`The link ${url.host} points at this computer or a private network. editin-live does not read it.`);
  if (!host || BLOCKED_NAMES.has(host) || host.endsWith(".localhost")) throw refuse();
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw refuse();
    return url;
  }
  let addresses: string[];
  try {
    addresses = await (opts.lookup ?? dnsLookup)(host);
  } catch {
    throw new UnsafeUrlError(`Could not find the host ${host}. Check the link.`);
  }
  if (!addresses.length || addresses.some(isBlockedAddress)) throw refuse();
  return url;
}

export type GuardCheck = {
  /** True when a connection to this address and port is not allowed. Default: isBlockedAddress. */
  blocked?: (address: string, port: number) => boolean;
  /** For tests: the DNS lookup. */
  lookup?: (host: string) => Promise<string[]>;
  env?: Record<string, string | undefined>;
};

/**
 * Resolves a host and gives the address to connect to. Throws UnsafeUrlError when one of its
 * addresses is private. The caller must connect to this address and not resolve the name again,
 * so a DNS rebinding answer cannot change the address after the check.
 */
export async function guardedAddress(host: string, port: number, opts: GuardCheck = {}): Promise<{ address: string; family: 4 | 6 }> {
  const name = host.replace(/^\[|\]$/g, "");
  const blocked = opts.blocked ?? ((a: string) => isBlockedAddress(a));
  const allowAll = (opts.env ?? process.env).EDITIN_LIVE_ALLOW_PRIVATE_LINKS === "1";
  let addresses: string[];
  if (isIP(name)) addresses = [name];
  else {
    try {
      addresses = await (opts.lookup ?? dnsLookup)(name);
    } catch {
      throw new UnsafeUrlError(`Could not find the host ${name}.`);
    }
  }
  if (!addresses.length) throw new UnsafeUrlError(`Could not find the host ${name}.`);
  if (!allowAll && addresses.some((a) => blocked(a, port))) throw new UnsafeUrlError(`The host ${name} is on this computer or a private network. editin-live does not read it.`);
  const address = addresses[0]!;
  return { address, family: isIP(address) === 6 ? 6 : 4 };
}

/** The most bytes that safeFetch reads (a playlist is small). */
const MAX_FETCH_BYTES = 10_000_000;

/** One GET to the address that guardedAddress checked. Node does not resolve the name again. */
async function pinnedGet(url: URL, init: { headers?: Record<string, string>; signal?: AbortSignal | null }, opts: GuardCheck): Promise<Response> {
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const pinned = await guardedAddress(url.hostname, port, opts);
  const lookup: LookupFunction = (_host, options, callback) => {
    if (options.all) (callback as (e: null, list: { address: string; family: number }[]) => void)(null, [pinned]);
    else callback(null, pinned.address, pinned.family);
  };
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<Response>((done, fail) => {
    const req = send(url, { method: "GET", headers: init.headers, signal: init.signal ?? undefined, lookup }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (b: Buffer) => {
        size += b.length;
        if (size > MAX_FETCH_BYTES) req.destroy(new Error("The answer is too large."));
        else chunks.push(b);
      });
      res.on("error", fail);
      res.on("end", () => {
        const status = res.statusCode ?? 502;
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
        const empty = status === 204 || status === 304 || status < 200;
        done(new Response(empty ? null : Buffer.concat(chunks), { status: status < 200 ? 502 : status, headers }));
      });
    });
    req.on("error", fail);
    req.end();
  });
}

/**
 * GET for a link that a site gave (an HLS playlist). Each redirect gets the same check as the first
 * link, and each connection goes to the address that was checked.
 */
export async function safeFetch(link: string, init: { headers?: Record<string, string>; signal?: AbortSignal | null } = {}, opts: CheckUrlOptions & GuardCheck & { fetch?: typeof fetch } = {}): Promise<Response> {
  let at = link;
  for (let hop = 0; hop <= 5; hop++) {
    const url = await checkUrl(at, opts);
    const res = opts.fetch ? await opts.fetch(at, { ...init, redirect: "manual" }) : await pinnedGet(url, init, opts);
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!next) return res;
    at = new URL(next, at).toString();
  }
  throw new UnsafeUrlError("The link redirects too many times.");
}

/** The ffmpeg input option that limits the protocols of a network stream (no file:, no pipe:). Use ffmpegNetArgs, which adds the guard proxy. */
export const FFMPEG_NET_PROTOCOLS = ["-protocol_whitelist", "https,http,tls,tcp,hls,crypto,httpproxy"];

/** The ffmpeg input option for a local file: a local .m3u8 or ffconcat file cannot open other links. */
export const FFMPEG_FILE_PROTOCOLS = ["-protocol_whitelist", "file,pipe"];
