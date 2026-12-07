# Inherited crypto and transport — selected dependency evidence

Source baseline: `dce51137a9288870c0f234b08dc41b051a6da6c9`. Published 1.1.0 source:
`97b6512205367b027e418f20b73e77c802fd0816`.

EI directly depends on `@modelcontextprotocol/server 2.0.0`, `pg 8.16.3`
and zod. The locked MCP core 2.0.0 is shared with the development-only
MCP client 2.0.0; jose 6.2.12 and pkce-challenge 5.0.1 are development
client dependencies, not EI-owned OAuth/JWT implementations. Host-provided
connections and actual authorization policy remain host/provider-owned.
The reviewed JOSE experiment (#469) is not a shipping JOSE contract.
The exact upstream MCP SDK tag could not be resolved using v2.0.0 or
2.0.0; do not substitute a newer upstream branch for installed-package
evidence.

## PostgreSQL driver source boundary

Reviewed upstream node-postgres tag pg@8.16.3, immutable commit
[`8f8e731`](https://github.com/brianc/node-postgres/tree/8f8e7315e8f7c1bb01e98fdb41c8c92585510782/packages/pg/lib):

| Exact upstream file | Observed responsibility |
| --- | --- |
| `connection-parameters.js` (blob a7b941c10c10a410987f9c36d132fbb6df1c6733) | Resolves PGSSLMODE and SSL configuration; configuration may explicitly disable certificate validation. |
| `connection.js` | PostgreSQL SSLRequest response and TLS options, explicit refusal when server declines SSL; server name handling. |
| `stream.js` (edc3018332d999139e6b6573230e8c0553650bc0) | Delegates to Node tls.connect. |
| `client.js` (8b44961d4e73fc49911cfe591fd2a440c8f5fd79) | Dispatches legacy MD5 or SASL based on server request; channel binding opt-in. |
| `crypto/sasl.js` (47b77610c084fe68cfa7eb2a67a70f4a77ae3ae1) | SCRAM-SHA-256 and SCRAM-SHA-256-PLUS mechanism selection, native random nonce, HMAC/SHA-256 proofs and server-signature verification. |
| `crypto/utils-webcrypto.js` (65aa4a182d322b1f8b00a313d10970306694d4dd) | Node/WebCrypto random bytes, digest, HMAC and PBKDF2; inherited legacy MD5 compatibility path. |

The #471 isolated fixture proves the configured TLS/SCRAM policy and
rejects incorrect CA, hostname, plaintext and password. It does NOT prove
SCRAM-PLUS/channel binding, a production pool's SSL configuration,
the negotiated key exchange, or PQ TLS. EI accepts a caller-owned pool;
the host must explicitly require validated TLS and suitable authentication
for its environment. Do not silently rewrite connection parameters or
claim that the default driver configuration ensures production security.

## Installed-package evidence

The new test inventories ten selected lockfile dependencies after npm ci,
with exact package names/versions, dev/optional flags, lock integrity,
candidate source-file paths and SHA-256 digests of those bytes. It does
not execute scanned code, log source text, read deployment configuration
or infer that lexical candidates are reached in production. It is not a
full transitive semantic audit or an independent re-verification of npm
tarballs. Changed versions invalidate these version-specific notes;
review against new actual source before release.

## Compatibility boundary

A Git comparison from published 1.1.0 to the source baseline shows no
changes in src/ and no changes in the wake MAC, GitHub HMAC,
canonical digest helper, composite identity or PostgreSQL storage
implementation. Under scripts/lib the changed files are the private
signature suite abstraction, the two legacy archive witness callers
and the private offline reset reconciliation experiment. Existing v1
wire bytes, legacy hash chains and public package identity are retained.
The earlier native and independent tests cover the witness refactor;
no hash-chain migration is proposed or authorized. Before any such
migration, require explicit versioned compatibility and migration proof.
