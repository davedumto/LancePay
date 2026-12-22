#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env};

pub use lancepay_contract_shared::Status;
use lancepay_contract_shared::{INSTANCE_BUMP_AMOUNT, INSTANCE_LIFETIME_THRESHOLD};

#[contracttype]
pub enum DataKey {
    Client,
    Freelancer,
    Arbiter,
    Amount,
    Status,
    TokenAddress,
}

#[contract]
pub struct MilestoneEscrow;

#[contractimpl]
impl MilestoneEscrow {
    pub fn init(env: Env, client: Address, freelancer: Address, arbiter: Address, token: Address) {
        if env.storage().instance().has(&DataKey::Client) {
            panic!("Already initialized");
        }
        client.require_auth();

        env.storage().instance().set(&DataKey::Client, &client);
        env.storage()
            .instance()
            .set(&DataKey::Freelancer, &freelancer);
        env.storage().instance().set(&DataKey::Arbiter, &arbiter);
        env.storage().instance().set(&DataKey::TokenAddress, &token);
        env.storage().instance().set(&DataKey::Amount, &0i128);
        env.storage()
            .instance()
            .set(&DataKey::Status, &Status::Pending);

        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }

    pub fn fund_milestone(env: Env, from: Address, amount: i128) {
        from.require_auth();

        if amount <= 0 {
            panic!("Amount must be greater than zero");
        }

        let status: Status = env
            .storage()
            .instance()
            .get(&DataKey::Status)
            .unwrap_or(Status::Pending);
        if matches!(status, Status::Completed) {
            panic!("Milestone already completed");
        }
        if matches!(status, Status::Refunded) {
            panic!("Milestone already refunded");
        }

        let client: Address = env.storage().instance().get(&DataKey::Client).unwrap();
        if from != client {
            panic!("Only client can fund");
        }

        let token_address: Address = env
            .storage()
            .instance()
            .get(&DataKey::TokenAddress)
            .unwrap();
        let token_client = token::Client::new(&env, &token_address);

        token_client.transfer(&from, &env.current_contract_address(), &amount);

        let current_amount: i128 = env.storage().instance().get(&DataKey::Amount).unwrap_or(0);
        let new_amount = current_amount.checked_add(amount).expect("Amount overflow");

        env.storage().instance().set(&DataKey::Amount, &new_amount);
        env.storage()
            .instance()
            .set(&DataKey::Status, &Status::Funded);

        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }

    pub fn release_funds(env: Env, caller: Address) {
        caller.require_auth();

        let client: Address = env.storage().instance().get(&DataKey::Client).unwrap();
        let arbiter: Address = env.storage().instance().get(&DataKey::Arbiter).unwrap();

        if caller != client && caller != arbiter {
            panic!("Only client or arbiter can release funds");
        }

        let status: Status = env.storage().instance().get(&DataKey::Status).unwrap();
        match status {
            Status::Pending => panic!("Escrow is still pending funding"),
            Status::Completed => panic!("Funds already released"),
            Status::Refunded => panic!("Funds already refunded"),
            Status::Funded => {}
        }

        let freelancer: Address = env.storage().instance().get(&DataKey::Freelancer).unwrap();
        let amount: i128 = env.storage().instance().get(&DataKey::Amount).unwrap();
        let token_address: Address = env
            .storage()
            .instance()
            .get(&DataKey::TokenAddress)
            .unwrap();

        let token_client = token::Client::new(&env, &token_address);
        token_client.transfer(&env.current_contract_address(), &freelancer, &amount);

        env.storage()
            .instance()
            .set(&DataKey::Status, &Status::Completed);
        env.storage().instance().set(&DataKey::Amount, &0i128);

        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }

