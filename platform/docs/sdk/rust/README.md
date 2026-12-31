# Rust SDK guide

**Current internal preview 0.1.0-preview.2 · Architecture 1.27 · Application contract v1**

Start with the [assigned read](first-read-1.27.md). It takes one job through a Rust worker, an enrolled agent and a withdrawal. You can then change the sample to a person-only product and compare the resulting contract with TypeScript.

| You are working on | Start here | What to verify |
|---|---|---|
| A new backend | [First read](first-read-1.27.md) and [starter](../../../rust/starter/README.md) | Product declaration, approval digest, authoritative store and actor enrollment |
| An existing service | [Upgrade and operate](migration-1.27.md) | Behavior changes, key rotation, deadlines and rollback |
| A tool for an agent | [Request path](architecture-1.27.md) and [language map](interfaces-1.26.md) | Trusted assignment, agent-specific scopes and independent approval |
| Geometry and congestion | [Capacity study](capacity-1.27.md) | Where a per-record ceiling helps, where it costs completions and how to measure both |
| A design change | [Decision 0082](../../adr/0082-assigned-reads.md) and [dependency table](architecture-1.27.md#dependency-direction) | Module responsibilities, allowed dependencies and controls that must fail |
| A release review | [Compatibility results](verification-1.27.md), [checks](../../../rust/checks/README.md) and [offline build](offline-1.27.md) | Trusted inputs, exact locks, inventories, runnable guides and consumer compatibility |

## What the preview covers

The native service exposes a narrow assigned status read. The SDK also supplies lower-level building blocks for applications, signed callers, discovery, geometry, fenced ownership, receipts, events and recovery. [Field Notes](../../../rust/examples/field-notes/src/demo.rs) demonstrates a separate writing service. The [language table](interfaces-1.26.md) explains where to retain a peer, host or existing platform service.

No entry here registers an application, grants an agent access or creates a production identity. Deployment, policy, data storage, transport and recovery remain product responsibilities. Keep evaluation inputs synthetic. Check the [adoption limits](adoption-1.26.md) before considering a product pilot.

## Version history

| Architecture | Native packages | Decision | Evidence and compatibility |
|---|---|---|---|
| [1.27](architecture-1.27.md) | `0.1.0-preview.2` | [Assigned reads and optional record budgets](../../adr/0082-assigned-reads.md) | [Capacity](capacity-1.27.md), [migration](migration-1.27.md) and [verification](verification-1.27.md) |
| [1.26](architecture-1.26.md) | `0.1.0-preview.1` | [Native application SDK](../../adr/0081-native-application-sdk.md) | [Adoption](adoption-1.26.md), [language coverage](interfaces-1.26.md), [trust and recovery](operations-1.26.md) and [original exercise](first-read-1.26.md) |

The architecture number dates a design and its evidence. It is separate from the Cargo version, application contract, layout version, issuer registry and MCP profile. Use the matching checkout for a historical exercise. The 1.26 design and adoption records supply context for unchanged capabilities. Current commands and migration guidance take precedence for this preview.

## Record the next change

Preserve each decision and the inputs behind its measurements. Explain the product need, the alternative rejected, the affected combinations of user, agent and transport, and who owns rollback. Check whether the change touches trust, wire bytes, storage, placement, resource accounting or only implementation. Add tests for the previous guarantees and the behavior being changed. Retain the previous inventories. Explain any changed comparison before accepting a new pin. See the [review procedures](../../../rust/checks/README.md).
