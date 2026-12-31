#![no_std]
//! NovaGift escrow: a one-to-one gift held by this contract until the
//! intended recipient claims it, or the sender takes it back after expiry.
//!
//! STATUS: technical preview. Tested on Stellar Testnet, NOT audited, and NOT
//! used by NovaGift Studio (Studio holds event funds in an operator-held
//! account). See contracts/README.md.
//!
//! Claim rule: `recipient_hash = sha256(XDR(ScVal::Address(recipient)) || claim_secret)`.
//! The sender must therefore know the recipient's address when the gift is
//! created; the 32-byte `claim_secret` is revealed by the claim transaction.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token, xdr::ToXdr,
    Address, Bytes, BytesN, Env, Symbol,
};

/// About one day of ledgers at ~5 s per ledger.
pub const DAY_IN_LEDGERS: u32 = 17_280;
/// After expiry the record is kept alive this much longer so the sender has
/// time to call `refund`.
pub const REFUND_WINDOW_LEDGERS: u32 = 30 * DAY_IN_LEDGERS;
/// Keep the contract instance (admin, code) alive while it is in use.
const INSTANCE_BUMP_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const INSTANCE_BUMP_TO: u32 = 30 * DAY_IN_LEDGERS;

#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct EscrowData {
    pub sender: Address,
    pub recipient_hash: BytesN<32>,
    pub token: Address,
    pub amount: i128,
    pub expiry_ledger: u32,
    pub is_claimed: bool,
    pub is_refunded: bool,
}

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Escrow(BytesN<32>), // escrow_id
    Admin,
}

/// Every failure has its own code (shown as `Error(Contract, #n)`).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EscrowError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    EscrowExists = 3,
    EscrowNotFound = 4,
    InvalidAmount = 5,
    ExpiryNotInFuture = 6,
    ExpiryTooFar = 7,
    AlreadyClaimed = 8,
    AlreadyRefunded = 9,
    InvalidRecipientOrSecret = 10,
    NotExpired = 11,
}

/// Keep the instance (admin) and the contract code alive for at least
/// `at_least` more ledgers, and never less than the default window.
fn bump_instance(env: &Env, at_least: u32) {
    let max = env.storage().max_ttl();
    let extend_to = at_least.max(INSTANCE_BUMP_TO).min(max);
    let threshold = at_least.max(INSTANCE_BUMP_THRESHOLD).min(extend_to);
    env.storage().instance().extend_ttl(threshold, extend_to);
}

fn load(env: &Env, escrow_id: &BytesN<32>) -> EscrowData {
    env.storage()
        .persistent()
        .get(&DataKey::Escrow(escrow_id.clone()))
        .unwrap_or_else(|| panic_with_error!(env, EscrowError::EscrowNotFound))
}

fn ensure_open(env: &Env, escrow: &EscrowData) {
    if escrow.is_claimed {
        panic_with_error!(env, EscrowError::AlreadyClaimed);
    }
    if escrow.is_refunded {
        panic_with_error!(env, EscrowError::AlreadyRefunded);
    }
}

#[contract]
pub struct EscrowContract;

