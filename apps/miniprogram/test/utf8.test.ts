import assert from "node:assert/strict";
import { test } from "node:test";
import { createUtf8Decoder } from "../src/lib/utf8.ts";

const encoder = new TextEncoder();

function decodeInChunks(text: string, split: (bytes: Uint8Array) => Uint8Array[]) {
  const decoder = createUtf8Decoder();
  const bytes = encoder.encode(text);
  let out = decoder.push(new Uint8Array(0));
  for (const chunk of split(bytes)) out += decoder.push(chunk);
  out += decoder.flush();
  return out;
}

test("ascii and mixed content pass through unchanged", () => {
  const decoder = createUtf8Decoder();
  assert.equal(decoder.push(encoder.encode("hello, ")), "hello, ");
  assert.equal(decoder.push(encoder.encode("灵悟")), "灵悟");
  assert.equal(decoder.flush(), "");
});

test("multi-byte characters survive every single-byte boundary", () => {
  const sample = "灵悟行情：贵州茅台（600519）📈\n第二行";
  const bytes = encoder.encode(sample);
  const chunks = Array.from(bytes, (byte) => Uint8Array.of(byte));
  assert.equal(
    decodeInChunks(sample, () => chunks),
    sample,
  );
});

test("a code point split across two chunks is buffered until complete", () => {
  const decoder = createUtf8Decoder();
  assert.equal(decoder.push(Uint8Array.of(0xe7, 0x81)), "");
  assert.equal(decoder.push(Uint8Array.of(0xb5)), "灵");
  assert.equal(decoder.flush(), "");
});

test("an incomplete trailing sequence becomes a replacement character on flush", () => {
  const decoder = createUtf8Decoder();
  assert.equal(decoder.push(Uint8Array.of(0x41, 0xe4, 0xb8)), "A");
  assert.equal(decoder.flush(), "\ufffd");
  assert.equal(decoder.flush(), "");
});

test("invalid bytes are replaced instead of throwing", () => {
  const decoder = createUtf8Decoder();
  assert.equal(decoder.push(Uint8Array.of(0x41, 0xff, 0x42)), "A\ufffdB");
});

test("reset drops a pending partial character", () => {
  const decoder = createUtf8Decoder();
  assert.equal(decoder.push(Uint8Array.of(0xe7, 0x81)), "");
  decoder.reset();
  assert.equal(decoder.flush(), "");
  assert.equal(decoder.push(encoder.encode("悟")), "悟");
});
