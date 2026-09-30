import test from "node:test";
import assert from "node:assert/strict";
import { erpAuthFailureMessage } from "../src/lib/auth-errors.mjs";

test("explains an unregistered ERP WhatsApp number", () => {
  assert.match(erpAuthFailureMessage("send-otp", 404, { error: "User not found" }), /not registered in Paras ERP/i);
});

test("distinguishes inactive access from a missing user", () => {
  assert.match(erpAuthFailureMessage("send-otp", 403, {}), /inactive or is not allowed/i);
});

test("explains an incorrect or expired OTP", () => {
  assert.match(erpAuthFailureMessage("verify-otp", 401, {}), /incorrect or has expired/i);
});

test("includes a safe retry delay for rate limits", () => {
  assert.match(erpAuthFailureMessage("verify-otp", 429, { retryAfter: 120 }), /120 seconds/i);
});

test("does not describe a service-key failure as a wrong OTP", () => {
  const message = erpAuthFailureMessage("send-otp", 401, {});
  assert.match(message, /application's credentials/i);
  assert.doesNotMatch(message, /incorrect OTP/i);
});