    pub fn refund_funds(env: Env, caller: Address) {
        caller.require_auth();

        let arbiter: Address = env.storage().instance().get(&DataKey::Arbiter).unwrap();
        if caller != arbiter {
            panic!("Only arbiter can refund funds");
        }

        let status: Status = env.storage().instance().get(&DataKey::Status).unwrap();
        match status {
            Status::Pending => panic!("Escrow is still pending funding"),
            Status::Completed => panic!("Funds already released"),
            Status::Refunded => panic!("Funds already refunded"),
            Status::Funded => {}
        }

        let client: Address = env.storage().instance().get(&DataKey::Client).unwrap();
        let amount: i128 = env.storage().instance().get(&DataKey::Amount).unwrap();
        let token_address: Address = env
            .storage()
            .instance()
            .get(&DataKey::TokenAddress)
            .unwrap();

        let token_client = token::Client::new(&env, &token_address);
        token_client.transfer(&env.current_contract_address(), &client, &amount);

        env.storage()
            .instance()
            .set(&DataKey::Status, &Status::Refunded);
        env.storage().instance().set(&DataKey::Amount, &0i128);

        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }

    pub fn status(env: Env) -> Status {
        env.storage()
            .instance()
            .get(&DataKey::Status)
            .unwrap_or(Status::Pending)
    }

