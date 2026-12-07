import assert from "node:assert/strict";
import { test } from "node:test";
import { ConversationTurnError, isTransportFailure } from "../src/conversation-run.ts";

test("network-level fetch failures are recognized as retryable transport failures", () => {
  assert.equal(isTransportFailure(new TypeError("Failed to fetch")), true);
  assert.equal(isTransportFailure(new TypeError("Network request failed")), true);
  assert.equal(isTransportFailure(new TypeError("Load failed")), true);
  assert.equal(
    isTransportFailure(
      new ConversationTurnError(new Error("REST run request failed: Failed to fetch")),
    ),
    true,
  );
});

test("server-reported errors are not treated as transport failures", () => {
  assert.equal(isTransportFailure(new Error("REST run request failed: 502 Bad Gateway")), false);
  assert.equal(
    isTransportFailure(
      new Error('REST run request failed: {"error":"Failed to initialize thread"}'),
    ),
    false,
  );
  assert.equal(isTransportFailure("boom"), false);
  assert.equal(isTransportFailure(undefined), false);
});
