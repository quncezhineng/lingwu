import assert from "node:assert/strict";
import test from "node:test";
import { estimateTokens } from "../apps/server/src/engine/token-estimate.ts";

test("empty text costs nothing", () => {
  assert.equal(estimateTokens(""), 0);
});

test("CJK characters count as one token each", () => {
  assert.equal(estimateTokens("高股息"), 3);
});

test("four non-CJK characters round up to one token", () => {
  assert.equal(estimateTokens("abcd"), 1);
});

test("CJK and non-CJK are summed before rounding", () => {
  assert.equal(estimateTokens("股息abcdefgh"), 4);
});

test("full-width punctuation counts as CJK", () => {
  assert.equal(estimateTokens("，。！"), 3);
});
