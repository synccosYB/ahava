/**
 * Phone normalization + the email-vs-text routing for employee notifications.
 * The routing (channelFor) is what decides who gets an email vs a text; the
 * actual send is a no-op here because no provider is configured in tests.
 *
 * Run: `npx tsx server/services/__tests__/notify.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizePhone, getSmsServiceStatus } from "../sms";
import { channelFor, notifyEmployee } from "../notify";

test("normalizePhone: formats US numbers to E.164, rejects junk", () => {
  assert.equal(normalizePhone("(555) 123-4567"), "+15551234567");
  assert.equal(normalizePhone("555.123.4567"), "+15551234567");
  assert.equal(normalizePhone("15551234567"), "+15551234567");
  assert.equal(normalizePhone("+44 20 7946 0958"), "+442079460958");
  assert.equal(normalizePhone("123"), null);
  assert.equal(normalizePhone(""), null);
  assert.equal(normalizePhone(null), null);
  assert.equal(normalizePhone(undefined), null);
});

test("getSmsServiceStatus reports not-configured without Twilio env", () => {
  const prev = { ...process.env };
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_FROM_NUMBER;
  try {
    const s = getSmsServiceStatus();
    assert.equal(s.configured, false);
    assert.equal(s.provider, "twilio");
    assert.match(s.reason ?? "", /TWILIO_ACCOUNT_SID/);
  } finally {
    Object.assign(process.env, prev);
  }
});

test("channelFor: email wins, else phone, else none", () => {
  assert.equal(channelFor({ email: "a@b.com", phone: "5551234567" }), "email");
  assert.equal(channelFor({ email: "a@b.com", phone: null }), "email");
  assert.equal(channelFor({ email: null, phone: "(555) 123-4567" }), "sms");
  assert.equal(channelFor({ email: "   ", phone: "5551234567" }), "sms");
  assert.equal(channelFor({ email: null, phone: "123" }), "none"); // unusable phone
  assert.equal(channelFor({ email: null, phone: null }), "none");
});

test("notifyEmployee routes to the right channel (send no-ops unconfigured)", async () => {
  const prev = { ...process.env };
  delete process.env.RESEND_API_KEY;
  delete process.env.TWILIO_ACCOUNT_SID;
  try {
    const emailR = await notifyEmployee(
      { email: "e@x.com", phone: null, firstName: "E", lastName: "X" },
      { subject: "s", text: "t" },
    );
    assert.equal(emailR.channel, "email", "has email → email channel");

    const smsR = await notifyEmployee(
      { email: null, phone: "555-123-4567", firstName: "S", lastName: "Y" },
      { subject: "s", text: "t" },
    );
    assert.equal(smsR.channel, "sms", "no email, has phone → sms channel");

    const noneR = await notifyEmployee(
      { email: null, phone: null, firstName: "N", lastName: "Z" },
      { subject: "s", text: "t" },
    );
    assert.equal(noneR.channel, "none");
    assert.equal(noneR.ok, false);
  } finally {
    Object.assign(process.env, prev);
  }
});
