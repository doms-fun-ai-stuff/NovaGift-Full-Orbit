//! NovaPass keepsake: one collection of optional NFT concert stubs.
//!
//! A guest who was admitted to the event may ask NovaGift to save their stamped
//! stub as an NFT. The token is a collectible only: it grants no admission,
//! re-entry, payment or perk, and nothing at the door reads this contract.
//!
//! Rules this contract enforces by itself:
//!
//! * Only the issuer named at deployment can mint. The issuer cannot be changed
//!   or handed over: this contract exposes no ownership functions.
//! * A token number is issued at most once, for ever. The OpenZeppelin base
//!   (`stellar-tokens` 0.8.0, `mint_with_id`) does not refuse a number that
//!   already exists and would overwrite its owner, so `mint` keeps its own
//!   record of issued numbers and refuses a repeat with `AlreadyIssued`. The
//!   record is separate from the current owner, so a number stays used after a
//!   transfer.
//! * Token number 0 is never issued, so an unset number can never be minted.
//! * The base URI is fixed at deployment and must have the shape
//!   `https://<host>[:<port>]/.../` without `?` and `#`; the name and symbol
//!   are bounded. This is a check of shape only: the contract cannot know
//!   whether the host exists or what it serves, now or later.
//!
//! Storage, entry by entry:
//!
//! * The issued-number record is a persistent entry. It is extended at mint
//!   only; `is_issued` reads it and does not renew it.
//! * The issuer and the collection details are in the contract instance. A
//!   mint also asks to extend the instance, and with it the contract code,
//!   which is a separate entry with its own lifetime.
//! * The base's owner and balance entries are persistent entries of their own.
//!   They start at the network's minimum and the base extends them when it
//!   reads them, so their lifetimes differ from the record's.
//! * Approvals are temporary entries. When their time runs out they are
//!   deleted, not archived.
//!
//! When a persistent entry's time runs out, Stellar archives it; it is not
//! deleted and can never be re-created, only restored (Stellar documentation,
//! "State archival"). So a record that has run out never frees its number: a
//! later `mint` of that number restores the record and is refused, or fails.
//! An archived instance makes every function fail, reads included, until it is
//! restored. There is no scheduled renewal in this pilot.
//!
//! Everything else (balance, owner_of, transfer, transfer_from, approve,
//! approve_for_all, get_approved, is_approved_for_all, name, symbol,
//! token_uri) is the unmodified OpenZeppelin `NonFungibleToken` base. The
//! issuer has no special right to move a token.
//!
//! Public data: the collection name and symbol, the base URI, token numbers,
//! owner addresses, the issuer address, approvals and every event. No name,
//! email, ticket number or entry credential is ever passed to this contract.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, Address, Env, String,
};
use stellar_access::ownable::{get_owner, set_owner};
use stellar_macros::only_owner;
use stellar_tokens::non_fungible::{Base, Compose, NonFungibleToken};

#[cfg(test)]
mod test;

/// About 30 days of ledgers at 5 seconds each. A mint extends the new
/// issued-number record, and the contract instance with its code, to this
/// many ledgers, but only an entry that has less than the threshold below
/// left. So what a mint guarantees is the threshold (501,120 ledgers, about 29
/// days), not this figure: an instance with 510,000 left is not extended.
/// Where the network's own minimum for a new persistent entry is already
/// longer, nothing changes for the record. This is not a renewal plan.
const KEEP_ALIVE_LEDGERS: u32 = 30 * 17_280;
/// Extend only an entry with less than this left.
const KEEP_ALIVE_THRESHOLD: u32 = KEEP_ALIVE_LEDGERS - 17_280;
/// The longest base URI the OpenZeppelin base accepts.
const MAX_BASE_URI: usize = 200;
/// The longest name and symbol the OpenZeppelin base accepts.
const MAX_NAME: u32 = 40;
const MAX_SYMBOL: u32 = 10;
const HTTPS: &[u8] = b"https://";

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum KeepsakeError {
    /// This token number has been issued before. A keepsake is never issued twice.
    AlreadyIssued = 1,
    /// Token number 0 is never issued.
    InvalidTokenNumber = 2,
    /// The base URI must be "https://", then a host name of letters, digits,
    /// dots and hyphens that starts with a letter or digit, then optionally
    /// ":" and a port from 1 to 65535, then a path of printable ASCII without
    /// "?" and "#" that ends with "/"; at most 200 bytes in all.
    InvalidBaseUri = 3,
    /// The name must be 1 to 40 bytes long and the symbol 1 to 10.
    InvalidDetails = 4,
}

