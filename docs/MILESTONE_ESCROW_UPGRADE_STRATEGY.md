# Milestone Escrow — Upgrade, Admin & Migration Strategy

This document defines the upgradeability posture, administrative control boundaries, emergency pause behavior, and migration runbook for the `milestone-escrow` Soroban smart contract ([`contracts/crates/milestone-escrow/src/lib.rs`](../contracts/crates/milestone-escrow/src/lib.rs)).

---

## 1. Upgradeability & Control Model

### Is `MilestoneEscrow` upgradeable?

**No — deployed `MilestoneEscrow` instances are immutable.**

By design, `MilestoneEscrow` does **not** expose an `upgrade` entrypoint, does **not** invoke `env.deployer().update_current_contract_wasm(...)`, and stores **no** mutable admin key in contract storage (`DataKey` only persists `Client`, `Freelancer`, `Arbiter`, `Amount`, `Status`, and `TokenAddress`). Once an instance is deployed from a pinned WASM hash, its executable bytecode cannot be changed for the life of that escrow.

This immutability gives clients and freelancers a strong guarantee: neither party nor the platform can silently alter payout rules while funds are locked on-chain.

### Who controls what?

| Scope | Controller | Mechanism & Constraints |
|---|---|---|
| **WASM release, hash pinning & new deployments** | Platform governance multi-sig (`crates/multisig-governance`, 2-of-3 signers) | Builds, verifies SHA-256 hash, installs new WASM on Stellar, deploys new contract instances, and updates `ESCROW_CONTRACT_ID` / `NEXT_PUBLIC_ESCROW_CONTRACT_ID` for newly created escrows. |
| **Instance initialization (`init`)** | `client` address | One-time call gated by `client.require_auth()`. Subsequent calls panic (`Already initialized`). |
| **Milestone funding (`fund_milestone`)** | `client` address | Gated by `from.require_auth()` and `from == client`. Rejects zero/negative amounts and terminal states (`Completed`, `Refunded`). |
| **Fund release (`release_funds`)** | `client` or `arbiter` address | Gated by `caller.require_auth()` and `caller == client || caller == arbiter`. Valid only when `Status::Funded`; transfers full locked balance to `freelancer` and transitions to `Status::Completed`. |
| **Dispute refund (`refund_funds`)** | `arbiter` address only | Gated by `caller.require_auth()` and `caller == arbiter`. Valid only when `Status::Funded`; returns full locked balance to `client` and transitions to `Status::Refunded`. Prevents unilateral client clawback. |
| **Bytecode upgrades on existing instances** | None | Not supported on v1 instances; upgrades use the deploy-new-and-drain strategy below. |

### Criteria for any future in-place upgradeable v2

If a future version introduces Soroban in-place upgrades (`env.deployer().update_current_contract_wasm`), it must satisfy all of the following before mainnet deployment:

1. **Multi-sig admin only**: The upgrade authority must be a 2-of-3+ governance multi-sig address stored at `init`, never a single hot key.
2. **Timelock & notice window**: Upgrades must be announced and timelocked so active escrows can settle before bytecode changes take effect.
3. **Storage backward compatibility**: Existing `DataKey` entries and `Status` discriminants (`Pending = 0`, `Funded = 1`, `Completed = 2`, `Refunded = 3`) in `crates/shared` must never be renumbered or removed.
4. **Independent security review**: Both the new WASM and the migration path must pass audit and fixed-seed invariant/fuzz suites.

---

## 2. Emergency Pause Behavior

### Current on-chain behavior

**`MilestoneEscrow` has no on-chain `pause` or `unpause` entrypoint.**

Funds already locked in a `Funded` instance cannot be frozen by a platform admin key. This avoids introducing a single point of censorship or accidental permanent fund lock.

### Incident response procedure (without on-chain pause)

When a critical vulnerability, token issue, or integration defect is detected:

1. **Halt new escrow creation off-chain**: Disable new escrow creation in the backend/frontend and freeze `ESCROW_CONTRACT_ID` / `NEXT_PUBLIC_ESCROW_CONTRACT_ID` rollouts so no fresh funds enter affected bytecode.
2. **Preserve state liveness (TTL)**: Keep instance storage extended on all active (`Pending` or `Funded`) instances so they do not archive during investigation (`INSTANCE_LIFETIME_THRESHOLD = 120,960` ledgers / ~7 days; `INSTANCE_BUMP_AMOUNT = 518,400` ledgers / ~30 days):
   ```bash
   stellar contract extend \
     --id <CONTRACT_ID> \
     --durability instance \
     --ledgers-to-extend 518400 \
     --network mainnet \
     --source <payer-identity>
   ```
   If a dormant instance has already been archived, restore it first with `stellar contract restore --id <CONTRACT_ID> --durability instance`.
3. **Settle or unwind funded instances**:
   - Normal completion: `client` or `arbiter` invokes `release_funds` to pay `freelancer`.
   - Disputed or aborted milestone: `arbiter` invokes `refund_funds` (coordinated with `crates/dispute-resolution`) to return funds to `client`.
