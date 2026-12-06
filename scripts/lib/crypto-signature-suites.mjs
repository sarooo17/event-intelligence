import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

// Internal suite registry. Selection is by trusted, version-specific callers,
// NEVER by event payload, arbitrary OpenSSL name or a key's inferred type.
// Domain separation, canonicalization, key custody and trust policy remain
// at the protocol boundary. No new public SDK surface.
const ED25519 = Object.freeze({
  id: 'Ed25519',
  signatureBytes: 64,
  parsePrivateKey(pem, typeError = 'Expected Ed25519 private key') {
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== 'ed25519') throw new TypeError(typeError);
    return key;
  },
  parsePublicKey(pem) {
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519') throw new TypeError('Expected Ed25519 public key');
    return key;
  },
  sign(message, key) {
    if (!Buffer.isBuffer(message) || key?.type !== 'private' ||
        key.asymmetricKeyType !== 'ed25519') throw new TypeError('Invalid Ed25519 signing input');
    const signature = sign(null, message, key);
    if (signature.length !== 64) throw new Error('Invalid Ed25519 signature size');
    return signature;
  },
  verify(message, key, signature) {
    if (!Buffer.isBuffer(message) || key?.type !== 'public' ||
        key.asymmetricKeyType !== 'ed25519' || !Buffer.isBuffer(signature) ||
        signature.length !== 64) return false;
    return verify(null, message, key, signature);
  },
});

// Deliberately closed; do not expose mutable registration or generic
// "try every algorithm". More suites require reviewed protocol and policy.
export function getSignatureSuite(id) {
  if (id === ED25519.id) return ED25519;
  throw new TypeError('Unsupported signature suite');
}