#[contracttype]
pub enum DataKey {
    /// Present once the token number has been issued. Never removed.
    Issued(u32),
}

#[contract]
pub struct NovaPassKeepsake;

#[contractimpl]
impl NovaPassKeepsake {
    /// Sets the only account that can mint, and the public collection details.
    /// All four are fixed for the life of the contract. A token's URI is
    /// `base_uri` followed by its number.
    pub fn __constructor(e: &Env, issuer: Address, base_uri: String, name: String, symbol: String) {
        let len = base_uri.len() as usize;
        // "https://", at least one byte of host, and the final "/".
        if len < HTTPS.len() + 2 || len > MAX_BASE_URI {
            panic_with_error!(e, KeepsakeError::InvalidBaseUri);
        }
        let mut bytes = [0u8; MAX_BASE_URI];
        base_uri.copy_into_slice(&mut bytes[..len]);
        let uri = &bytes[..len];
        if &uri[..HTTPS.len()] != HTTPS || uri[len - 1] != b'/' {
            panic_with_error!(e, KeepsakeError::InvalidBaseUri);
        }
        // The host runs to the first "/" after the scheme (there is one: the last byte).
        let rest = &uri[HTTPS.len()..];
        let host_len = rest.iter().position(|b| *b == b'/').unwrap_or(0);
        let host = &rest[..host_len];
        // A host name, then at most one ":" with a port of 1 to 5 digits.
        let host_name_len = host.iter().position(|b| *b == b':').unwrap_or(host_len);
        let (host_name, port) = host.split_at(host_name_len);
        let host_name_ok = !host_name.is_empty()
            && host_name[0].is_ascii_alphanumeric()
            && host_name.iter().all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'.' | b'-'));
        // `port` is empty, or ":" and a decimal number from 1 to 65535.
        let port_ok = port.is_empty()
            || ((2..=6).contains(&port.len())
                && port[1..].iter().all(|b| b.is_ascii_digit())
                && (1..=65_535)
                    .contains(&port[1..].iter().fold(0u32, |n, b| n * 10 + (*b - b'0') as u32)));
        // No "?" and no "#": what follows either is not part of the path, so every
        // token's address would name the same resource.
        let path_ok = rest[host_len..]
            .iter()
            .all(|b| (0x21..=0x7e).contains(b) && !matches!(*b, b'?' | b'#'));
        if !host_name_ok || !port_ok || !path_ok {
            panic_with_error!(e, KeepsakeError::InvalidBaseUri);
        }
        if name.len() == 0 || name.len() > MAX_NAME || symbol.len() == 0 || symbol.len() > MAX_SYMBOL {
            panic_with_error!(e, KeepsakeError::InvalidDetails);
        }
        set_owner(e, &issuer);
        Base::set_metadata(e, base_uri, name, symbol);
    }

    /// Issues token `token_id` to `to`. Needs the issuer's authorization and
    /// nobody else's: the recipient signs nothing.
    ///
    /// Fails with `AlreadyIssued` when the number was ever issued before, and
    /// with `InvalidTokenNumber` for 0. A refused call changes nothing.
    #[only_owner]
    pub fn mint(e: &Env, to: Address, token_id: u32) {
        if token_id == 0 {
            panic_with_error!(e, KeepsakeError::InvalidTokenNumber);
        }
        let issued = DataKey::Issued(token_id);
        if e.storage().persistent().has(&issued) {
            panic_with_error!(e, KeepsakeError::AlreadyIssued);
        }
        e.storage().persistent().set(&issued, &true);
        e.storage().persistent().extend_ttl(&issued, KEEP_ALIVE_THRESHOLD, KEEP_ALIVE_LEDGERS);
        e.storage().instance().extend_ttl(KEEP_ALIVE_THRESHOLD, KEEP_ALIVE_LEDGERS);
        <Self as NonFungibleToken>::ContractType::mint_with_id(e, &to, token_id);
    }

    /// Whether this token number has ever been issued. Read-only.
    pub fn is_issued(e: &Env, token_id: u32) -> bool {
        e.storage().persistent().has(&DataKey::Issued(token_id))
    }

    /// The only account that can mint. Read-only.
    pub fn issuer(e: &Env) -> Address {
        get_owner(e).expect("the issuer is set at deployment")
    }
}

#[contractimpl(contracttrait)]
impl NonFungibleToken for NovaPassKeepsake {
    type ContractType = Compose<(Base,)>;
}
