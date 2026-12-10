import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublicIp as workerIsPublicIp } from "../apps/worker/src/network.ts";
import {
  assertPublicUrlLiteral,
  isPublicIp,
  type Resolver,
  validatePublicUrl,
} from "../packages/integrations/src/public-url.ts";

const blockedAddresses = [
  "0.0.0.0",
  "10.0.0.1",
  "100.64.0.1",
  "100.100.100.200",
  "127.0.0.1",
  "169.254.169.254",
  "172.16.0.1",
  "172.31.255.255",
  "192.0.0.1",
  "192.0.2.1",
  "192.168.1.1",
  "198.18.0.1",
  "224.0.0.1",
  "255.255.255.255",
  "::",
  "::1",
  "::ffff:127.0.0.1",
  "::ffff:169.254.169.254",
  "::ffff:7f00:1",
  "fc00::1",
  "fd00:ec2::254",
  "fe80::1",
  "ff02::1",
  "2001:db8::1",
  "2002:7f00:1::1",
];
const publicAddresses = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"];

test("isPublicIp blocks private, loopback, link-local, metadata and reserved ranges", () => {
  for (const address of blockedAddresses) assert.equal(isPublicIp(address), false, address);
  for (const address of publicAddresses) assert.equal(isPublicIp(address), true, address);
});

test("the browser worker's copy agrees with the shared validator", () => {
  for (const address of [...blockedAddresses, ...publicAddresses, "not-an-ip", "1.2.3"])
    assert.equal(workerIsPublicIp(address), isPublicIp(address), address);
});

const neverResolve: Resolver = async () => {
  throw new Error("DNS must not be used for literal hosts");
};

test("literal private hosts are rejected without DNS", async () => {
  for (const url of [
    "http://127.0.0.1:11434/v1",
    "https://169.254.169.254/latest/meta-data",
    "https://100.100.100.200/latest/meta-data",
    "https://[::1]/v1",
    "https://[fd00:ec2::254]/",
    "https://10.0.0.5/v1",
    "https://192.168.1.10/v1",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://127.1/",
    "https://localhost/v1",
    "https://localhost./v1",
    "https://metadata.google.internal/computeMetadata/v1",
    "https://printer.local/",
    "https://user:secret@example.com/v1",
    "file:///etc/passwd",
    "ftp://example.com/",
  ]) {
    assert.throws(() => assertPublicUrlLiteral(url), { code: "BLOCKED_URL" }, url);
    await assert.rejects(
      validatePublicUrl(url, { resolve: neverResolve }),
      { code: "BLOCKED_URL" },
      url,
    );
  }
});

test("hostnames that resolve to any private address are rejected", async () => {
  for (const answers of [
    [{ address: "127.0.0.1", family: 4 }],
    [{ address: "169.254.169.254", family: 4 }],
    [
      { address: "93.184.216.34", family: 4 },
      { address: "10.1.2.3", family: 4 },
    ],
    [{ address: "::1", family: 6 }],
    [],
  ]) {
    await assert.rejects(
      validatePublicUrl("https://rebind.example.com/v1", { resolve: async () => answers }),
      { code: "BLOCKED_URL" },
      JSON.stringify(answers),
    );
  }
});

test("public hostnames pass and DNS failures are reported separately", async () => {
  const result = await validatePublicUrl("https://api.example.com:8443/v1", {
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
  });
  assert.equal(result.url.host, "api.example.com:8443");
  assert.deepEqual(result.addresses, [{ address: "93.184.216.34", family: 4 }]);
  await assert.rejects(
    validatePublicUrl("https://api.example.com/v1", {
      resolve: async () => {
        throw new Error("ENOTFOUND");
      },
    }),
    { code: "DNS_UNAVAILABLE" },
  );
});

test("protocol and port restrictions are configurable", async () => {
  const resolve: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];
  await assert.rejects(
    validatePublicUrl("http://api.example.com/", { protocols: ["https:"], resolve }),
    { code: "BLOCKED_URL" },
  );
  await assert.rejects(
    validatePublicUrl("https://api.example.com:22/", { ports: ["443"], resolve }),
    { code: "BLOCKED_URL" },
  );
});

test("allowPrivate is an explicit opt-in that keeps protocol and credential checks", async () => {
  const local = await validatePublicUrl("http://127.0.0.1:11434/v1", {
    allowPrivate: true,
    resolve: neverResolve,
  });
  assert.equal(local.url.port, "11434");
  assert.throws(
    () => assertPublicUrlLiteral("https://user:pw@localhost/", { allowPrivate: true }),
    { code: "BLOCKED_URL" },
  );
  assert.throws(() => assertPublicUrlLiteral("file:///etc/passwd", { allowPrivate: true }), {
    code: "BLOCKED_URL",
  });
});