    pub fn get_amount(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::Amount).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    extern crate std;

    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, MockAuth, MockAuthInvoke},
        token, Address, Env, IntoVal,
    };
    use std::vec::Vec;

    const DEFAULT_FUZZ_SEED: u64 = 0x5EED_E5C0_2273_0001;

    fn fuzz_seed() -> u64 {
        std::env::var("ESCROW_FUZZ_SEED")
            .ok()
            .and_then(|raw| {
                let trimmed = raw.trim();
                if let Some(hex) = trimmed
                    .strip_prefix("0x")
                    .or_else(|| trimmed.strip_prefix("0X"))
                {
                    u64::from_str_radix(hex, 16).ok()
                } else {
                    trimmed.parse::<u64>().ok()
                }
            })
            .unwrap_or(DEFAULT_FUZZ_SEED)
    }

    struct SplitMix64 {
        state: u64,
    }

    impl SplitMix64 {
        fn new(seed: u64) -> Self {
            Self { state: seed }
        }

        fn next_u64(&mut self) -> u64 {
            self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = self.state;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^ (z >> 31)
        }

        fn range(&mut self, upper: u64) -> u64 {
            self.next_u64() % upper
        }
    }

    struct EscrowFixture<'a> {
        contract_id: Address,
        escrow: MilestoneEscrowClient<'a>,
        token_id: Address,
        token: token::Client<'a>,
        client_addr: Address,
        freelancer_addr: Address,
        arbiter_addr: Address,
        stranger_addr: Address,
    }

    fn setup_escrow<'a>(env: &'a Env, initial_supply: i128) -> EscrowFixture<'a> {
        let token_admin = Address::generate(env);
        let token_id = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();
        let token = token::Client::new(env, &token_id);
        let stellar_asset = token::StellarAssetClient::new(env, &token_id);

        let client_addr = Address::generate(env);
        let freelancer_addr = Address::generate(env);
        let arbiter_addr = Address::generate(env);
        let stranger_addr = Address::generate(env);

        if initial_supply > 0 {
            stellar_asset.mint(&client_addr, &initial_supply);
        }

        let contract_id = env.register_contract(None, MilestoneEscrow);
        let escrow = MilestoneEscrowClient::new(env, &contract_id);
        escrow.init(&client_addr, &freelancer_addr, &arbiter_addr, &token_id);

        EscrowFixture {
            contract_id,
            escrow,
            token_id,
            token,
            client_addr,
            freelancer_addr,
            arbiter_addr,
            stranger_addr,
        }
    }

    #[test]
    fn test_init() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, MilestoneEscrow);
        let client = MilestoneEscrowClient::new(&env, &contract_id);

        let client_addr = Address::generate(&env);
        let freelancer_addr = Address::generate(&env);
        let arbiter_addr = Address::generate(&env);
        let token_addr = Address::generate(&env);

        client.init(&client_addr, &freelancer_addr, &arbiter_addr, &token_addr);

        assert_eq!(client.status(), Status::Pending);
        assert_eq!(client.get_amount(), 0);
    }

    #[test]
    #[should_panic(expected = "Already initialized")]
    fn test_duplicate_init_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, MilestoneEscrow);
        let client = MilestoneEscrowClient::new(&env, &contract_id);

        let client_addr = Address::generate(&env);
        let freelancer_addr = Address::generate(&env);
        let arbiter_addr = Address::generate(&env);
        let token_addr = Address::generate(&env);

        client.init(&client_addr, &freelancer_addr, &arbiter_addr, &token_addr);
        client.init(&client_addr, &freelancer_addr, &arbiter_addr, &token_addr);
    }

    #[test]
    #[should_panic(expected = "Escrow is still pending funding")]
    fn test_release_funds_before_funding_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, MilestoneEscrow);
        let client = MilestoneEscrowClient::new(&env, &contract_id);

        let client_addr = Address::generate(&env);
        let freelancer_addr = Address::generate(&env);
        let arbiter_addr = Address::generate(&env);
        let token_addr = Address::generate(&env);

        client.init(&client_addr, &freelancer_addr, &arbiter_addr, &token_addr);
        client.release_funds(&client_addr);
    }

    #[test]
    #[should_panic(expected = "Amount must be greater than zero")]
    fn test_fund_zero_amount_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, MilestoneEscrow);
        let client = MilestoneEscrowClient::new(&env, &contract_id);

        let client_addr = Address::generate(&env);
        let freelancer_addr = Address::generate(&env);
        let arbiter_addr = Address::generate(&env);
        let token_addr = Address::generate(&env);

        client.init(&client_addr, &freelancer_addr, &arbiter_addr, &token_addr);
        client.fund_milestone(&client_addr, &0i128);
    }

    #[test]
    #[should_panic(expected = "Amount must be greater than zero")]
    fn test_fund_negative_amount_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 1_000);
        fx.escrow.fund_milestone(&fx.client_addr, &-50i128);
    }

    #[test]
    #[should_panic(expected = "Only client can fund")]
    fn test_unauthorized_funder_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, MilestoneEscrow);
        let client = MilestoneEscrowClient::new(&env, &contract_id);

        let client_addr = Address::generate(&env);
        let freelancer_addr = Address::generate(&env);
        let arbiter_addr = Address::generate(&env);
        let token_addr = Address::generate(&env);
        let stranger_addr = Address::generate(&env);

        client.init(&client_addr, &freelancer_addr, &arbiter_addr, &token_addr);
        client.fund_milestone(&stranger_addr, &500i128);
    }

    #[test]
    fn test_fund_and_release_by_client() {
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 10_000);

        fx.escrow.fund_milestone(&fx.client_addr, &1_500);
        fx.escrow.fund_milestone(&fx.client_addr, &2_500);

        assert_eq!(fx.escrow.status(), Status::Funded);
        assert_eq!(fx.escrow.get_amount(), 4_000);
        assert_eq!(fx.token.balance(&fx.contract_id), 4_000);

        fx.escrow.release_funds(&fx.client_addr);

        assert_eq!(fx.escrow.status(), Status::Completed);
        assert_eq!(fx.escrow.get_amount(), 0);
        assert_eq!(fx.token.balance(&fx.contract_id), 0);
        assert_eq!(fx.token.balance(&fx.freelancer_addr), 4_000);
        assert_eq!(fx.token.balance(&fx.client_addr), 6_000);
    }

    #[test]
    fn test_fund_and_release_by_arbiter() {
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 5_000);

        fx.escrow.fund_milestone(&fx.client_addr, &3_200);
        fx.escrow.release_funds(&fx.arbiter_addr);

        assert_eq!(fx.escrow.status(), Status::Completed);
        assert_eq!(fx.escrow.get_amount(), 0);
        assert_eq!(fx.token.balance(&fx.freelancer_addr), 3_200);
        assert_eq!(fx.token.balance(&fx.client_addr), 1_800);
    }

    #[test]
    fn test_fund_and_refund_by_arbiter() {
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 8_000);

        fx.escrow.fund_milestone(&fx.client_addr, &1_250);
        fx.escrow.fund_milestone(&fx.client_addr, &2_750);
        assert_eq!(fx.escrow.get_amount(), 4_000);

        fx.escrow.refund_funds(&fx.arbiter_addr);

        assert_eq!(fx.escrow.status(), Status::Refunded);
        assert_eq!(fx.escrow.get_amount(), 0);
        assert_eq!(fx.token.balance(&fx.contract_id), 0);
        assert_eq!(fx.token.balance(&fx.client_addr), 8_000);
        assert_eq!(fx.token.balance(&fx.freelancer_addr), 0);
    }

    #[test]
    #[should_panic(expected = "Escrow is still pending funding")]
    fn test_refund_before_funding_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 1_000);
        fx.escrow.refund_funds(&fx.arbiter_addr);
    }

    #[test]
    #[should_panic(expected = "Milestone already completed")]
    fn test_fund_after_release_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 2_000);
        fx.escrow.fund_milestone(&fx.client_addr, &500);
        fx.escrow.release_funds(&fx.client_addr);
        fx.escrow.fund_milestone(&fx.client_addr, &500);
    }

    #[test]
    #[should_panic(expected = "Milestone already refunded")]
    fn test_fund_after_refund_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 2_000);
        fx.escrow.fund_milestone(&fx.client_addr, &500);
        fx.escrow.refund_funds(&fx.arbiter_addr);
        fx.escrow.fund_milestone(&fx.client_addr, &500);
    }

    #[test]
    #[should_panic(expected = "Funds already released")]
    fn test_refund_after_release_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 2_000);
        fx.escrow.fund_milestone(&fx.client_addr, &500);
        fx.escrow.release_funds(&fx.client_addr);
        fx.escrow.refund_funds(&fx.arbiter_addr);
    }

    #[test]
    #[should_panic(expected = "Funds already refunded")]
    fn test_release_after_refund_panics() {
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 2_000);
        fx.escrow.fund_milestone(&fx.client_addr, &500);
        fx.escrow.refund_funds(&fx.arbiter_addr);
        fx.escrow.release_funds(&fx.client_addr);
    }

    #[test]
    fn test_authorization_failures_missing_auth_for_every_entrypoint() {
        let env = Env::default();
        let token_admin = Address::generate(&env);
        let token_id = env
            .register_stellar_asset_contract_v2(token_admin.clone())
            .address();
        let token = token::Client::new(&env, &token_id);
        let stellar_asset = token::StellarAssetClient::new(&env, &token_id);

        let client_addr = Address::generate(&env);
        let freelancer_addr = Address::generate(&env);
        let arbiter_addr = Address::generate(&env);

        let contract_id = env.register_contract(None, MilestoneEscrow);
        let escrow = MilestoneEscrowClient::new(&env, &contract_id);

        // 1. init without authorization fails
        assert!(escrow
            .try_init(&client_addr, &freelancer_addr, &arbiter_addr, &token_id)
            .is_err());

        // Authorize init with client signature only
        env.mock_auths(&[MockAuth {
            address: &client_addr,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "init",
                args: (&client_addr, &freelancer_addr, &arbiter_addr, &token_id).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        escrow.init(&client_addr, &freelancer_addr, &arbiter_addr, &token_id);

        // Mint test tokens to client using explicit token_admin auth
        env.mock_auths(&[MockAuth {
            address: &token_admin,
            invoke: &MockAuthInvoke {
                contract: &token_id,
                fn_name: "mint",
                args: (&client_addr, 2_000i128).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        stellar_asset.mint(&client_addr, &2_000);

        // 2. fund_milestone without authorization fails
        env.mock_auths(&[]);
        assert!(escrow.try_fund_milestone(&client_addr, &500).is_err());
        assert_eq!(escrow.get_amount(), 0);
        assert_eq!(escrow.status(), Status::Pending);

        // Authorize fund_milestone + nested token transfer
        env.mock_auths(&[MockAuth {
            address: &client_addr,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "fund_milestone",
                args: (&client_addr, 500i128).into_val(&env),
                sub_invokes: &[MockAuthInvoke {
                    contract: &token_id,
                    fn_name: "transfer",
                    args: (&client_addr, &contract_id, 500i128).into_val(&env),
                    sub_invokes: &[],
                }],
            },
        }]);
        escrow.fund_milestone(&client_addr, &500);
        assert_eq!(escrow.get_amount(), 500);
        assert_eq!(token.balance(&contract_id), 500);

        // 3. release_funds without authorization fails for both client and arbiter
        env.mock_auths(&[]);
        assert!(escrow.try_release_funds(&client_addr).is_err());
        env.mock_auths(&[]);
        assert!(escrow.try_release_funds(&arbiter_addr).is_err());
        assert_eq!(escrow.status(), Status::Funded);
        assert_eq!(escrow.get_amount(), 500);

        // 4. refund_funds without authorization fails even for arbiter
        env.mock_auths(&[]);
        assert!(escrow.try_refund_funds(&arbiter_addr).is_err());
        assert_eq!(escrow.status(), Status::Funded);
        assert_eq!(escrow.get_amount(), 500);
        assert_eq!(token.balance(&contract_id), 500);
    }

    #[test]
    fn test_authorization_failures_wrong_roles_and_signers_for_every_entrypoint() {
        // Wrong signer on init
        {
            let env = Env::default();
            let contract_id = env.register_contract(None, MilestoneEscrow);
            let escrow = MilestoneEscrowClient::new(&env, &contract_id);
            let client_addr = Address::generate(&env);
            let freelancer_addr = Address::generate(&env);
            let arbiter_addr = Address::generate(&env);
            let token_id = Address::generate(&env);
            let stranger_addr = Address::generate(&env);

            for wrong_signer in [&freelancer_addr, &arbiter_addr, &stranger_addr] {
                env.mock_auths(&[MockAuth {
                    address: wrong_signer,
                    invoke: &MockAuthInvoke {
                        contract: &contract_id,
                        fn_name: "init",
                        args: (&client_addr, &freelancer_addr, &arbiter_addr, &token_id)
                            .into_val(&env),
                        sub_invokes: &[],
                    },
                }]);
                assert!(escrow
                    .try_init(&client_addr, &freelancer_addr, &arbiter_addr, &token_id)
                    .is_err());
            }
        }

        // Wrong roles on fund_milestone, release_funds, and refund_funds
        let env = Env::default();
        env.mock_all_auths();
        let fx = setup_escrow(&env, 5_000);

        // fund_milestone rejects freelancer, arbiter, and stranger
        for unauthorized in [&fx.freelancer_addr, &fx.arbiter_addr, &fx.stranger_addr] {
            assert!(fx.escrow.try_fund_milestone(unauthorized, &250).is_err());
        }
        assert_eq!(fx.escrow.status(), Status::Pending);
        assert_eq!(fx.escrow.get_amount(), 0);

        // Valid funding
        fx.escrow.fund_milestone(&fx.client_addr, &1_000);

        // release_funds rejects freelancer and stranger
        for unauthorized in [&fx.freelancer_addr, &fx.stranger_addr] {
            assert!(fx.escrow.try_release_funds(unauthorized).is_err());
        }
        assert_eq!(fx.escrow.status(), Status::Funded);
        assert_eq!(fx.escrow.get_amount(), 1_000);

        // refund_funds rejects client, freelancer, and stranger (arbiter-only)
        for unauthorized in [&fx.client_addr, &fx.freelancer_addr, &fx.stranger_addr] {
            assert!(fx.escrow.try_refund_funds(unauthorized).is_err());
        }
        assert_eq!(fx.escrow.status(), Status::Funded);
        assert_eq!(fx.escrow.get_amount(), 1_000);
        assert_eq!(fx.token.balance(&fx.contract_id), 1_000);
    }

    #[test]
    fn invariant_total_locked_equals_sum_of_milestone_amounts() {
        let mut rng = SplitMix64::new(fuzz_seed() ^ 0xA5A5_5A5A_1111_2222);

        // Single-escrow invariant across multiple seeded milestone schedules
        for _ in 0..32 {
            let env = Env::default();
            env.mock_all_auths();
            let initial_supply: i128 = 1_000_000;
            let fx = setup_escrow(&env, initial_supply);

            let num_milestones = (rng.range(12) + 1) as usize;
            let mut milestone_amounts: Vec<i128> = Vec::with_capacity(num_milestones);

            for _ in 0..num_milestones {
                let amount = (rng.range(50_000) + 1) as i128;
                fx.escrow.fund_milestone(&fx.client_addr, &amount);
                milestone_amounts.push(amount);

                // Rejected calls must not break locked-amount invariant
                let _ = fx.escrow.try_fund_milestone(&fx.client_addr, &0);
                let _ = fx.escrow.try_fund_milestone(&fx.client_addr, &-amount);
                let _ = fx.escrow.try_fund_milestone(&fx.stranger_addr, &amount);

                let expected_sum: i128 = milestone_amounts.iter().sum();
                assert_eq!(fx.escrow.get_amount(), expected_sum);
                assert_eq!(fx.token.balance(&fx.contract_id), expected_sum);
                assert_eq!(
                    fx.token.balance(&fx.client_addr) + fx.token.balance(&fx.contract_id),
                    initial_supply
                );
            }
        }

        // Multi-escrow aggregate invariant: sum of locked amounts across instances
        let env = Env::default();
        env.mock_all_auths();
        let token_admin = Address::generate(&env);
        let token_id = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();
        let token = token::Client::new(&env, &token_id);
        let stellar_asset = token::StellarAssetClient::new(&env, &token_id);

        let client_addr = Address::generate(&env);
        let freelancer_addr = Address::generate(&env);
        let arbiter_addr = Address::generate(&env);
        let initial_supply: i128 = 5_000_000;
        stellar_asset.mint(&client_addr, &initial_supply);

        let mut instances: Vec<(Address, MilestoneEscrowClient, Vec<i128>, bool)> = Vec::new();
        for _ in 0..4 {
            let id = env.register_contract(None, MilestoneEscrow);
            let escrow = MilestoneEscrowClient::new(&env, &id);
            escrow.init(&client_addr, &freelancer_addr, &arbiter_addr, &token_id);
            instances.push((id, escrow, Vec::new(), false));
        }

        for step in 0..40 {
            let idx = rng.range(instances.len() as u64) as usize;
            let op = rng.range(5);
            let (_, ref escrow, ref mut amounts, ref mut settled) = instances[idx];

            match op {
                0..=2 => {
                    let amt = (rng.range(25_000) + 1) as i128;
                    let res = escrow.try_fund_milestone(&client_addr, &amt);
                    if *settled {
                        assert!(res.is_err());
                    } else {
                        assert!(res.is_ok());
                        amounts.push(amt);
                    }
                }
                3 => {
                    let res = escrow.try_release_funds(&client_addr);
                    if !*settled && !amounts.is_empty() {
                        assert!(res.is_ok());
                        *settled = true;
                        amounts.clear();
                    } else {
                        assert!(res.is_err());
                    }
                }
                _ => {
                    let res = escrow.try_refund_funds(&arbiter_addr);
                    if !*settled && !amounts.is_empty() {
                        assert!(res.is_ok());
                        *settled = true;
                        amounts.clear();
                    } else {
                        assert!(res.is_err());
                    }
                }
            }

            let mut total_reported_locked: i128 = 0;
            let mut total_token_locked: i128 = 0;
            let mut total_expected_milestones: i128 = 0;

            for (id, esc, amts, _) in &instances {
                let expected: i128 = amts.iter().sum();
                let reported = esc.get_amount();
                let on_chain = token.balance(id);
                assert_eq!(reported, expected, "step {step}: reported != expected");
                assert_eq!(on_chain, expected, "step {step}: on-chain != expected");
                total_reported_locked += reported;
                total_token_locked += on_chain;
                total_expected_milestones += expected;
            }

            assert_eq!(total_reported_locked, total_expected_milestones);
            assert_eq!(total_token_locked, total_expected_milestones);
            assert_eq!(
                token.balance(&client_addr) + token.balance(&freelancer_addr) + total_token_locked,
                initial_supply,
                "step {step}: token supply conservation violated"
            );
        }
    }

    #[test]
    fn fuzz_release_and_refund_sequences_with_fixed_seed() {
        let seed = fuzz_seed();
        let mut rng = SplitMix64::new(seed);

        let mut completed_runs = 0u32;
        let mut refunded_runs = 0u32;
        let mut multi_funded_runs = 0u32;

        for run in 0..64u32 {
            let env = Env::default();
            env.mock_all_auths();
            let initial_supply: i128 = (rng.range(500_000) + 10_000) as i128;
            let fx = setup_escrow(&env, initial_supply);

            let mut model_status = Status::Pending;
            let mut model_milestones: Vec<i128> = Vec::new();
            let mut model_client_bal = initial_supply;
            let mut model_freelancer_bal: i128 = 0;
            let mut funding_count = 0u32;

            for step in 0..24u32 {
                let action = rng.range(12);
                match action {
                    // Valid client funding (positive amount within or exceeding balance)
                    0..=3 => {
                        let amount = if rng.range(8) == 0 {
                            // Attempt over-balance deposit
                            model_client_bal + 1
                        } else {
                            (rng.range(20_000) + 1) as i128
                        };
                        let res = fx.escrow.try_fund_milestone(&fx.client_addr, &amount);
                        let should_succeed =
                            !matches!(model_status, Status::Completed | Status::Refunded)
                                && amount > 0
                                && amount <= model_client_bal;
                        assert_eq!(
                            res.is_ok(),
                            should_succeed,
                            "seed={seed:#x} run={run} step={step}: fund({amount})"
                        );
                        if should_succeed {
                            model_milestones.push(amount);
                            model_client_bal -= amount;
                            model_status = Status::Funded;
                            funding_count += 1;
                        }
                    }
                    // Invalid non-positive funding amounts
                    4 => {
                        let bad_amount = -((rng.range(5_000)) as i128);
                        let res = fx.escrow.try_fund_milestone(&fx.client_addr, &bad_amount);
                        assert!(
                            res.is_err(),
                            "seed={seed:#x} run={run} step={step}: non-positive fund must fail"
                        );
                    }
                    // Unauthorized funder
                    5 => {
                        let actor = match rng.range(3) {
                            0 => &fx.freelancer_addr,
                            1 => &fx.arbiter_addr,
                            _ => &fx.stranger_addr,
                        };
                        let amount = (rng.range(5_000) + 1) as i128;
                        let res = fx.escrow.try_fund_milestone(actor, &amount);
                        assert!(
                            res.is_err(),
                            "seed={seed:#x} run={run} step={step}: unauthorized fund must fail"
                        );
                    }
                    // Authorized release (client or arbiter)
                    6..=7 => {
                        let caller = if action == 6 {
                            &fx.client_addr
                        } else {
                            &fx.arbiter_addr
                        };
                        let res = fx.escrow.try_release_funds(caller);
                        let should_succeed = matches!(model_status, Status::Funded);
                        assert_eq!(
                            res.is_ok(),
                            should_succeed,
                            "seed={seed:#x} run={run} step={step}: release"
                        );
                        if should_succeed {
                            let locked: i128 = model_milestones.iter().sum();
                            model_freelancer_bal += locked;
                            model_milestones.clear();
                            model_status = Status::Completed;
                        }
                    }
                    // Unauthorized release (freelancer or stranger)
                    8 => {
                        let caller = if rng.range(2) == 0 {
                            &fx.freelancer_addr
                        } else {
                            &fx.stranger_addr
                        };
                        let res = fx.escrow.try_release_funds(caller);
                        assert!(
                            res.is_err(),
                            "seed={seed:#x} run={run} step={step}: unauthorized release must fail"
                        );
                    }
                    // Authorized refund (arbiter)
                    9 => {
                        let res = fx.escrow.try_refund_funds(&fx.arbiter_addr);
                        let should_succeed = matches!(model_status, Status::Funded);
                        assert_eq!(
                            res.is_ok(),
                            should_succeed,
                            "seed={seed:#x} run={run} step={step}: refund"
                        );
                        if should_succeed {
                            let locked: i128 = model_milestones.iter().sum();
                            model_client_bal += locked;
                            model_milestones.clear();
                            model_status = Status::Refunded;
                        }
                    }
                    // Unauthorized refund (client, freelancer, or stranger)
                    10 => {
                        let caller = match rng.range(3) {
                            0 => &fx.client_addr,
                            1 => &fx.freelancer_addr,
                            _ => &fx.stranger_addr,
                        };
                        let res = fx.escrow.try_refund_funds(caller);
                        assert!(
                            res.is_err(),
                            "seed={seed:#x} run={run} step={step}: unauthorized refund must fail"
                        );
                    }
                    // Duplicate init attempt must always fail
                    _ => {
                        let res = fx.escrow.try_init(
                            &fx.client_addr,
                            &fx.freelancer_addr,
                            &fx.arbiter_addr,
                            &fx.token_id,
                        );
                        assert!(
                            res.is_err(),
                            "seed={seed:#x} run={run} step={step}: duplicate init must fail"
                        );
                    }
                }

                // Check all invariants after EVERY operation
                let expected_locked: i128 = model_milestones.iter().sum();
                let contract_bal = fx.token.balance(&fx.contract_id);
                let client_bal = fx.token.balance(&fx.client_addr);
                let freelancer_bal = fx.token.balance(&fx.freelancer_addr);

                assert_eq!(
                    fx.escrow.status(),
                    model_status,
                    "seed={seed:#x} run={run} step={step}: status mismatch"
                );
                assert_eq!(
                    fx.escrow.get_amount(),
                    expected_locked,
                    "seed={seed:#x} run={run} step={step}: get_amount != sum of milestones"
                );
                assert_eq!(
                    contract_bal, expected_locked,
                    "seed={seed:#x} run={run} step={step}: token locked != sum of milestones"
                );
                assert_eq!(
                    client_bal, model_client_bal,
                    "seed={seed:#x} run={run} step={step}: client balance mismatch"
                );
                assert_eq!(
                    freelancer_bal, model_freelancer_bal,
                    "seed={seed:#x} run={run} step={step}: freelancer balance mismatch"
                );
                assert_eq!(
                    client_bal + freelancer_bal + contract_bal,
                    initial_supply,
                    "seed={seed:#x} run={run} step={step}: token conservation violated"
                );

                match model_status {
                    Status::Pending => assert_eq!(expected_locked, 0),
                    Status::Funded => assert!(expected_locked > 0),
                    Status::Completed => {
                        assert_eq!(expected_locked, 0);
                        assert!(freelancer_bal > 0);
                    }
                    Status::Refunded => {
                        assert_eq!(expected_locked, 0);
                        assert_eq!(client_bal, initial_supply);
                        assert_eq!(freelancer_bal, 0);
                    }
                }
            }

            if matches!(model_status, Status::Completed) {
                completed_runs += 1;
            }
            if matches!(model_status, Status::Refunded) {
                refunded_runs += 1;
            }
            if funding_count >= 2 {
                multi_funded_runs += 1;
            }
        }

        // Guard against degenerate fuzz coverage
        assert!(
            completed_runs > 0,
            "seed={seed:#x}: expected at least one completed run"
        );
        assert!(
            refunded_runs > 0,
            "seed={seed:#x}: expected at least one refunded run"
        );
        assert!(
            multi_funded_runs > 0,
            "seed={seed:#x}: expected at least one multi-milestone funded run"
        );
    }
}
