import { test } from "node:test";
import assert from "node:assert/strict";

// No key BEFORE importing the module (the key is read at module load).
delete process.env.CONFIG_ENCRYPTION_KEY;
const { encryptSecret, decryptSecret, isEncryptionEnabled, CredentialEncryptionUnavailable } = await import(
  "./configCrypto.js"
);

test("with the key unset, encryption is reported off", () => {
  assert.equal(isEncryptionEnabled(), false);
});

test("with the key unset, storing a credential is refused, never returned as plaintext", () => {
  const secret = "ghp_" + "x".repeat(36);
  assert.throws(() => encryptSecret(secret), CredentialEncryptionUnavailable);
  // The refusal never carries the value.
  try {
    encryptSecret(secret);
  } catch (err) {
    assert.ok(!String((err as Error).message).includes(secret));
  }
});

test("an empty value and an already-encrypted value pass through", () => {
  assert.equal(encryptSecret(""), "");
  assert.equal(encryptSecret("enc:v1:abc"), "enc:v1:abc");
});

test("legacy plaintext rows still read; encrypted ones read as unset", () => {
  assert.equal(decryptSecret("plain-legacy"), "plain-legacy");
  assert.equal(decryptSecret("enc:v1:abc"), "");
});
