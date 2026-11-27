import { describe, expect, it } from "vitest";
import { checkUrl, isBlockedAddress, safeFetch, UnsafeUrlError } from "./safe-url.js";

const env = {};
const resolveTo = (...addresses: string[]) => ({ env, lookup: async () => addresses });

describe("isBlockedAddress", () => {
  it("blocks loopback, private, link-local, CGNAT, ULA and 0.0.0.0", () => {
    for (const ip of ["127.0.0.1", "127.8.9.10", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.255", "0.0.0.0", "224.0.0.1", "::", "::1", "fe80::1", "fc00::1", "fd00:ec2::254", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::a9fe:a9fe", "2002:a00:1::",
      "198.18.0.1", "198.19.255.255", "192.0.0.8", "192.0.2.1", "198.51.100.7", "203.0.113.9", "240.0.0.1", "255.255.255.255",
      "::ffff:0:7f00:1", "::ffff:0:a9fe:a9fe", "64:ff9b:1::7f00:1", "64:ff9b:1:7f00:1::", "64:ff9b:1:a9fe:a9:fe00::"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });

  it("allows public addresses", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "169.255.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "198.20.0.1", "192.0.3.1", "203.0.114.1", "::ffff:0:808:808", "64:ff9b:1:808:8:800:808:808"]) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });

  it("blocks an address that it cannot read", () => {
    expect(isBlockedAddress("not-an-ip")).toBe(true);
  });
});

describe("checkUrl", () => {
  it("accepts a public link", async () => {
    const url = await checkUrl("https://www.youtube.com/watch?v=abc", resolveTo("142.250.1.1"));
    expect(url.hostname).toBe("www.youtube.com");
  });

  it("refuses other schemes", async () => {
    await expect(checkUrl("file:///etc/passwd", resolveTo("8.8.8.8"))).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(checkUrl("ftp://example.com/x", resolveTo("8.8.8.8"))).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("refuses IP literals and names of this computer and the metadata hosts", async () => {
    for (const link of ["http://127.0.0.1:8080/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://[::ffff:127.0.0.1]/", "http://localhost/", "http://a.localhost/", "http://metadata.google.internal/", "http://0.0.0.0/", "http://2130706433/"]) {
      await expect(checkUrl(link, resolveTo("8.8.8.8")), link).rejects.toBeInstanceOf(UnsafeUrlError);
    }
  });

  it("refuses a name that resolves to a private address", async () => {
    await expect(checkUrl("https://evil.example/", resolveTo("8.8.8.8", "10.0.0.5"))).rejects.toThrow(/private network/);
  });

  it("refuses a name that does not resolve", async () => {
    await expect(checkUrl("https://nothing.example/", { env, lookup: async () => { throw new Error("ENOTFOUND"); } })).rejects.toThrow(/Could not find the host/);
  });

  it("lets EDITIN_LIVE_ALLOW_PRIVATE_LINKS=1 turn the check off", async () => {
    await expect(checkUrl("http://192.168.1.5/live.m3u8", { env: { EDITIN_LIVE_ALLOW_PRIVATE_LINKS: "1" } })).resolves.toBeInstanceOf(URL);
  });
});

describe("safeFetch", () => {
  it("checks each redirect", async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } });
    }) as unknown as typeof fetch;
    await expect(safeFetch("https://cdn.example/a.m3u8", {}, { ...resolveTo("8.8.8.8"), fetch: fake })).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(calls).toEqual(["https://cdn.example/a.m3u8"]);
  });

  it("returns the answer of a public link", async () => {
    const fake = (async () => new Response("#EXTM3U", { status: 200 })) as unknown as typeof fetch;
    const res = await safeFetch("https://cdn.example/a.m3u8", {}, { ...resolveTo("8.8.8.8"), fetch: fake });
    expect(await res.text()).toBe("#EXTM3U");
  });
});
