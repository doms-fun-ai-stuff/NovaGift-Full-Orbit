#![cfg(test)]
//! Escrow tests. Run with Docker only; see contracts/README.md.

use escrow::{DataKey, EscrowContract, EscrowContractClient, EscrowError, REFUND_WINDOW_LEDGERS};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, EnvTestConfig, Ledger, MockAuth, MockAuthInvoke,
    },
    token,
    xdr::{ScErrorType, ToXdr},
    Address, Bytes, BytesN, Env, IntoVal,
};

/// A test Env that does not write test_snapshots/ into the source tree.
fn new_env() -> Env {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.ledger().with_mut(|li| li.sequence_number = 1_000);
    env
}

/// recipient_hash = sha256( XDR(ScVal::Address(recipient)) || claim_secret )
fn recipient_hash(env: &Env, recipient: &Address, secret: &BytesN<32>) -> BytesN<32> {
    let mut input: Bytes = recipient.clone().to_xdr(env);
    input.append(&Bytes::from(secret.clone()));
    env.crypto().sha256(&input).to_bytes()
}

fn code(e: EscrowError) -> soroban_sdk::Error {
    e.into()
}

/// A missing signature is rejected by the host (not by a contract error).
/// In tests it surfaces as Error(Context, InvalidAction); on the network as
/// Error(Auth, InvalidAction).
fn assert_auth_rejected(e: soroban_sdk::Error) {
    assert!(
        e.is_type(ScErrorType::Auth) || e.is_type(ScErrorType::Context),
        "expected an auth rejection, got {e:?}"
    );
}

struct T {
    env: Env,
    admin: Address,
    sender: Address,
    recipient: Address,
    other: Address,
    token: Address,
    escrow: Address,
}

impl T {
    /// Contract deployed and initialized; sender holds 1000 units.
    fn new() -> T {
        let env = new_env();
        env.mock_all_auths();
        let token_admin = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(token_admin).address();
        let admin = Address::generate(&env);
        let sender = Address::generate(&env);
        let recipient = Address::generate(&env);
        let other = Address::generate(&env);
        token::StellarAssetClient::new(&env, &token).mint(&sender, &1000);
        let escrow = env.register_contract(None, EscrowContract);
        EscrowContractClient::new(&env, &escrow).initialize(&admin);
        T { env, admin, sender, recipient, other, token, escrow }
    }
    fn client(&self) -> EscrowContractClient<'_> {
        EscrowContractClient::new(&self.env, &self.escrow)
    }
    fn balance(&self, who: &Address) -> i128 {
        token::Client::new(&self.env, &self.token).balance(who)
    }
    fn now(&self) -> u32 {
        self.env.ledger().sequence()
    }
    fn set_ledger(&self, seq: u32) {
        self.env.ledger().with_mut(|li| li.sequence_number = seq);
    }
    fn id(&self, b: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[b; 32])
    }
    /// Create an escrow for `recipient`; returns (escrow_id, claim_secret).
    fn create(&self, b: u8, amount: i128, expiry: u32) -> (BytesN<32>, BytesN<32>) {
        let id = self.id(b);
        let secret = BytesN::from_array(&self.env, &[b.wrapping_add(100); 32]);
        let hash = recipient_hash(&self.env, &self.recipient, &secret);
        self.client()
            .create_escrow(&id, &self.sender, &hash, &self.token, &amount, &expiry);
        (id, secret)
    }
}

// ---------------------------------------------------------------------------
// The four original tests (kept, adapted to the hardened contract)
// ---------------------------------------------------------------------------

#[test]
fn test_create_and_claim_escrow() {
    let t = T::new();
    let (id, secret) = t.create(1, 500, t.now() + 1000);
    assert_eq!(t.balance(&t.sender), 500);
    assert_eq!(t.balance(&t.escrow), 500);

    t.client().claim(&id, &t.recipient, &secret);
    assert_eq!(t.balance(&t.recipient), 500);
    assert_eq!(t.balance(&t.escrow), 0);

    let data = t.client().get_escrow(&id);
    assert!(data.is_claimed);
    assert!(!data.is_refunded);
}