4. **Deploy patched contract**: Follow the migration runbook in Section 3 before re-enabling new escrow creation.

### Guardrails if an on-chain pause is added in v2

If a future version adds an optional guardian-controlled pause flag, it **must only block new deposits (`fund_milestone`)** and **must never block `release_funds` or `refund_funds`**, ensuring user funds always retain an exit path.

---

## 3. Migration Steps for Deployed Instances

Because each `MilestoneEscrow` instance is immutable, upgrades follow a **deploy-new-and-drain** lifecycle: new escrows are routed to the new contract deployment (`vN+1`) while existing `vN` instances run to terminal settlement (`Completed` or `Refunded`).

### Step 1 — Build, test, and pin the new WASM

Run from `contracts/`:

```bash
# 1. Run unit, authorization, invariant, and fixed-seed fuzz tests
ESCROW_FUZZ_SEED=0x5EEDE5C022730001 cargo test --workspace

# 2. Compile release WASM artifacts
cargo build --workspace --target wasm32-unknown-unknown --release

# 3. Verify exported symbols have no collisions across workspace crates
node scripts/check-wasm-exports.mjs

# 4. Compute and pin the SHA-256 hash of the compiled WASM
shasum -a 256 target/wasm32-unknown-unknown/release/milestone_escrow.wasm
```

Verify that:
- `Status` discriminants (`Pending = 0`, `Funded = 1`, `Completed = 2`, `Refunded = 3`) in `crates/shared/src/lib.rs` remain unchanged.
- Ledger protocol compatibility is checked via `crates/upgrade-handler` (`check_protocol_version`).

### Step 2 — Validate on Testnet

1. Install and deploy the pinned WASM on Stellar Testnet.
2. Execute the end-to-end smoke harness (`./contracts/smoke-test.sh`) and verify `Pending -> Funded -> Completed` and arbiter `refund_funds` flows.
3. Confirm application indexing and Soroban RPC calls succeed against the Testnet contract ID.

### Step 3 — Install and deploy on Mainnet

Using the governance multi-sig deployment workflow:

```bash
stellar contract install \
  --wasm target/wasm32-unknown-unknown/release/milestone_escrow.wasm \
  --source <multisig-deployer> \
  --network mainnet

stellar contract deploy \
  --wasm-hash <PINNED_WASM_HASH> \
  --source <multisig-deployer> \
  --network mainnet
```

Record the new `Contract ID` and pinned WASM hash in release notes and deployment manifests.

### Step 4 — Cut over new escrows (dual-read / versioned routing)

1. Update `ESCROW_CONTRACT_ID` and `NEXT_PUBLIC_ESCROW_CONTRACT_ID` to the `vN+1` contract ID for **newly created** escrows.
2. Keep existing invoice/escrow records bound to the `vN` contract ID they were created with so in-flight payments continue resolving against their original instance.

### Step 5 — Drain legacy `vN` instances

1. Inventory all `vN` instances whose `status()` is `Pending (0)` or `Funded (1)`.
2. Monitor `get_amount()` and on-chain token balance for every `vN` instance, extending instance TTL whenever remaining TTL approaches `120,960` ledgers while `get_amount() > 0`.
3. Allow active `vN` milestones to reach a terminal state (`Completed` via `release_funds` or `Refunded` via `refund_funds`). For un-funded `Pending` instances (`get_amount() == 0`), mark them superseded off-chain and recreate on `vN+1` if still needed.

### Step 6 — Verify zero locked balance & decommission

Before retiring `vN` indexers or alerts, verify on-chain that **every** legacy `vN` instance satisfies:
- `status() == Completed` or `status() == Refunded` (or un-funded `Pending` with `get_amount() == 0`)
- `get_amount() == 0`
- Token contract balance of the escrow contract address == `0`

### Step 7 — Rollback procedure

If a defect is discovered in `vN+1` after cutover:
1. Immediately revert `ESCROW_CONTRACT_ID` and `NEXT_PUBLIC_ESCROW_CONTRACT_ID` to the previous known-good `vN` contract ID so new escrows stop landing on `vN+1`.
2. Existing `vN` instances remain unaffected; drain any already-created `vN+1` instances using `release_funds` or `refund_funds` per Step 5.

---

## 4. Verification & Related Documentation

- **Contract implementation & tests**: [`contracts/crates/milestone-escrow/src/lib.rs`](../contracts/crates/milestone-escrow/src/lib.rs) (includes unit tests, authorization failure checks for every entrypoint, locked-balance invariants, and fixed-seed fuzz tests run in CI via `ESCROW_FUZZ_SEED`).
- **Operational CLI reference**: [`contracts/README.md`](../contracts/README.md).
- **System architecture**: [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md).
- **Disaster recovery**: [`docs/DISASTER_RECOVERY.md`](./DISASTER_RECOVERY.md).