#[contractimpl]
impl EscrowContract {
    /// Set the admin. Callable exactly once; a second call fails with
    /// `AlreadyInitialized` (#1). Call it right after deploying and check that
    /// it succeeded: if it fails with #1, someone else initialized first, so
    /// deploy again.
    pub fn initialize(env: Env, admin: Address) {
        if env.storage().instance().has(&DataKey::Admin) {
            panic_with_error!(&env, EscrowError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        bump_instance(&env, 0);
    }

    /// Create a new escrow funded by `sender` (who must authorize it).
    /// `amount` must be > 0 and `expiry_ledger` must be a future ledger no
    /// further away than the network's maximum entry TTL minus the refund
    /// window. Returns `escrow_id`.
    pub fn create_escrow(
        env: Env,
        escrow_id: BytesN<32>,
        sender: Address,
        recipient_hash: BytesN<32>,
        token: Address,
        amount: i128,
        expiry_ledger: u32,
    ) -> BytesN<32> {
        sender.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, EscrowError::InvalidAmount);
        }
        let now = env.ledger().sequence();
        if expiry_ledger <= now {
            panic_with_error!(&env, EscrowError::ExpiryNotInFuture);
        }
        // Keep the record alive until expiry plus the refund window.
        let live_for = (expiry_ledger - now).saturating_add(REFUND_WINDOW_LEDGERS);
        if live_for > env.storage().max_ttl() {
            panic_with_error!(&env, EscrowError::ExpiryTooFar);
        }

        let key = DataKey::Escrow(escrow_id.clone());
        if env.storage().persistent().has(&key) {
            panic_with_error!(&env, EscrowError::EscrowExists);
        }

        // Transfer tokens from sender to contract
        token::Client::new(&env, &token).transfer(&sender, &env.current_contract_address(), &amount);

        let escrow = EscrowData {
            sender,
            recipient_hash,
            token,
            amount,
            expiry_ledger,
            is_claimed: false,
            is_refunded: false,
        };
        env.storage().persistent().set(&key, &escrow);
        env.storage().persistent().extend_ttl(&key, live_for, live_for);
        // The instance (code) must outlive every open escrow too.
        bump_instance(&env, live_for);

        env.events()
            .publish((Symbol::new(&env, "escrow_created"),), (escrow_id.clone(),));

        escrow_id
    }

    /// Claim escrow funds. `recipient` must authorize, and
    /// sha256(XDR(recipient) || claim_secret) must equal the stored hash.
    pub fn claim(env: Env, escrow_id: BytesN<32>, recipient: Address, claim_secret: BytesN<32>) {
        recipient.require_auth();

        let mut escrow = load(&env, &escrow_id);
        ensure_open(&env, &escrow);

        // recipient_hash = sha256( XDR(ScVal::Address(recipient)) || claim_secret )
        let mut hash_input: Bytes = recipient.clone().to_xdr(&env);
        hash_input.append(&Bytes::from(claim_secret));
        let computed_hash: BytesN<32> = env.crypto().sha256(&hash_input).to_bytes();
        if computed_hash != escrow.recipient_hash {
            panic_with_error!(&env, EscrowError::InvalidRecipientOrSecret);
        }

        // Record the claim, then pay out.
        escrow.is_claimed = true;
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id.clone()), &escrow);
        token::Client::new(&env, &escrow.token).transfer(
            &env.current_contract_address(),
            &recipient,
            &escrow.amount,
        );
        bump_instance(&env, 0);

        env.events().publish(
            (Symbol::new(&env, "escrow_claimed"),),
            (escrow_id, recipient, env.ledger().sequence()),
        );
    }

    /// Refund escrow to sender. Only the sender can call it, and only from
    /// `expiry_ledger` onwards.
    pub fn refund(env: Env, escrow_id: BytesN<32>) {
        let escrow = load(&env, &escrow_id);
        escrow.sender.require_auth();
        ensure_open(&env, &escrow);
        if env.ledger().sequence() < escrow.expiry_ledger {
            panic_with_error!(&env, EscrowError::NotExpired);
        }
        Self::pay_back(&env, escrow_id, escrow);
    }

    /// Admin can force a refund to the sender at any time (emergency).
    pub fn admin_refund(env: Env, escrow_id: BytesN<32>) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .unwrap_or_else(|| panic_with_error!(&env, EscrowError::NotInitialized));
        admin.require_auth();

        let escrow = load(&env, &escrow_id);
        ensure_open(&env, &escrow);
        Self::pay_back(&env, escrow_id, escrow);
    }

    /// Get escrow details
    pub fn get_escrow(env: Env, escrow_id: BytesN<32>) -> EscrowData {
        load(&env, &escrow_id)
    }
}

impl EscrowContract {
    fn pay_back(env: &Env, escrow_id: BytesN<32>, mut escrow: EscrowData) {
        escrow.is_refunded = true;
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id.clone()), &escrow);
        token::Client::new(env, &escrow.token).transfer(
            &env.current_contract_address(),
            &escrow.sender,
            &escrow.amount,
        );
        bump_instance(env, 0);

        env.events().publish(
            (Symbol::new(env, "escrow_refunded"),),
            (escrow_id, escrow.sender, env.ledger().sequence()),
        );
    }
}