#[test]
fn test_refund_after_expiry() {
    let t = T::new();
    let expiry = t.now() + 10;
    let (id, _) = t.create(3, 300, expiry);
    assert_eq!(t.balance(&t.sender), 700);

    t.set_ledger(expiry + 1);
    t.client().refund(&id);
    assert_eq!(t.balance(&t.sender), 1000);

    let data = t.client().get_escrow(&id);
    assert!(!data.is_claimed);
    assert!(data.is_refunded);
}

#[test]
#[should_panic(expected = "Error(Contract, #11)")] // NotExpired
fn test_cannot_refund_before_expiry() {
    let t = T::new();
    let (id, _) = t.create(5, 300, t.now() + 1000);
    t.client().refund(&id);
}

#[test]
#[should_panic(expected = "Error(Contract, #8)")] // AlreadyClaimed
fn test_cannot_refund_claimed_escrow() {
    let t = T::new();
    let expiry = t.now() + 100;
    let (id, secret) = t.create(7, 300, expiry);
    t.client().claim(&id, &t.recipient, &secret);
    t.set_ledger(expiry + 1);
    t.client().refund(&id);
}

// ---------------------------------------------------------------------------
// Initialization and admin
// ---------------------------------------------------------------------------

#[test]
fn second_initialize_is_refused() {
    let t = T::new();
    let attacker = t.other.clone();
    assert_eq!(
        t.client().try_initialize(&attacker),
        Err(Ok(code(EscrowError::AlreadyInitialized)))
    );
    assert_eq!(
        t.client().try_initialize(&t.admin),
        Err(Ok(code(EscrowError::AlreadyInitialized)))
    );
}

#[test]
fn admin_refund_only_by_real_admin() {
    let t = T::new();
    let (id, _) = t.create(20, 200, t.now() + 1000);
    let args: soroban_sdk::Vec<soroban_sdk::Val> = (id.clone(),).into_val(&t.env);

    // An outsider's signature is not enough.
    t.env.mock_auths(&[MockAuth {
        address: &t.other,
        invoke: &MockAuthInvoke {
            contract: &t.escrow,
            fn_name: "admin_refund",
            args: args.clone(),
            sub_invokes: &[],
        },
    }]);
    let res = t.client().try_admin_refund(&id);
    assert_auth_rejected(res.unwrap_err().unwrap());
    assert_eq!(t.balance(&t.escrow), 200);

    // The real admin can refund before expiry; funds go to the sender.
    t.env.mock_auths(&[MockAuth {
        address: &t.admin,
        invoke: &MockAuthInvoke {
            contract: &t.escrow,
            fn_name: "admin_refund",
            args,
            sub_invokes: &[],
        },
    }]);
    t.client().admin_refund(&id);
    assert_eq!(t.balance(&t.sender), 1000);
    assert!(t.client().get_escrow(&id).is_refunded);
}

#[test]
fn admin_refund_before_initialize_is_refused() {
    let env = new_env();
    env.mock_all_auths();
    let escrow = env.register_contract(None, EscrowContract);
    let client = EscrowContractClient::new(&env, &escrow);
    let id = BytesN::from_array(&env, &[9; 32]);
    assert_eq!(
        client.try_admin_refund(&id),
        Err(Ok(code(EscrowError::NotInitialized)))
    );
}

// ---------------------------------------------------------------------------
// Creation rules
// ---------------------------------------------------------------------------

#[test]
fn zero_amount_is_refused() {
    let t = T::new();
    let h = recipient_hash(&t.env, &t.recipient, &t.id(1));
    let res = t
        .client()
        .try_create_escrow(&t.id(30), &t.sender, &h, &t.token, &0, &(t.now() + 100));
    assert_eq!(res, Err(Ok(code(EscrowError::InvalidAmount))));
    assert_eq!(t.balance(&t.sender), 1000);
}

