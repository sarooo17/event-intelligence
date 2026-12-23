# MCP Registry

## Current role

MCP Event Intelligence exposes an optional standard **MCP stdio control plane** through the official TypeScript SDK v2, targeting MCP protocol revision **2026-07-28**.

The primary runtime integration is the npm package entrypoint `mcp-event-intelligence/host`, where an agent host passes a registry for its already-connected MCP clients. The Registry server does **not** own provider MCP credentials or require those servers to be configured twice.

Run the optional control plane with:

```bash
npx mcp-event-intelligence mcp
```

Read/non-mutating tools are exposed by default:

```text
event_sources_list
trigger_language_describe
trigger_plan
trigger_list
trigger_inspect
trigger_simulate
wake_hydrate
derived_contracts_list
runtime_status
```

`trigger_language_describe` exposes the Pattern grammar on demand. `trigger_plan` compiles agent-friendly input into the canonical Pattern trigger without calling a model. `wake_hydrate` reconstructs Activation Envelope v2.

Persistent mutation tools are registered only when:

```bash
MCP_WRITE_ENABLED=true
```

Each mutation still requires a non-empty `confirmationId` and passes through the same source-scope, owner, version and derived-contract validation as the embedded API.

## Registry identity

```text
io.github.sarooo17/event-intelligence
```

The npm package declares the same identity through `package.json#mcpName`.

`server.json` declares:

- npm package: `mcp-event-intelligence@1.1.1`;
- transport: `stdio`;
- positional package argument: `mcp`;
- only Event Intelligence control-plane/runtime settings, including optional Jev semantic-evaluator configuration.

It intentionally does **not** declare provider MCP connection configuration.

## Validation

CI validates `server.json` with the official MCP publisher tooling. **Current published Registry version is `io.github.sarooo17/event-intelligence@1.1.0`**, successfully published on **2026-12-04** by the [Release workflow](https://github.com/sarooo17/event-intelligence/actions/runs/47236806312) after the [successful npm `latest` publication](https://github.com/sarooo17/event-intelligence/actions/runs/47236536472). Its source is the immutable `v1.1.0` tag. Historical `1.0.0` remains the previous stable Registry entry. The `1.1.0-next.0` prerelease remains a historical npm `next` artifact and was not promoted to the stable Registry entry. Source metadata by itself does not prove publication; the linked successful workflow output does.

`server.json` on this source tree names prepared stable `mcp-event-intelligence@1.1.1` so the manifest matches `package.json`. MCP Launch Check runs the official non-publishing `mcp-publisher validate` for that stable descriptor. Validation is not a Registry write. Published npm `latest` and the published Registry entry remain `1.1.0`. Published npm `next` remains `1.1.0-next.0`. Retired unpublished `1.1.0-next.1` is not this descriptor. The Registry publisher still rejects prerelease versions; this descriptor is stable and remains unpublished until a separate operator dispatch.

The Registry is a discovery/distribution channel for the optional control plane, not an integration hub for the host's other MCP servers.


### Embedded authority and optional MCP stdio output contracts (v1 preparation)

Event Intelligence's primary deployment is **embedded inside the host**. The
host owns MCP connections, OAuth/credentials, user identity, tool authorization,
interrupts/approvals, activation delivery and receipts. The bundled MCP stdio
tool surface is an **optional control-plane adapter**, not an additional Events
provider or a required separately running EI server.

The shared canonical operation manifest records each operation's name, scope,
effect and supported surfaces. Its model-facing input and output *projections*
can differ by surface without creating another CEP engine. On stdio the
read-only `trigger_inspect`, `trigger_simulate` and `wake_hydrate` now
advertise and validate their actual output Zod contracts, alongside the
previously modeled read operations. `wake_hydrate` reuses the canonical
`ActivationEnvelopeSchema`; the others verify the stable envelope and preserve
nested evidence. Owner checks and host policy are still enforced **before**
the output can be returned. An invalid result fails with
`EI_OUTPUT_CONTRACT_INVALID` rather than being silently projected.

This is not full #43 parity: embedded mutating operations have their own
compact native output contracts, but embedded host-specific inspector
projections and complete cross-surface input/schema parity remain open.
Do not advertise a full inspection schema for an arbitrary host-supplied
inspector without validating that host's own contract.


### Durable mutation output contracts

The optional stdio adapter now advertises and validates the **five**
write-operation output projections (`trigger_create`, `trigger_update`,
`trigger_pause`, `trigger_resume`, `trigger_delete`) only when mutations
are explicitly enabled. Successful responses must include a non-empty
durable `receiptId`, the exact `action`, a canonical validated trigger
`definition`, and a lifecycle `state`. Update results must also include
the previous definition/state; create results may include a canonical
planner result. The validator does **not** coerce or strip a response and
does not grant mutation authority. Existing authorization, confirmation,
source scope and owner checks remain authoritative in the host/control
plane. Invalid success outputs fail closed with `EI_OUTPUT_CONTRACT_INVALID`.

The primary embedded facade intentionally returns **compact host-scoped**
results with their own validated `embedded` Zod output contracts for all
five mutating operations, distinct from stdio's rich canonical envelopes.
Host-owned approval, identity and receipt control are unchanged. This
remains partial #43 coverage: the host-supplied embedded inspector output
and complete cross-surface projection parity are not yet standardized.
