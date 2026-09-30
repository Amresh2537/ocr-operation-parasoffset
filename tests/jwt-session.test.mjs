import test from "node:test";
import assert from "node:assert/strict";
import { createSessionJwt, verifySessionJwt, JWT_AUDIENCE, JWT_ISSUER } from "../src/lib/jwt-session.mjs";

const secret = "test-only-session-secret-with-more-than-32-characters";
const nowMs = Date.UTC(2026, 8, 30, 6, 30, 0);

test("creates and verifies a signed ERP session JWT", () => {
  const token = createSessionJwt({ userId: 42, phone: "919876543210" }, secret, { nowMs });
  const session = verifySessionJwt(token, secret, { nowMs: nowMs + 1000 });
  assert.equal(session.user.userId, "42");
  assert.equal(session.user.phone, "919876543210");
  assert.ok(session.sessionId);

  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  assert.equal(payload.iss, JWT_ISSUER);
  assert.equal(payload.aud, JWT_AUDIENCE);
  assert.equal("token" in payload, false, "the upstream ERP token must not be stored in the browser JWT");
});

test("rejects a JWT whose payload was changed", () => {
  const token = createSessionJwt({ userId: 42, phone: "919876543210" }, secret, { nowMs });
  const [header, payload, signature] = token.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  claims.sub = "999";
  const tampered = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
  assert.equal(verifySessionJwt(tampered, secret, { nowMs }), null);
});

test("rejects a JWT signed with another secret", () => {
  const token = createSessionJwt({ userId: 42, phone: "919876543210" }, secret, { nowMs });
  assert.equal(verifySessionJwt(token, "another-test-secret-with-more-than-32-characters", { nowMs }), null);
});

test("rejects an expired JWT", () => {
  const token = createSessionJwt({ userId: 42, phone: "919876543210" }, secret, { nowMs, maxAgeSeconds: 60 });
  assert.equal(verifySessionJwt(token, secret, { nowMs: nowMs + 120_000 }), null);
});

test("requires a sufficiently strong signing secret", () => {
  assert.throws(() => createSessionJwt({ userId: 42, phone: "919876543210" }, "short", { nowMs }), /at least 32/);
});