#[test]
fn negative_amount_is_refused() {
    let t = T::new();
    let h = recipient_hash(&t.env, &t.recipient, &t.id(1));
    let res = t
        .client()
        .try_create_escrow(&t.id(31), &t.sender, &h, &t.token, &-5, &(t.now() + 100));
    assert_eq!(res, Err(Ok(code(EscrowError::InvalidAmount))));
    assert_eq!(t.balance(&t.sender), 1000);
}

#[test]
fn past_or_current_expiry_is_refused() {
    let t = T::new();
    let h = recipient_hash(&t.env, &t.recipient, &t.id(1));
    for expiry in [1, t.now() - 1, t.now()] {
        let res = t
            .client()
            .try_create_escrow(&t.id(32), &t.sender, &h, &t.token, &10, &expiry);
        assert_eq!(res, Err(Ok(code(EscrowError::ExpiryNotInFuture))));
    }
    assert_eq!(t.balance(&t.sender), 1000);
}

#[test]
fn expiry_beyond_max_ttl_is_refused() {
    let t = T::new();
    let max_ttl = t.env.as_contract(&t.escrow, || t.env.storage().max_ttl());
    let h = recipient_hash(&t.env, &t.recipient, &t.id(1));
    // Too far: the record could not be kept alive through the refund window.
    let too_far = t.now() + max_ttl - REFUND_WINDOW_LEDGERS + 1;
    let res = t
        .client()
        .try_create_escrow(&t.id(33), &t.sender, &h, &t.token, &10, &too_far);
    assert_eq!(res, Err(Ok(code(EscrowError::ExpiryTooFar))));
    // The furthest allowed expiry works.
    let furthest = too_far - 1;
    t.client()
        .create_escrow(&t.id(33), &t.sender, &h, &t.token, &10, &furthest);
}

#[test]
fn duplicate_escrow_id_is_refused() {
    let t = T::new();
    let (id, _) = t.create(34, 10, t.now() + 100);
    let h = recipient_hash(&t.env, &t.recipient, &t.id(1));
    let res = t
        .client()
        .try_create_escrow(&id, &t.sender, &h, &t.token, &10, &(t.now() + 100));
    assert_eq!(res, Err(Ok(code(EscrowError::EscrowExists))));
    assert_eq!(t.balance(&t.escrow), 10);
}

#[test]
fn unknown_escrow_is_reported() {
    let t = T::new();
    let missing = t.id(99);
    assert_eq!(
        t.client().try_get_escrow(&missing),
        Err(Ok(code(EscrowError::EscrowNotFound)))
    );
    assert_eq!(
        t.client().try_claim(&missing, &t.recipient, &missing),
        Err(Ok(code(EscrowError::EscrowNotFound)))
    );
    assert_eq!(
        t.client().try_refund(&missing),
        Err(Ok(code(EscrowError::EscrowNotFound)))
    );
}

// ---------------------------------------------------------------------------
// Claim rules
// ---------------------------------------------------------------------------

#[test]
fn wrong_secret_is_refused() {
    let t = T::new();
    let (id, _) = t.create(40, 100, t.now() + 100);
    let wrong = t.id(0xEE);
    assert_eq!(
        t.client().try_claim(&id, &t.recipient, &wrong),
        Err(Ok(code(EscrowError::InvalidRecipientOrSecret)))
    );
    assert_eq!(t.balance(&t.escrow), 100);
}

#[test]
fn wrong_party_with_right_secret_is_refused() {
    let t = T::new();
    let (id, secret) = t.create(41, 100, t.now() + 100);
    assert_eq!(
        t.client().try_claim(&id, &t.other, &secret),
        Err(Ok(code(EscrowError::InvalidRecipientOrSecret)))
    );
    assert_eq!(t.balance(&t.other), 0);
    assert_eq!(t.balance(&t.escrow), 100);
}

