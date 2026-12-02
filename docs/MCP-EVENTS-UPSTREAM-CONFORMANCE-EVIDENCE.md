# Upstream MCP Events discovery and poll evidence

This is a record of the unmerged Events scenarios in [modelcontextprotocol/conformance#521](https://github.com/modelcontextprotocol/conformance/pull/521). It is draft-suite evidence. It is not a released official certification, and it does not establish native push or webhook server support.

Raw checks for both host profiles: [mcp-events-upstream-discovery-poll.json](evidence/mcp-events-upstream-discovery-poll.json).

## Pins

| Source | Revision |
| --- | --- |
| Upstream suite | `modelcontextprotocol/conformance` pull request 521, head `94f080b82311be8e777692c71651f2315d43498e`, package `@modelcontextprotocol/conformance@0.2.0-alpha.12` |
| Official Events Beta | `modelcontextprotocol/ext-events` commit `c77b84395eff0ae32f53b0516c2214fe276ed050`, blob `276700c937537f57d16acb54dbd1c812770711f6` |
| Parent branch | `fix/mcp-events-beta-alignment-424` at `ee80fe00d47937ddc9e39fdd3f478643a7643fad` |
| EI provider and reference server | unchanged. SHA-256 `812b02fe31b6fb4228f1b4d254ac4061bf48a015aa8aef7aecd16f27abe7d3b7` (`src/mcpEvents/provider.ts`), `fa9ac2312a5ae702eac69c3a33c9bc7d3318e3c2bbb913b42d7912a7e0c0f62a` (`src/mcpEvents/server.ts`) |
| Host HTTP stack | `@modelcontextprotocol/server@2.0.0`, Node.js v22.23.4 |
| Run time | `2026-12-01T19:41:50Z` through `2026-12-01T19:41:55Z`, evidence git HEAD `502dea70cc2ab6f800a742ed5c81bb8f3e431c9c` |

The parent `ee80fe00` adds only `scripts/lib/postgres-event-store.mjs` and `test/postgres-shared-state.test.mjs` beyond `0000e0c`. Provider and reference-server hashes are unchanged. Discovery and poll were re-run after the host adapter stopped treating a nameless poll as `Mcp-Name` mismatch.

Of 134 declared requirement quotes, 112 are exact spans of the pinned Beta file. Forty YAML rows are excluded and have no check id. The other 22 quotes are SEP table rows flattened into one sentence, plus the code-allocation sentence. Beta says the extension "uses" the next five codes where the suite quote says the SEP "requests" them. The Beta error table still lists `-32602` and `-32023` through `-32027`. The suite was not edited.

## Fixture

`conformance/mcp-events-beta-http-fixture.mjs` is the host. `createMcpHandler` serves stateless `2026-07-28`, `server/discover`, `MCP-Protocol-Version`, `Mcp-Method`, and `subscriptions/listen`. `events/list` and `events/poll` go to `createMcpEventsProvider`. The poll callback calls `ExperimentalMcpEventsServer.poll`.

The occurrence store starts empty. The first `cursor: null` poll for `fixture.sample` returns that empty result and its cursor. Only after that cursor is taken does the host append four occurrences with later sequences: one timestamp a week old (`upstream-evt-stale`) and three live ones (`upstream-evt-1` through `upstream-evt-3`). Later polls of that cursor are answered by the reference server, including `maxEvents`, `hasMore`, and `truncated` when `maxAgeMs` skips the stale row. No non-poll descriptor is registered, because the provider rejects one. `events/stream`, `events/subscribe`, and `events/unsubscribe` are not registered.

Two profiles use the same provider:

| Profile | Host `Mcp-Name` adapter |
| --- | --- |
| `unshimmed` | Off. SDK 2.0.0 still ignores `Mcp-Name` on `events/*`. |
| `mcp-name-adapter` | On. Before the SDK sees the body, an undecodable `Mcp-Name`, or a missing or different `Mcp-Name` when `params.name` is a string, returns HTTP 400 and `-32020` for `events/poll`, `events/stream`, `events/subscribe`, and `events/unsubscribe`. A poll with no string `params.name` is left for EI, which answers `-32602`. `events/list` is unchanged. EI core is the same binary in both profiles. |

The suite's own `maxEvents: 1` probe sends `cursor: null`, so it still observes `returned: 0`. A separate localhost test polls the saved bootstrap cursor with `maxEvents: 1` and observes one event plus `hasMore: true`, and with `maxAgeMs: 300000` observes `truncated: true`, `upstream-evt-1`, and `hasMore: true`. That is `test/mcp-events-beta-http-fixture.test.mjs`.

## Commands

Run from the desired EI source checkout (a detached HEAD is sufficient). New reports record the immutable EI commit and tree; they no longer require the historical topic branch or a remote-tracking ref. The archived report retains its original `parentBase` field and original execution identity. Fresh scenario directories preserve older artifacts.

```sh
git clone --branch feat/events-conformance-suite --depth 1 \
  https://github.com/panyam/mcpconformance.git /tmp/mcp-conformance
git -C /tmp/mcp-conformance rev-parse HEAD
npm ci --prefix /tmp/mcp-conformance

git clone --filter=blob:none --sparse \
  https://github.com/modelcontextprotocol/ext-events.git /tmp/ext-events
git -C /tmp/ext-events sparse-checkout set specification/beta/events
git -C /tmp/ext-events checkout c77b84395eff0ae32f53b0516c2214fe276ed050

npm run build
MCP_CONFORMANCE_DIR=/tmp/mcp-conformance \
MCP_EVENTS_SPEC_DIR=/tmp/ext-events \
node scripts/evidence/mcp-events-upstream-discovery-poll.mjs \
  --scratch /tmp/mcp-events-suite-out \
  --out docs/evidence/mcp-events-upstream-discovery-poll.json
```

Each profile runs:

```sh
node dist/index.js server --url http://127.0.0.1:<port>/ \
  --scenario events-discovery --spec-version 2026-07-28 --force --timeout 60000
node dist/index.js server --url http://127.0.0.1:<port>/ \
  --scenario events-poll --spec-version 2026-07-28 --force --timeout 60000
```

`--force` only bypasses the suite's extension applicability skip. The wire stays `2026-07-28`. Scenarios not invoked: `events-push`, `events-webhook`, `events-webhook-delivery`.

## events-discovery

Both profiles: exit 0, passed 15/15, 0 failed, 0 warnings. `wire-schema-valid` checked 12 messages and found no violations. Skipped rows:

| Check | Reason |
| --- | --- |
| sep-3415-capability-empty-settings | Settings contain `listChanged`, so the empty-object case does not apply. |
| sep-3415-fallback-method-not-found | The extension is declared, so the undeclared-server fallback does not apply. |
| sep-3415-list-changed-notification | `listChanged` is false. No catalog-mutation control was added. |

`sep-3415-capability-list-changed-gated` passed because the SDK acknowledgement's `honored` set was `{}`. The SDK filter schema has no `eventsListChanged` field. That pass is not an Events-aware subscription implementation.

## events-poll, unshimmed

Exit 1. Passed 32/35, 3 failed, 3 warnings (4 of those unverified), plus 1 skipped. `wire-schema-valid`: 26 messages, 0 violations.

Occurrence rows passed on 4 delivered events. `sep-3415-truncated-returns-fresh-cursor` passed with cursor `mcp-events-v1:4`. `sep-3415-poll-max-events-cap` passed with `returned: 0, hasMore: false` because that probe uses `cursor: null`.

Rows that are not success:

| Check | Result | Evidence |
| --- | --- | --- |
| sep-3415-poll-next-poll-ms-ignored-when-has-more | WARNING unverified | The graded bootstrap response did not set `hasMore: true`. The suite reads that flag only from the null-cursor poll. |
| sep-3415-max-age-ms-sets-truncated | WARNING unverified | The suite always reports this row untestable. It does not read `truncated` from the response for this id. |
| sep-3415-replay-ceiling-sets-truncated | WARNING unverified | Same hardcoded untestable row. No separate replay ceiling was added. |
| sep-3415-truncated-false-when-no-replay | SKIPPED | `fixture.sample` returns a string cursor, so the no-replay rule does not apply. |
| sep-3415-poll-mode-unsupported | FAILURE unverified | Every registered type advertises `poll`. The provider rejects a descriptor that omits it. |
| sep-3415-mcp-name-missing-rejected | FAILURE | `events/poll` with no `Mcp-Name` returned HTTP 200 and a result. |
| sep-3415-mcp-name-mismatch-rejected | FAILURE | `Mcp-Name` naming another event returned HTTP 200 and a result. |

`sep-3415-poll-one-subscription-per-request` passed with `-32602` from the EI provider. `sep-3415-mcp-method-mismatch-rejected` passed with HTTP 400 and `-32020` from the SDK.

## events-poll, Mcp-Name adapter

Exit 1. Passed 34/35, 1 failed, 3 warnings (4 of those unverified), plus 1 skipped. Same discovery skips and the same occurrence and truncation successes. `wire-schema-valid`: 26 messages, 0 violations. `sep-3415-poll-one-subscription-per-request` stays `SUCCESS` with `-32602`.

| Check | Result | Evidence |
| --- | --- | --- |
| sep-3415-poll-next-poll-ms-ignored-when-has-more | WARNING unverified | Same null-cursor bootstrap limit as the unshimmed profile. |
| sep-3415-max-age-ms-sets-truncated | WARNING unverified | Suite hardcodes this row as untestable. |
| sep-3415-replay-ceiling-sets-truncated | WARNING unverified | Suite hardcodes this row as untestable. |
| sep-3415-truncated-false-when-no-replay | SKIPPED | String cursor, so the no-replay rule does not apply. |
| sep-3415-poll-mode-unsupported | FAILURE unverified | Same missing non-poll descriptor. |
| sep-3415-mcp-name-missing-rejected | SUCCESS | HTTP 400 and `-32020`. |
| sep-3415-mcp-name-mismatch-rejected | SUCCESS | HTTP 400 and `-32020`. |

The adapter does not change the provider. It rejects `Mcp-Name` only when `params.name` is a string, or when the header's base64 sentinel cannot be decoded. A poll that omits `name` has nothing for the header to mirror, so EI still answers `-32602`.

## What remains unproven

The suite cannot show `hasMore: true` or a non-zero `maxEvents` cap, because its cap probe uses `cursor: null` and its `hasMore` interaction row reads only that bootstrap response. The localhost test covers those provider results on the post-bootstrap cursor. The two truncation-cause rows stay unverified because the suite never grades them from a response. Push, webhook, and native `events/stream` were not run.
