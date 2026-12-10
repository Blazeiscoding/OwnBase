import { describe, expect, it } from "vitest";
import {
  b64url,
  encryptPush,
  fromB64url,
  makeVapidKeys,
  validVapidKeys,
  vapidAuthorization,
  vapidSigningInput,
  vapidVerifies,
} from "../src/push/webPush.js";

/**
 * RFC 8291 section 5 and Appendix A: the worked example, as the RFC prints
 * it (whitespace removed). These are the RFC's published example values,
 * nobody's real keys.
 */
const rfc8291 = {
  words: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  senderScalar: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  senderPoint:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIg" + "Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  receiverPoint:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcx" + "aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  /** The subscription's 16 bytes the RFC calls auth_secret. */
  shared16: "BTBZMqHH6r4Tts7J_aSIgg",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

/**
 * RFC 8292 section 2.4: the example token's claims, the signature it prints
 * and the public point ("k") that made it. No private value is published.
 */
const rfc8292 = {
  audience: "https://push.example.net",
  expires: 1453523768,
  subject: "mailto:push@example.com",
  signature:
    "i3CYb7t4xfxCDquptFOepC9GAu_HLGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA",
  point:
    "BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dR" + "uU_RCPCfA5aq9ojSwk5Y2EmClBPs",
};

describe("RFC 8291 message encryption", () => {
  it("produces the RFC's worked example byte for byte", () => {
    const body = encryptPush(
      fromB64url(rfc8291.words),
      { p256dh: rfc8291.receiverPoint, auth: rfc8291.shared16 },
      { salt: fromB64url(rfc8291.salt), senderPrivate: fromB64url(rfc8291.senderScalar) },
    );
    expect(b64url(body)).toBe(rfc8291.body);
    // The header names the sender's point, as the RFC prints it.
    expect(b64url(body.subarray(21, 86))).toBe(rfc8291.senderPoint);
    // The RFC's HTTP example says 145, but the body it prints is 144 bytes: 86 + 42 + 16.
    expect(body.length).toBe(144);
  });
});

describe("RFC 8292 VAPID", () => {
  it("encodes the RFC's claims to the bytes its signature covers", () => {
    const input = vapidSigningInput(rfc8292.audience, rfc8292.expires, rfc8292.subject);
    expect(vapidVerifies(input, rfc8292.signature, rfc8292.point)).toBe(true);
    // A claim changed by one second no longer matches what was signed.
    const other = vapidSigningInput(rfc8292.audience, rfc8292.expires + 1, rfc8292.subject);
    expect(vapidVerifies(other, rfc8292.signature, rfc8292.point)).toBe(false);
  });

  it("signs a token for the push service's origin that its key verifies", () => {
    const keys = makeVapidKeys();
    expect(validVapidKeys(keys)).toBe(true);
    expect(fromB64url(keys.publicKey)).toHaveLength(65);
    const now = 1_700_000_000_000;
    const header = vapidAuthorization(
      "https://fcm.googleapis.com/fcm/send/abc",
      keys,
      "https://chat.example.com",
      now,
    );
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!;
    expect(match).not.toBeNull();
    const [, head, claims, signature, k] = match;
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(fromB64url(claims!).toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: now / 1000 + 12 * 60 * 60,
      sub: "https://chat.example.com",
    });
    expect(vapidVerifies(`${head}.${claims}`, signature!, keys.publicKey)).toBe(true);
    expect(vapidVerifies(`${head}.${claims}`, signature!, makeVapidKeys().publicKey)).toBe(false);
  });
});