#[test]
fn claim_needs_recipient_signature() {
    let t = T::new();
    let (id, secret) = t.create(42, 100, t.now() + 100);
    // Someone else signs a claim naming the recipient: rejected by auth.
    t.env.mock_auths(&[MockAuth {
        address: &t.other,
        invoke: &MockAuthInvoke {
            contract: &t.escrow,
            fn_name: "claim",
            args: (id.clone(), t.recipient.clone(), secret.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    let res = t.client().try_claim(&id, &t.recipient, &secret);
    assert_auth_rejected(res.unwrap_err().unwrap());
    assert_eq!(t.balance(&t.escrow), 100);
}

#[test]
fn double_claim_is_refused() {
    let t = T::new();
    let (id, secret) = t.create(43, 100, t.now() + 100);
    t.client().claim(&id, &t.recipient, &secret);
    assert_eq!(
        t.client().try_claim(&id, &t.recipient, &secret),
        Err(Ok(code(EscrowError::AlreadyClaimed)))
    );
    assert_eq!(t.balance(&t.recipient), 100);
}

#[test]
fn claim_after_refund_is_refused() {
    let t = T::new();
    let expiry = t.now() + 10;
    let (id, secret) = t.create(44, 100, expiry);
    t.set_ledger(expiry);
    t.client().refund(&id);
    assert_eq!(
        t.client().try_claim(&id, &t.recipient, &secret),
        Err(Ok(code(EscrowError::AlreadyRefunded)))
    );
    assert_eq!(t.balance(&t.recipient), 0);
    assert_eq!(t.balance(&t.sender), 1000);
}

// ---------------------------------------------------------------------------
// Refund rules
// ---------------------------------------------------------------------------

#[test]
fn refund_before_expiry_is_refused_and_works_from_expiry_ledger() {
    let t = T::new();
    let expiry = t.now() + 10;
    let (id, _) = t.create(50, 100, expiry);
    t.set_ledger(expiry - 1);
    assert_eq!(
        t.client().try_refund(&id),
        Err(Ok(code(EscrowError::NotExpired)))
    );
    t.set_ledger(expiry);
    t.client().refund(&id);
    assert_eq!(t.balance(&t.sender), 1000);
    assert_eq!(
        t.client().try_refund(&id),
        Err(Ok(code(EscrowError::AlreadyRefunded)))
    );
}

#[test]
fn refund_needs_sender_signature() {
    let t = T::new();
    let expiry = t.now() + 10;
    let (id, _) = t.create(51, 100, expiry);
    t.set_ledger(expiry + 1);
    t.env.mock_auths(&[MockAuth {
        address: &t.other,
        invoke: &MockAuthInvoke {
            contract: &t.escrow,
            fn_name: "refund",
            args: (id.clone(),).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    let res = t.client().try_refund(&id);
    assert_auth_rejected(res.unwrap_err().unwrap());
    assert_eq!(t.balance(&t.escrow), 100);
}

// ---------------------------------------------------------------------------
// Storage time-to-live
// ---------------------------------------------------------------------------

#[test]
fn storage_ttl_covers_expiry_and_refund_window() {
    let t = T::new();
    let start = t.now();
    let expiry = start + 120_960; // about 7 days
    let (id, _) = t.create(60, 100, expiry);
    let needed = (expiry - start) + REFUND_WINDOW_LEDGERS;
    let (entry_ttl, instance_ttl) = t.env.as_contract(&t.escrow, || {
        (
            t.env.storage().persistent().get_ttl(&DataKey::Escrow(id.clone())),
            t.env.storage().instance().get_ttl(),
        )
    });
    assert!(entry_ttl >= needed, "entry ttl {entry_ttl} < {needed}");
    assert!(instance_ttl >= needed, "instance ttl {instance_ttl} < {needed}");

    // With no other activity, the record is still readable (not archived) on
    // the last ledger of the refund window. (The token balance entry belongs
    // to the token contract; on the network, Protocol 23+ restores an archived
    // entry automatically inside the claim/refund transaction.)
    t.set_ledger(start + needed);
    let data = t.client().get_escrow(&id);
    assert!(!data.is_claimed && !data.is_refunded);
    assert_eq!(data.expiry_ledger, expiry);
}
