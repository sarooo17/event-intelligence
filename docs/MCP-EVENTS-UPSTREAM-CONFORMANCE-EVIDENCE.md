# Upstream MCP Events discovery and poll evidence

This is a record of one run of the unmerged Events scenarios in [modelcontextprotocol/conformance#521](https://github.com/modelcontextprotocol/conformance/pull/521). It is draft-suite evidence. It is not a released official certification, and it does not establish native push or webhook server support.

Raw checks: [mcp-events-upstream-discovery-poll.json](evidence/mcp-events-upstream-discovery-poll.json).

## Pins

| Source | Revision |
| --- | --- |
| Upstream suite | `modelcontextprotocol/conformance` pull request 521, head `94f080b82311be8e777692c71651f2315d43498e`, package `@modelcontextprotocol/conformance@0.2.0-alpha.12` |
| Official Events Beta | `modelcontextprotocol/ext-events` commit `c77b84395eff0ae32f53b0516c2214fe276ed050`, blob `276700c937537f57d16acb54dbd1c812770711f6` (`specification/beta/events/events.mdx`) |
| EI provider and reference server | unchanged from baseline `5d7fa9e6a512e14190c11560b65624beb2869117`. SHA-256 `812b02fe31b6fb4228f1b4d254ac4061bf48a015aa8aef7aecd16f27abe7d3b7` (`src/mcpEvents/provider.ts`), `fa9ac2312a5ae702eac69c3a33c9bc7d3318e3c2bbb913b42d7912a7e0c0f62a` (`src/mcpEvents/server.ts`) |
| Host HTTP stack | `@modelcontextprotocol/server@2.0.0`, Node.js v22.23.4 |
| Run time | `2026-12-01T17:22:51Z` through `2026-12-01T17:22:58Z` |

## Applicability of the draft suite to the pinned Beta text

Of 134 declared requirement quotes, 112 occur as exact spans in the pinned Beta file. Forty further YAML rows are excluded and have no check id. The 22 quotes that are not exact spans are SEP table rows flattened into one sentence, or the code-allocation sentence. The Beta file keeps the same error-code, `EventOccurrence`, and poll-`truncated` cells in markdown tables. One wording difference is real: the suite quote says the SEP "requests the next five codes", and the Beta sentence says "This extension uses the next five codes". The Beta error table still lists `-32602` and `-32023` through `-32027`. The suite was not edited to match that sentence.

Discovery and poll rules that are prose in the Beta file, including extension negotiation, `events/list`, `resultType: "complete"`, absent cursor equals null, `maxAgeMs`, and `Mcp-Name`, matched as exact spans. Push, webhook, and webhook-delivery scenarios were not executed, so their rows were not re-scored.

## What was run

The host is `conformance/mcp-events-beta-http-fixture.mjs`. It binds `127.0.0.1` and serves MCP with `createMcpHandler` from the SDK (`legacy: 'reject'`, stateless `2026-07-28`, `server/discover`, `MCP-Protocol-Version`, `Mcp-Method`, `subscriptions/listen`). `events/list` and `events/poll` are dispatched to `createMcpEventsProvider`. The provider's poll callback calls `ExperimentalMcpEventsServer.poll` on an empty occurrence log. The catalog is `fixture.sample` and `fixture.other`, both `delivery: ['poll']`, with provider `listPageSize: 1`. No occurrence is appended during the run. The fixture does not register `events/stream`, `events/subscribe`, or `events/unsubscribe`, and it does not add an Events-only `Mcp-Name` rejector. SDK 2.0.0 applies `Mcp-Name` only to `tools/call`, `prompts/get`, and `resources/read`.

`--spec-version 2026-07-28` is passed with `--force` because this suite's `matchesSpecVersion` returns false for every `{ extensionId }` scenario, including at `2026-07-28`. `--force` only skips that applicability gate. The runner still speaks the `2026-07-28` stateless wire. Omitting the flag would infer the same wire; the flag is present so the protocol revision is visible in the command.

Scenarios not invoked: `events-push`, `events-webhook`, `events-webhook-delivery`.

## Commands

```sh
git clone --branch feat/events-conformance-suite --depth 1 \
  https://github.com/panyam/mcpconformance.git /tmp/mcp-conformance
git -C /tmp/mcp-conformance rev-parse HEAD
# 94f080b82311be8e777692c71651f2315d43498e
npm ci --prefix /tmp/mcp-conformance

git clone --filter=blob:none --sparse \
  https://github.com/modelcontextprotocol/ext-events.git /tmp/ext-events
git -C /tmp/ext-events sparse-checkout set specification/beta/events
git -C /tmp/ext-events checkout c77b84395eff0ae32f53b0516c2214fe276ed050
git -C /tmp/ext-events rev-parse HEAD:specification/beta/events/events.mdx
# 276700c937537f57d16acb54dbd1c812770711f6

npm run build
MCP_CONFORMANCE_DIR=/tmp/mcp-conformance \
MCP_EVENTS_SPEC_DIR=/tmp/ext-events \
node scripts/evidence/mcp-events-upstream-discovery-poll.mjs \
  --scratch /tmp/mcp-events-suite-out \
  --out docs/evidence/mcp-events-upstream-discovery-poll.json
```

The script starts the fixture and runs, from the suite directory:

```sh
node dist/index.js server --url http://127.0.0.1:<port>/ \
  --scenario events-discovery --spec-version 2026-07-28 --force --timeout 60000
node dist/index.js server --url http://127.0.0.1:<port>/ \
  --scenario events-poll --spec-version 2026-07-28 --force --timeout 60000
```

No credentials are used. Nothing is published, deployed, or written to the upstream repositories.

## Results

Suite tallies count `SUCCESS` and `FAILURE` in the denominator. `SKIPPED` is outside that denominator. A row marked unverified is a suite `FAILURE` or `WARNING` whose prerequisite was missing (`details.untestable` or a "Not testable:" message). The suite counts those as failed or warned on purpose. They are not observed violations of a rule the server broke.

### events-discovery

Exit code 0. Suite tally: passed 15/15, 0 failed, 0 warnings. Three additional rows are `SKIPPED`.

| Check | Result | Owner | Note |
| --- | --- | --- | --- |
| sep-3415-capability-events-object | SUCCESS | SDK discover, value from EI `MCP_EVENTS_CAPABILITY` | Extension object advertised |
| sep-3415-capability-list-changed-flag | SUCCESS | EI capability `{ listChanged: false }` | Boolean flag |
| sep-3415-capability-empty-settings | SKIPPED | EI | Settings contain `listChanged`, so the empty-object case does not apply |
| sep-3415-fallback-method-not-found | SKIPPED | EI | Extension is declared, so the undeclared-server fallback does not apply |
| sep-3415-list-implemented | SUCCESS | EI provider | `events` array returned |
| sep-3415-result-type-complete | SUCCESS | EI provider, SDK stamps the same field | `events/list` result |
| sep-3415-list-pagination | SUCCESS | EI provider | `listPageSize: 1` produced `mcp-events-list-v1:1`, and the next page differed |
| sep-3415-descriptor-name | SUCCESS | EI provider | |
| sep-3415-descriptor-delivery-subset | SUCCESS | EI provider | Both types advertise `poll` only |
| sep-3415-descriptor-input-schema | SUCCESS | EI provider | |
| sep-3415-descriptor-payload-schema | SUCCESS | EI provider | |
| sep-3415-descriptor-meta | SUCCESS | EI provider | Absent `_meta` accepted |
| sep-3415-error-not-found | SUCCESS | EI provider | Unknown poll name returned `-32023` |
| sep-3415-error-server-range | SUCCESS | EI provider | That code is inside `-32023..-32027` |
| sep-3415-capability-list-changed-gated | SUCCESS | SDK `subscriptions/listen` | Ack `honored` was `{}`. SDK `SubscriptionFilter` has no `eventsListChanged` field, and EI advertises `listChanged: false`. This pass does not show an Events-aware filter implementation |
| sep-3415-list-changed-notification | SKIPPED | EI | `listChanged` is false, so the notification is not promised. No catalog-mutation control was added |
| sep-3415-mcp-name-list-exempt | SUCCESS | SDK transport | `events/list` without `Mcp-Name` was accepted |
| wire-schema-valid | SUCCESS | SDK responses against the suite schema | 12 messages, 0 violations |

### events-poll

Exit code 1. Suite tally: passed 24/34, 10 failed, 4 warnings (12 of those unverified). One additional row is `SKIPPED`.

| Check | Result | Owner | Note |
| --- | --- | --- | --- |
| sep-3415-result-type-complete | SUCCESS | EI provider | Bootstrap poll |
| sep-3415-poll-implemented | SUCCESS | EI provider and reference-server cursor | |
| sep-3415-poll-bootstraps-subscription | SUCCESS | EI reference server | `cursor: null` needs no subscribe call |
| sep-3415-poll-events-array | SUCCESS | EI reference server | Empty array |
| sep-3415-poll-response-cursor | SUCCESS | EI reference server | String cursor `mcp-events-v1:0` on an empty log |
| sep-3415-poll-next-poll-ms | SUCCESS | EI reference server | `5000` when `hasMore` is false |
| sep-3415-poll-has-more | SUCCESS | EI reference server | Boolean |
| sep-3415-poll-next-poll-ms-ignored-when-has-more | WARNING unverified | EI | No backlog, so `hasMore: true` was not observed |
| sep-3415-cursor-null-starts-from-now | SUCCESS | EI reference server | Null cursor returned no events |
| sep-3415-cursor-opaque | SUCCESS | EI reference server | |
| sep-3415-poll-stateless-request | SUCCESS | EI reference server | Second poll accepted the returned cursor |
| sep-3415-cursor-advances-when-quiet | SUCCESS | EI reference server | Quiet poll still carried a cursor. The suite allows the same cursor |
| sep-3415-cursor-consistency | SUCCESS | EI reference server | Both polls returned a non-null cursor |
| sep-3415-cursor-absent-equals-null | SUCCESS | EI provider | Omitted cursor was accepted |
| sep-3415-poll-max-events-cap | SUCCESS | EI provider | Observed `returned: 0`, `hasMore: false` on `cursor: null` and `maxEvents: 1`. The suite marks that success. A non-empty backlog was not capped |
| sep-3415-max-age-ms-floor | SUCCESS | EI provider and reference server | Integer `maxAgeMs: 300000` accepted |
| sep-3415-truncated-poll-never-an-error | SUCCESS | EI reference server | `truncated: false` in the result |
| sep-3415-truncated-returns-fresh-cursor | WARNING unverified | EI | No probe produced `truncated: true` |
| sep-3415-max-age-ms-sets-truncated | WARNING unverified | EI | Quiet log; the harness cannot mint a stale opaque cursor |
| sep-3415-replay-ceiling-sets-truncated | WARNING unverified | EI | The reference server was not given a separate replay ceiling, and the log is empty |
| sep-3415-truncated-false-when-no-replay | SKIPPED | EI | `fixture.sample` returns a string cursor, so the no-replay rule does not apply |
| sep-3415-max-age-ms-ignored-when-cursor-null | SUCCESS | EI reference server | Null cursor plus `maxAgeMs` replayed nothing |
| sep-3415-occurrence-event-id | FAILURE unverified | EI | No poll returned an event. The log stays empty so these rows are not seeded |
| sep-3415-occurrence-name | FAILURE unverified | EI | Same missing occurrence |
| sep-3415-occurrence-timestamp | FAILURE unverified | EI | Same missing occurrence |
| sep-3415-occurrence-data | FAILURE unverified | EI | Same missing occurrence |
| sep-3415-occurrence-cursor-optional | FAILURE unverified | EI | Same missing occurrence |
| sep-3415-occurrence-meta-ungoverned | FAILURE unverified | EI | Same missing occurrence |
| sep-3415-occurrence-event-id-from-upstream | FAILURE unverified | EI | Same missing occurrence |
| sep-3415-poll-errors-are-jsonrpc | SUCCESS | EI provider | Unknown name was a JSON-RPC error |
| sep-3415-removal-poll-not-found | SUCCESS | EI provider | Code `-32023` |
| sep-3415-poll-one-subscription-per-request | SUCCESS | EI provider | Missing `name` returned `-32602` |
| sep-3415-poll-invalid-arguments | SUCCESS | EI provider | `label: 12345` against a string schema returned `-32602` |
| sep-3415-error-invalid-params | SUCCESS | EI provider | Same probe |
| sep-3415-poll-mode-unsupported | FAILURE unverified | EI provider | `createMcpEventsProvider` rejects a descriptor whose `delivery` omits `poll`, so this host has no non-poll type to probe. No side catalog was added |
| sep-3415-mcp-name-missing-rejected | FAILURE | SDK transport | `events/poll` with no `Mcp-Name` returned HTTP 200 and a result. SDK 2.0.0 does not apply `Mcp-Name` to `events/*`. The fixture does not add a shim |
| sep-3415-mcp-name-mismatch-rejected | FAILURE | SDK transport | `Mcp-Name` naming a different event also returned HTTP 200. Same SDK limit |
| sep-3415-mcp-method-mismatch-rejected | SUCCESS | SDK transport | Body method `events/poll` with `Mcp-Method: events/list` returned HTTP 400 and `-32020` |
| wire-schema-valid | SUCCESS | SDK responses | 30 messages, 0 violations |

## Real failures and unverified rows

The only observed violations are the two `Mcp-Name` rows. They belong to the host HTTP stack. EI's provider has no HTTP header surface. The bundled SDK validates `Mcp-Name` for `tools/call`, `prompts/get`, and `resources/read` only (`MCP_NAME_HEADER_SOURCE` in `@modelcontextprotocol/server@2.0.0`). Beta still requires HTTP 400 and `-32020` when `events/poll` is missing `Mcp-Name` or the header disagrees with `params.name`. This run leaves that gap visible.

The eight occurrence rows and `sep-3415-poll-mode-unsupported` are unverified failures. The four truncation and backlog warnings are unverified. Filling them would mean appending events during the run, advertising a non-poll type the provider refuses, or inventing a replay ceiling. Those controls were not added.

`events/stream`, `events/subscribe`, `events/unsubscribe`, webhook signing, and webhook delivery were not exercised. EI does not implement those server methods.
