//! Tests in the Soroban test environment. No network is involved.
//!
//! Authorization tests use `mock_auths` with one exact entry, so only the named
//! signer and the named call are authorized; everything else is enforced.
//! Tests about token numbers use `mock_all_auths`, because who signs is not
//! their subject. Every refusal is checked for its own error, not for "any error".
extern crate std;

use soroban_sdk::{
    contract, contracterror, contractimpl, map,
    testutils::{
        storage::Persistent as _, Address as _, AuthorizedFunction, AuthorizedInvocation,
        Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    vec,
    xdr::{ScErrorCode, ScErrorType},
    Address, Env, Error, IntoVal, String, Symbol, Val, Vec,
};
use stellar_tokens::non_fungible::{Base, Compose, NonFungibleToken};

use crate::{DataKey, KeepsakeError, NovaPassKeepsake, NovaPassKeepsakeClient};

const BASE_URI: &str = "https://example.invalid/after-hours/";
/// The OpenZeppelin base's error for a token that does not exist.
const NON_EXISTENT_TOKEN: u32 = 200;
/// The OpenZeppelin base's error for a transfer by someone without approval.
const INSUFFICIENT_APPROVAL: u32 = 202;
/// The OpenZeppelin base's error for an approval by someone who is neither the holder nor its operator.
const INVALID_APPROVER: u32 = 203;

struct World<'a> {
    e: Env,
    issuer: Address,
    client: NovaPassKeepsakeClient<'a>,
}

fn try_deploy(e: &Env, issuer: &Address, base_uri: &str, name: &str, symbol: &str) -> Address {
    e.register(
        NovaPassKeepsake,
        (
            issuer.clone(),
            String::from_str(e, base_uri),
            String::from_str(e, name),
            String::from_str(e, symbol),
        ),
    )
}

fn deploy<'a>(e: &Env, issuer: &Address, base_uri: &str) -> NovaPassKeepsakeClient<'a> {
    NovaPassKeepsakeClient::new(e, &try_deploy(e, issuer, base_uri, "After Hours", "AFTR"))
}

fn world<'a>() -> World<'a> {
    let e = Env::default();
    let issuer = Address::generate(&e);
    let client = deploy(&e, &issuer, BASE_URI);
    World { e, issuer, client }
}

/// Authorizes exactly one call, `mint(to, token_id)`, signed by `signer`.
fn sign_mint(w: &World, signer: &Address, to: &Address, token_id: u32) {
    w.e.mock_auths(&[MockAuth {
        address: signer,
        invoke: &MockAuthInvoke {
            contract: &w.client.address,
            fn_name: "mint",
            args: (to.clone(), token_id).into_val(&w.e),
            sub_invokes: &[],
        },
    }]);
}

fn contract_error(code: u32) -> Error {
    Error::from_contract_error(code)
}

fn keepsake_error(error: KeepsakeError) -> Error {
    contract_error(error as u32)
}

/// What a `try_` call reports when the host itself refuses the call (here: a
/// required signature is missing or covers another call). The host hides its
/// own reason from callers and reports this one code; it is never a contract
/// error. The exact reason, `Error(Auth, InvalidAction)`, is asserted by the
/// `should_panic` tests beside each of these.
fn not_authorized() -> Error {
    Error::from_type_and_code(ScErrorType::Context, ScErrorCode::InvalidAction)
}

fn assert_not_issued(w: &World, who: &Address, token_id: u32) {
    assert!(!w.client.is_issued(&token_id));
    assert_eq!(
        w.client.try_owner_of(&token_id).unwrap_err(),
        Ok(contract_error(NON_EXISTENT_TOKEN))
    );
    assert_eq!(w.client.balance(who), 0);
}

/// A string of exactly `len` bytes that is a well-formed base URI.
fn uri_of_length(len: usize) -> std::string::String {
    let mut uri = std::string::String::from("https://example.invalid/");
    while uri.len() < len - 1 {
        uri.push('a');
    }
    uri.push('/');
    assert_eq!(uri.len(), len);
    uri
}

// ---------------------------------------------------------------------------
// The finding that shapes this contract: the library alone overwrites.
// ---------------------------------------------------------------------------

/// The OpenZeppelin base with nothing added: `raw_mint` is the library's
/// `mint_with_id` and no more. Exists only to show what the library does.
#[contract]
pub struct BareBase;

#[contractimpl]
impl BareBase {
    pub fn __constructor(e: &Env) {
        Base::set_metadata(
            e,
            String::from_str(e, "https://example.invalid/bare/"),
            String::from_str(e, "Bare"),
            String::from_str(e, "BARE"),
        );
    }

    pub fn raw_mint(e: &Env, to: Address, token_id: u32) {
        <Self as NonFungibleToken>::ContractType::mint_with_id(e, &to, token_id);
    }
}

#[contractimpl(contracttrait)]
impl NonFungibleToken for BareBase {
    type ContractType = Compose<(Base,)>;
}

#[test]
fn the_library_alone_lets_a_second_mint_overwrite_the_owner() {
    let e = Env::default();
    let id = e.register(BareBase, ());
    let bare = BareBaseClient::new(&e, &id);
    let first = Address::generate(&e);
    let second = Address::generate(&e);

    bare.raw_mint(&first, &7);
    assert_eq!(bare.owner_of(&7), first);

    // No refusal: the same number is minted again to somebody else.
    bare.raw_mint(&second, &7);
    assert_eq!(bare.owner_of(&7), second);
    // The first holder's count is left as it was, although they own nothing now.
    assert_eq!(bare.balance(&first), 1);
    assert_eq!(bare.balance(&second), 1);
}

// ---------------------------------------------------------------------------
// Deployment
// ---------------------------------------------------------------------------

#[test]
fn deployment_sets_the_issuer_and_the_public_details() {
    let w = world();
    assert_eq!(w.client.issuer(), w.issuer);
    assert_eq!(w.client.name(), String::from_str(&w.e, "After Hours"));
    assert_eq!(w.client.symbol(), String::from_str(&w.e, "AFTR"));
}

#[test]
fn deployment_accepts_a_base_uri_of_exactly_200_bytes() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    let uri = uri_of_length(200);
    let client = deploy(&e, &issuer, &uri);
    e.mock_all_auths();
    let maya = Address::generate(&e);
    client.mint(&maya, &7);
    let mut expected = uri.clone();
    expected.push('7');
    assert_eq!(client.token_uri(&7), String::from_str(&e, &expected));
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_base_uri_of_201_bytes() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, &uri_of_length(201));
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_base_uri_without_a_trailing_slash() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid/after-hours");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_an_empty_base_uri() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_base_uri_that_is_only_a_slash() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_base_uri_that_is_not_https() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "http://example.invalid/after-hours/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_base_uri_without_a_host() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https:///");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_base_uri_whose_host_is_not_a_host_name() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://?/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_base_uri_whose_host_starts_with_a_dot() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://.invalid/after-hours/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_an_empty_host_before_a_path() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https:///a/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_host_with_a_character_outside_host_names() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://a@b/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_host_with_two_colons() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://a:b:c/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_host_with_a_colon_and_no_port() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid:/after-hours/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_port_that_is_not_a_number() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid:80a/after-hours/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_port_of_six_digits() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid:123456/after-hours/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_port_without_a_host_name() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://:8443/after-hours/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_question_mark_in_the_path() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid/after-hours?n=/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_hash_in_the_path() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid/#/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_port_with_letters_and_a_second_colon() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid:abc:9/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_port_zero() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid:0/after-hours/");
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_port_above_65535() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid:65536/after-hours/");
}

#[test]
fn deployment_accepts_a_host_with_a_port_and_a_bare_host() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    let with_port = deploy(&e, &issuer, "https://example.invalid:8443/after-hours/");
    assert_eq!(with_port.issuer(), issuer);
    let bare = deploy(&e, &issuer, "https://example.invalid/");
    assert_eq!(bare.issuer(), issuer);
    let longest_port = deploy(&e, &issuer, "https://example.invalid:65535/");
    assert_eq!(longest_port.issuer(), issuer);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_base_uri_with_a_space() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid/after hours/");
}

#[test]
fn deployment_accepts_the_longest_name_and_symbol() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    let name = "N".repeat(40);
    let id = try_deploy(&e, &issuer, BASE_URI, &name, "ABCDEFGHIJ");
    let client = NovaPassKeepsakeClient::new(&e, &id);
    assert_eq!(client.name(), String::from_str(&e, &name));
    assert_eq!(client.symbol(), String::from_str(&e, "ABCDEFGHIJ"));
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn deployment_refuses_a_name_of_41_bytes() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    try_deploy(&e, &issuer, BASE_URI, &"N".repeat(41), "AFTR");
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn deployment_refuses_an_empty_name() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    try_deploy(&e, &issuer, BASE_URI, "", "AFTR");
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn deployment_refuses_a_symbol_of_11_bytes() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    try_deploy(&e, &issuer, BASE_URI, "After Hours", "ABCDEFGHIJK");
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn deployment_refuses_an_empty_symbol() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    try_deploy(&e, &issuer, BASE_URI, "After Hours", "");
}

// ---------------------------------------------------------------------------
// Who can mint
// ---------------------------------------------------------------------------

#[test]
fn the_issuer_can_mint_and_the_recipient_owns_the_token() {
    let w = world();
    let maya = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);

    assert_eq!(w.client.owner_of(&7), maya);
    assert_eq!(w.client.balance(&maya), 1);
    assert!(w.client.is_issued(&7));
    assert_eq!(
        w.client.token_uri(&7),
        String::from_str(&w.e, "https://example.invalid/after-hours/7")
    );
}

#[test]
fn minting_asks_for_the_issuers_authorization_and_nobody_elses() {
    let w = world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);

    assert_eq!(
        w.e.auths(),
        std::vec![(
            w.issuer.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    w.client.address.clone(),
                    Symbol::new(&w.e, "mint"),
                    (maya.clone(), 7u32).into_val(&w.e),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn nobody_can_mint_without_a_signature() {
    let w = world();
    let maya = Address::generate(&w.e);
    w.client.mint(&maya, &7);
}

#[test]
fn a_mint_nobody_signed_changes_nothing() {
    let w = world();
    let maya = Address::generate(&w.e);
    assert_eq!(w.client.try_mint(&maya, &7).unwrap_err(), Ok(not_authorized()));
    assert_not_issued(&w, &maya, 7);
}

#[test]
fn another_account_cannot_mint() {
    let w = world();
    let maya = Address::generate(&w.e);
    let outsider = Address::generate(&w.e);
    // The outsider signs exactly this mint. It is still refused, as an
    // authorization failure and before anything is written.
    sign_mint(&w, &outsider, &maya, 7);
    assert_eq!(w.client.try_mint(&maya, &7).unwrap_err(), Ok(not_authorized()));
    assert_not_issued(&w, &maya, 7);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn another_accounts_mint_is_refused_as_an_authorization_failure() {
    let w = world();
    let maya = Address::generate(&w.e);
    let outsider = Address::generate(&w.e);
    sign_mint(&w, &outsider, &maya, 7);
    w.client.mint(&maya, &7);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_recipients_own_mint_is_refused_as_an_authorization_failure() {
    let w = world();
    let maya = Address::generate(&w.e);
    sign_mint(&w, &maya, &maya, 7);
    w.client.mint(&maya, &7);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_issuers_signature_for_another_recipient_is_refused_as_an_authorization_failure() {
    let w = world();
    let maya = Address::generate(&w.e);
    let other = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&other, &7);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_issuers_signature_for_another_number_is_refused_as_an_authorization_failure() {
    let w = world();
    let maya = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &8);
}

#[test]
fn the_recipient_cannot_mint_for_themselves() {
    let w = world();
    let maya = Address::generate(&w.e);
    sign_mint(&w, &maya, &maya, 7);
    assert_eq!(w.client.try_mint(&maya, &7).unwrap_err(), Ok(not_authorized()));
    assert_not_issued(&w, &maya, 7);
}

#[test]
fn the_issuers_signature_for_one_mint_does_not_cover_another() {
    let w = world();
    let maya = Address::generate(&w.e);
    let other = Address::generate(&w.e);

    // Signed: mint(maya, 7). Tried: another recipient, then another number.
    sign_mint(&w, &w.issuer, &maya, 7);
    assert_eq!(w.client.try_mint(&other, &7).unwrap_err(), Ok(not_authorized()));
    assert_not_issued(&w, &other, 7);

    sign_mint(&w, &w.issuer, &maya, 7);
    assert_eq!(w.client.try_mint(&maya, &8).unwrap_err(), Ok(not_authorized()));
    assert_not_issued(&w, &maya, 8);
    assert_not_issued(&w, &maya, 7);
}

#[test]
fn a_refused_mint_leaves_the_number_free_for_the_issuer() {
    let w = world();
    let maya = Address::generate(&w.e);
    let outsider = Address::generate(&w.e);
    sign_mint(&w, &outsider, &maya, 7);
    assert_eq!(w.client.try_mint(&maya, &7).unwrap_err(), Ok(not_authorized()));

    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    assert_eq!(w.client.owner_of(&7), maya);
}

// ---------------------------------------------------------------------------
// One token number, issued once
// ---------------------------------------------------------------------------

#[test]
fn a_token_number_is_never_issued_twice() {
    let w = world();
    let maya = Address::generate(&w.e);
    let other = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);

    // The same number to the same recipient again.
    assert_eq!(
        w.client.try_mint(&maya, &7).unwrap_err(),
        Ok(keepsake_error(KeepsakeError::AlreadyIssued))
    );
    // The same number to somebody else: refused, and the owner does not change.
    assert_eq!(
        w.client.try_mint(&other, &7).unwrap_err(),
        Ok(keepsake_error(KeepsakeError::AlreadyIssued))
    );

    assert_eq!(w.client.owner_of(&7), maya);
    assert_eq!(w.client.balance(&maya), 1);
    assert_eq!(w.client.balance(&other), 0);
}

#[test]
fn a_number_stays_used_after_the_holder_transfers_the_token() {
    let w = world();
    let maya = Address::generate(&w.e);
    let friend = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);
    w.client.transfer(&maya, &friend, &7);
    assert_eq!(w.client.owner_of(&7), friend);

    assert_eq!(
        w.client.try_mint(&maya, &7).unwrap_err(),
        Ok(keepsake_error(KeepsakeError::AlreadyIssued))
    );

    assert_eq!(w.client.owner_of(&7), friend);
    assert_eq!(w.client.balance(&maya), 0);
    assert_eq!(w.client.balance(&friend), 1);
}

/// What this shows, and what it does not. In the test host a persistent entry
/// whose time has run out is restored automatically when a call next reads it,
/// and a refused call rolls its own writes back. So:
///
/// * shown: after the record's time has run out, a second mint of the number
///   is still refused with `AlreadyIssued`, and the owner is unchanged. The
///   refused mint is the first call that touches the aged record.
/// * shown: the contract's request at mint took effect (518,400 ledgers), and
///   after a later successful read the record is live again with the host's
///   minimum, which the refused mint did not turn into a fresh 30 days.
/// * not shown: which call's restoration is the one that lasted (the last
///   measurement comes after the successful `is_issued` read), a network's
///   archive, or that a real transaction which does not list the archived
///   entry fails. On a real network the transaction must list the entry for
///   restoration and pay for it. Only a network run shows that.
#[test]
fn a_number_stays_used_after_its_record_has_run_out_in_the_test_host() {
    let w = world();
    let maya = Address::generate(&w.e);
    let other = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);

    let ttl_before = w.e.as_contract(&w.client.address, || {
        w.e.storage().persistent().get_ttl(&DataKey::Issued(7))
    });
    std::println!("issued record: time to live after mint = {ttl_before} ledgers");
    // The contract's request for about 30 days took effect (the test host's own minimum is 4,096).
    assert_eq!(ttl_before, 30 * 17_280);

    // Move past the record's last live ledger.
    w.e.ledger().with_mut(|ledger| ledger.sequence_number += ttl_before + 10);

    // The first call to touch the aged record is this refused mint.
    assert_eq!(
        w.client.try_mint(&other, &7).unwrap_err(),
        Ok(keepsake_error(KeepsakeError::AlreadyIssued))
    );
    assert!(w.client.is_issued(&7));
    assert_eq!(w.client.owner_of(&7), maya);
    assert_eq!(w.client.balance(&other), 0);

    let ttl_after = w.e.as_contract(&w.client.address, || {
        w.e.storage().persistent().get_ttl(&DataKey::Issued(7))
    });
    std::println!("issued record: time to live after the reads = {ttl_after} ledgers");
    // The host's minimum for a persistent entry counts the current ledger: 4,096 reads as 4,095.
    assert_eq!(w.e.ledger().get().min_persistent_entry_ttl, 4_096);
    assert_eq!(ttl_after, 4_095);
}

#[test]
fn token_number_zero_is_never_issued() {
    let w = world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    assert_eq!(
        w.client.try_mint(&maya, &0).unwrap_err(),
        Ok(keepsake_error(KeepsakeError::InvalidTokenNumber))
    );
    assert_not_issued(&w, &maya, 0);
}

#[test]
fn the_largest_token_number_can_be_issued_once() {
    let w = world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &u32::MAX);

    assert_eq!(w.client.owner_of(&u32::MAX), maya);
    assert_eq!(
        w.client.token_uri(&u32::MAX),
        String::from_str(&w.e, "https://example.invalid/after-hours/4294967295")
    );
    assert_eq!(
        w.client.try_mint(&maya, &u32::MAX).unwrap_err(),
        Ok(keepsake_error(KeepsakeError::AlreadyIssued))
    );
}

#[test]
fn different_numbers_are_independent() {
    let w = world();
    let maya = Address::generate(&w.e);
    let other = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &1);
    w.client.mint(&other, &2);

    assert_eq!(w.client.owner_of(&1), maya);
    assert_eq!(w.client.owner_of(&2), other);
    assert_eq!(w.client.balance(&maya), 1);
    assert_eq!(w.client.balance(&other), 1);
    assert_eq!(
        w.client.token_uri(&2),
        String::from_str(&w.e, "https://example.invalid/after-hours/2")
    );
}

#[test]
fn one_wallet_can_hold_two_tokens() {
    let w = world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &1);
    w.client.mint(&maya, &2);

    assert_eq!(w.client.balance(&maya), 2);
    assert_eq!(w.client.owner_of(&1), maya);
    assert_eq!(w.client.owner_of(&2), maya);
}

#[test]
fn a_token_that_was_never_issued_has_no_owner_and_no_uri() {
    let w = world();
    assert!(!w.client.is_issued(&9));
    assert_eq!(w.client.try_owner_of(&9).unwrap_err(), Ok(contract_error(NON_EXISTENT_TOKEN)));
    assert_eq!(w.client.try_token_uri(&9).unwrap_err(), Ok(contract_error(NON_EXISTENT_TOKEN)));
}

// ---------------------------------------------------------------------------
// A mint that fails later in the same transaction leaves nothing behind
// ---------------------------------------------------------------------------

/// Calls the keepsake's `mint` from inside another contract, observes that it
/// took effect, and then fails with its own error. The library's mint has no
/// failure a test can reach (its only one is a holder count above four
/// billion), so the failure is made right after it, in the same transaction.
#[contract]
pub struct CallsMint;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum CallsMintError {
    /// Raised on purpose, after the mint was seen to have taken effect.
    FailsAfterObservedMint = 77,
    /// The mint did not take effect inside the transaction: the test is void.
    MintNotObserved = 78,
}

#[contractimpl]
impl CallsMint {
    pub fn mint_then_fail(
        e: Env,
        keepsake: Address,
        to: Address,
        token_id: u32,
    ) -> Result<(), CallsMintError> {
        let client = NovaPassKeepsakeClient::new(&e, &keepsake);
        client.mint(&to, &token_id);
        if !client.is_issued(&token_id) || client.owner_of(&token_id) != to {
            return Err(CallsMintError::MintNotObserved);
        }
        Err(CallsMintError::FailsAfterObservedMint)
    }

    pub fn mint_then_return(e: Env, keepsake: Address, to: Address, token_id: u32) -> bool {
        let client = NovaPassKeepsakeClient::new(&e, &keepsake);
        client.mint(&to, &token_id);
        client.is_issued(&token_id)
    }
}

#[test]
fn a_mint_inside_a_failing_transaction_does_not_use_up_the_number() {
    let w = world();
    let maya = Address::generate(&w.e);
    let caller = CallsMintClient::new(&w.e, &w.e.register(CallsMint, ()));
    w.e.mock_all_auths_allowing_non_root_auth();

    // Control: the same path succeeds when nothing fails afterwards.
    assert!(caller.mint_then_return(&w.client.address, &maya, &1));
    assert_eq!(w.client.owner_of(&1), maya);

    // The mint ran, number 2 was seen as issued and owned, then the transaction failed
    // with exactly the error raised after that observation.
    assert_eq!(
        caller.try_mint_then_fail(&w.client.address, &maya, &2),
        Err(Ok(CallsMintError::FailsAfterObservedMint))
    );
    assert!(!w.client.is_issued(&2));
    assert_eq!(w.client.try_owner_of(&2).unwrap_err(), Ok(contract_error(NON_EXISTENT_TOKEN)));
    assert_eq!(w.client.balance(&maya), 1);

    // So the number is still free for a real mint.
    w.client.mint(&maya, &2);
    assert_eq!(w.client.owner_of(&2), maya);
}

// ---------------------------------------------------------------------------
// It is an ordinary collectible: the holder can move it, the issuer cannot
// ---------------------------------------------------------------------------

/// Authorizes exactly one call on the keepsake contract, signed by `signer`.
fn sign_call(w: &World, signer: &Address, fn_name: &str, args: Vec<Val>) {
    w.e.mock_auths(&[MockAuth {
        address: signer,
        invoke: &MockAuthInvoke {
            contract: &w.client.address,
            fn_name,
            args,
            sub_invokes: &[],
        },
    }]);
}

#[test]
fn a_holder_can_let_someone_else_move_the_token_and_the_number_stays_used() {
    let w = world();
    let maya = Address::generate(&w.e);
    let market = Address::generate(&w.e);
    let buyer = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);

    // Maya alone approves the market.
    let live_until = w.e.ledger().sequence() + 100;
    sign_call(&w, &maya, "approve", (maya.clone(), market.clone(), 7u32, live_until).into_val(&w.e));
    w.client.approve(&maya, &market, &7, &live_until);
    assert_eq!(w.client.get_approved(&7), Some(market.clone()));

    // Before the delegate signs, somebody else cannot use the approval.
    sign_call(&w, &buyer, "transfer_from", (market.clone(), maya.clone(), buyer.clone(), 7u32).into_val(&w.e));
    assert_eq!(
        w.client.try_transfer_from(&market, &maya, &buyer, &7).unwrap_err(),
        Ok(not_authorized())
    );

    // The delegate alone signs the move. Maya signs nothing here.
    sign_call(&w, &market, "transfer_from", (market.clone(), maya.clone(), buyer.clone(), 7u32).into_val(&w.e));
    w.client.transfer_from(&market, &maya, &buyer, &7);

    assert_eq!(w.client.owner_of(&7), buyer);
    assert_eq!(w.client.balance(&maya), 0);
    assert_eq!(w.client.balance(&buyer), 1);

    sign_mint(&w, &w.issuer, &maya, 7);
    assert_eq!(
        w.client.try_mint(&maya, &7).unwrap_err(),
        Ok(keepsake_error(KeepsakeError::AlreadyIssued))
    );
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_issuers_transfer_of_a_guests_token_is_refused_as_an_authorization_failure() {
    let w = world();
    let maya = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    sign_call(&w, &w.issuer, "transfer", (maya.clone(), w.issuer.clone(), 7u32).into_val(&w.e));
    w.client.transfer(&maya, &w.issuer, &7);
}

#[test]
fn the_issuer_cannot_move_a_guests_token() {
    let w = world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);

    // The issuer signs a transfer out of Maya's wallet: Maya's signature is what is needed.
    w.e.mock_auths(&[MockAuth {
        address: &w.issuer,
        invoke: &MockAuthInvoke {
            contract: &w.client.address,
            fn_name: "transfer",
            args: (maya.clone(), w.issuer.clone(), 7u32).into_val(&w.e),
            sub_invokes: &[],
        },
    }]);
    assert_eq!(
        w.client.try_transfer(&maya, &w.issuer, &7).unwrap_err(),
        Ok(not_authorized())
    );

    // The issuer acts as a spender without any approval from Maya.
    w.e.mock_all_auths();
    assert_eq!(
        w.client.try_transfer_from(&w.issuer, &maya, &w.issuer, &7).unwrap_err(),
        Ok(contract_error(INSUFFICIENT_APPROVAL))
    );

    assert_eq!(w.client.owner_of(&7), maya);
    assert_eq!(w.client.balance(&w.issuer), 0);
}

// ---------------------------------------------------------------------------
// What the contract publishes and what it does not offer
// ---------------------------------------------------------------------------

#[test]
fn minting_publishes_exactly_one_event_the_librarys_mint_with_recipient_and_number() {
    let w = world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);

    let events = w.e.events().all();
    std::println!("events after mint: {:?}", events);
    assert_eq!(
        events,
        vec![
            &w.e,
            (
                w.client.address.clone(),
                (Symbol::new(&w.e, "mint"), maya.clone()).into_val(&w.e),
                map![&w.e, (Symbol::new(&w.e, "token_id"), 7u32)].into_val(&w.e),
            )
        ]
    );
}

// Which functions the contract offers, and that it offers no way to change the
// issuer, burn or upgrade, is shown by the export list of the compiled program
// (expected-interface.txt, compared in the build step), not by a test here: a
// call that fails does not prove a function is absent.

#[test]
fn the_constructor_cannot_be_called_again() {
    let w = world();
    w.e.mock_all_auths();
    let other = Address::generate(&w.e);
    let args: Vec<Val> = (
        other.clone(),
        String::from_str(&w.e, "https://example.invalid/other/"),
        String::from_str(&w.e, "Other"),
        String::from_str(&w.e, "OTHER"),
    )
        .into_val(&w.e);
    let result = w.e.try_invoke_contract::<Val, Error>(
        &w.client.address,
        &Symbol::new(&w.e, "__constructor"),
        args,
    );
    std::println!("calling the constructor again: {:?}", result);
    // The host itself refuses; it is not a contract error (see `not_authorized` for why one code).
    assert_eq!(result.unwrap_err(), Ok(not_authorized()));
    assert_eq!(w.client.issuer(), w.issuer);
    assert_eq!(w.client.name(), String::from_str(&w.e, "After Hours"));
    assert_eq!(
        w.client.try_owner_of(&1).unwrap_err(),
        Ok(contract_error(NON_EXISTENT_TOKEN))
    );
}

#[test]
#[should_panic(expected = "Error(Context, InvalidAction)")]
fn a_second_constructor_call_is_refused_by_the_host_itself() {
    let w = world();
    w.e.mock_all_auths();
    let other = Address::generate(&w.e);
    let args: Vec<Val> = (
        other.clone(),
        String::from_str(&w.e, "https://example.invalid/other/"),
        String::from_str(&w.e, "Other"),
        String::from_str(&w.e, "OTHER"),
    )
        .into_val(&w.e);
    let _: Val = w.e.invoke_contract(&w.client.address, &Symbol::new(&w.e, "__constructor"), args);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn a_delegated_move_signed_by_someone_else_is_refused_as_an_authorization_failure() {
    let w = world();
    let maya = Address::generate(&w.e);
    let market = Address::generate(&w.e);
    let buyer = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    let live_until = w.e.ledger().sequence() + 100;
    sign_call(&w, &maya, "approve", (maya.clone(), market.clone(), 7u32, live_until).into_val(&w.e));
    w.client.approve(&maya, &market, &7, &live_until);
    // The buyer signs the delegate's move. The delegate's signature is what is needed.
    sign_call(&w, &buyer, "transfer_from", (market.clone(), maya.clone(), buyer.clone(), 7u32).into_val(&w.e));
    w.client.transfer_from(&market, &maya, &buyer, &7);
}

#[test]
fn the_holder_alone_can_transfer_the_token() {
    let w = world();
    let maya = Address::generate(&w.e);
    let friend = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);

    // Maya signs exactly this transfer. Nobody else signs anything.
    sign_call(&w, &maya, "transfer", (maya.clone(), friend.clone(), 7u32).into_val(&w.e));
    w.client.transfer(&maya, &friend, &7);
    assert_eq!(
        w.e.auths(),
        std::vec![(
            maya.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    w.client.address.clone(),
                    Symbol::new(&w.e, "transfer"),
                    (maya.clone(), friend.clone(), 7u32).into_val(&w.e),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
    assert_eq!(w.client.owner_of(&7), friend);
    assert_eq!(w.client.balance(&maya), 0);
    assert_eq!(w.client.balance(&friend), 1);

    // The number stays used: the issuer's own signature cannot issue it again.
    sign_mint(&w, &w.issuer, &maya, 7);
    assert_eq!(
        w.client.try_mint(&maya, &7).unwrap_err(),
        Ok(keepsake_error(KeepsakeError::AlreadyIssued))
    );
    assert_eq!(w.client.owner_of(&7), friend);
}

#[test]
fn a_holder_can_name_an_operator_take_it_back_and_it_expires() {
    let w = world();
    let maya = Address::generate(&w.e);
    let market = Address::generate(&w.e);
    let buyer = Address::generate(&w.e);
    for number in [7u32, 8, 9] {
        sign_mint(&w, &w.issuer, &maya, number);
        w.client.mint(&maya, &number);
    }
    let move_by_market = |number: u32| {
        sign_call(&w, &market, "transfer_from", (market.clone(), maya.clone(), buyer.clone(), number).into_val(&w.e));
        w.client.try_transfer_from(&market, &maya, &buyer, &number)
    };
    let grant = |live_until: u32| {
        sign_call(&w, &maya, "approve_for_all", (maya.clone(), market.clone(), live_until).into_val(&w.e));
        w.client.approve_for_all(&maya, &market, &live_until);
    };

    // Without Maya's word the market can move nothing.
    assert_eq!(move_by_market(7).unwrap_err(), Ok(contract_error(INSUFFICIENT_APPROVAL)));

    // Maya alone names the market as operator: it can move one of her tokens.
    grant(w.e.ledger().sequence() + 100);
    assert!(w.client.is_approved_for_all(&maya, &market));
    assert_eq!(move_by_market(7), Ok(Ok(())));
    assert_eq!(w.client.owner_of(&7), buyer);

    // Maya takes it back (a grant until ledger 0): the market can move nothing more.
    grant(0);
    assert!(!w.client.is_approved_for_all(&maya, &market));
    assert_eq!(move_by_market(8).unwrap_err(), Ok(contract_error(INSUFFICIENT_APPROVAL)));
    assert_eq!(w.client.owner_of(&8), maya);

    // A new grant ends by itself when its ledger has passed.
    grant(w.e.ledger().sequence() + 100);
    assert!(w.client.is_approved_for_all(&maya, &market));
    w.e.ledger().with_mut(|ledger| ledger.sequence_number += 101);
    assert!(!w.client.is_approved_for_all(&maya, &market));
    assert_eq!(move_by_market(9).unwrap_err(), Ok(contract_error(INSUFFICIENT_APPROVAL)));
    assert_eq!(w.client.owner_of(&9), maya);
    assert_eq!(w.client.balance(&maya), 2);
}

/// Every other test uses generated addresses, which are contract addresses in
/// the test host. The pilot's destinations are ordinary accounts. This shows
/// only that the contract stores and returns an account address as the holder;
/// the recipient signs nothing at mint. That an account's own signature
/// authorizes a transfer is shown by a network run, not here.
#[test]
fn a_keepsake_can_be_issued_to_an_ordinary_account_address() {
    use soroban_sdk::xdr::{AccountId, PublicKey, ScAddress, Uint256};
    use soroban_sdk::TryFromVal;

    let w = world();
    let account = ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([7u8; 32]))));
    let maya = Address::try_from_val(&w.e, &account).unwrap();
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    assert_eq!(w.client.owner_of(&7), maya);
    assert_eq!(w.client.balance(&maya), 1);
}

// ---------------------------------------------------------------------------
// The other two routes to a guest's token: an approval for one token, and an
// operator for all of a holder's tokens. Only the holder can open either.
// ---------------------------------------------------------------------------

#[test]
fn a_stranger_cannot_approve_themselves_for_a_guests_token() {
    let w = world();
    let maya = Address::generate(&w.e);
    let stranger = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    let live_until = w.e.ledger().sequence() + 100;

    // In their own name, with their own valid signature: the library refuses, they are not the holder.
    sign_call(&w, &stranger, "approve", (stranger.clone(), stranger.clone(), 7u32, live_until).into_val(&w.e));
    assert_eq!(
        w.client.try_approve(&stranger, &stranger, &7, &live_until).unwrap_err(),
        Ok(contract_error(INVALID_APPROVER))
    );
    // In Maya's name, with only their own signature: Maya's signature is what is needed.
    sign_call(&w, &stranger, "approve", (maya.clone(), stranger.clone(), 7u32, live_until).into_val(&w.e));
    assert_eq!(
        w.client.try_approve(&maya, &stranger, &7, &live_until).unwrap_err(),
        Ok(not_authorized())
    );

    assert_eq!(w.client.get_approved(&7), None);
    sign_call(&w, &stranger, "transfer_from", (stranger.clone(), maya.clone(), stranger.clone(), 7u32).into_val(&w.e));
    assert_eq!(
        w.client.try_transfer_from(&stranger, &maya, &stranger, &7).unwrap_err(),
        Ok(contract_error(INSUFFICIENT_APPROVAL))
    );
    assert_eq!(w.client.owner_of(&7), maya);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn a_strangers_approval_in_the_holders_name_is_refused_as_an_authorization_failure() {
    let w = world();
    let maya = Address::generate(&w.e);
    let stranger = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    let live_until = w.e.ledger().sequence() + 100;
    sign_call(&w, &stranger, "approve", (maya.clone(), stranger.clone(), 7u32, live_until).into_val(&w.e));
    w.client.approve(&maya, &stranger, &7, &live_until);
}

#[test]
fn a_stranger_cannot_make_themselves_operator_of_a_holders_tokens() {
    let w = world();
    let maya = Address::generate(&w.e);
    let stranger = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    let live_until = w.e.ledger().sequence() + 100;

    sign_call(&w, &stranger, "approve_for_all", (maya.clone(), stranger.clone(), live_until).into_val(&w.e));
    assert_eq!(
        w.client.try_approve_for_all(&maya, &stranger, &live_until).unwrap_err(),
        Ok(not_authorized())
    );
    assert!(!w.client.is_approved_for_all(&maya, &stranger));

    // Being operator of their own tokens gives them nothing of Maya's.
    sign_call(&w, &stranger, "approve_for_all", (stranger.clone(), stranger.clone(), live_until).into_val(&w.e));
    w.client.approve_for_all(&stranger, &stranger, &live_until);
    assert!(!w.client.is_approved_for_all(&maya, &stranger));
    sign_call(&w, &stranger, "transfer_from", (stranger.clone(), maya.clone(), stranger.clone(), 7u32).into_val(&w.e));
    assert_eq!(
        w.client.try_transfer_from(&stranger, &maya, &stranger, &7).unwrap_err(),
        Ok(contract_error(INSUFFICIENT_APPROVAL))
    );
    assert_eq!(w.client.owner_of(&7), maya);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn a_strangers_operator_grant_in_the_holders_name_is_refused_as_an_authorization_failure() {
    let w = world();
    let maya = Address::generate(&w.e);
    let stranger = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    let live_until = w.e.ledger().sequence() + 100;
    sign_call(&w, &stranger, "approve_for_all", (maya.clone(), stranger.clone(), live_until).into_val(&w.e));
    w.client.approve_for_all(&maya, &stranger, &live_until);
}

// ---------------------------------------------------------------------------
// The same guarantees on the built program (the wasm file), see test/built.rs.
// ---------------------------------------------------------------------------

#[cfg(feature = "built-program")]
mod built;

// ---------------------------------------------------------------------------
// More statements of the README: the numbers of the errors, how long each
// entry lives, who may be the issuer, and which approvals end.
// ---------------------------------------------------------------------------

fn maya_of(w: &World) -> Address {
    Address::generate(&w.e)
}

/// The README names all four by number. The app's server tells 1 and 2 apart.
#[test]
fn the_errors_keep_their_numbers() {
    let w = world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);
    assert_eq!(w.client.try_mint(&maya, &7).unwrap_err(), Ok(contract_error(1)));
    assert_eq!(w.client.try_mint(&maya, &0).unwrap_err(), Ok(contract_error(2)));
    // The tests of the deployment name 3 and 4 as numbers already.
    assert_eq!(KeepsakeError::InvalidBaseUri as u32, 3);
    assert_eq!(KeepsakeError::InvalidDetails as u32, 4);
}

#[test]
fn deployment_accepts_a_port_of_five_digits_that_begins_with_zeros() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid:00443/after-hours/");
}

/// One zero more than in the test above: only the count of digits is wrong.
#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn deployment_refuses_a_port_of_six_digits_also_when_the_number_is_small() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy(&e, &issuer, "https://example.invalid:000443/after-hours/");
}

/// The issuers of both collections on Stellar Testnet are ordinary accounts. This shows that the contract takes one, and
/// asks that account and nobody else for a mint. That an account's own signature passes is shown by a network run, not here.
#[test]
fn an_ordinary_account_can_be_the_issuer_and_alone_is_asked_for_a_mint() {
    use soroban_sdk::xdr::{AccountId, PublicKey, ScAddress, Uint256};
    use soroban_sdk::TryFromVal;

    let e = Env::default();
    let account = ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([9u8; 32]))));
    let issuer = Address::try_from_val(&e, &account).unwrap();
    let client = deploy(&e, &issuer, BASE_URI);
    assert_eq!(client.issuer(), issuer);

    let maya = Address::generate(&e);
    e.mock_all_auths();
    client.mint(&maya, &7);
    assert_eq!(
        e.auths(),
        std::vec![(
            issuer,
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    client.address.clone(),
                    Symbol::new(&e, "mint"),
                    (maya.clone(), 7u32).into_val(&e),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
    assert_eq!(client.owner_of(&7), maya);
}

/// The contract does not refuse its own issuer as the recipient. Refusing a destination is the server's job.
#[test]
fn the_issuer_can_issue_a_token_to_itself() {
    let w = world();
    sign_mint(&w, &w.issuer, &w.issuer, 7);
    w.client.mint(&w.issuer, &7);
    assert_eq!(w.client.owner_of(&7), w.issuer);
    assert_eq!(w.client.balance(&w.issuer), 1);

    // To itself it has to sign as well.
    w.e.mock_auths(&[]);
    assert_eq!(w.client.try_mint(&w.issuer, &8).unwrap_err(), Ok(not_authorized()));
    assert_not_issued(&w, &maya_of(&w), 8);
}

#[test]
fn a_number_stays_used_while_others_are_issued() {
    let w = world();
    let maya = maya_of(&w);
    w.e.mock_all_auths();
    for number in 1..=4u32 {
        w.client.mint(&maya, &number);
        for used in 1..=number {
            assert!(w.client.is_issued(&used));
            assert_eq!(w.client.try_mint(&maya, &used).unwrap_err(), Ok(keepsake_error(KeepsakeError::AlreadyIssued)));
        }
    }
    assert_eq!(w.client.balance(&maya), 4);
}

/// A mint asks for 30 days for the collection, but only when it has 501,120 ledgers (about 29 days) or less left.
/// (`built.rs` shows the same for the program, which these tests do not have as a file.)
#[test]
fn a_mint_extends_the_collection_only_at_the_threshold_or_below() {
    use soroban_sdk::testutils::Deployer as _;

    let w = world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    let left = || w.e.deployer().get_contract_instance_ttl(&w.client.address);
    let pass = |ledgers: u32| w.e.ledger().with_mut(|ledger| ledger.sequence_number += ledgers);
    assert_eq!(left(), 4_095); // the test host's own minimum, the current ledger not counted

    w.client.mint(&maya, &7);
    assert_eq!(left(), 518_400);
    pass(17_279);
    w.client.mint(&maya, &8);
    assert_eq!(left(), 501_121); // one ledger more than the threshold: as it was
    pass(1);
    w.client.mint(&maya, &9);
    assert_eq!(left(), 518_400); // at the threshold: extended
}

/// With a minimum of 120,960 ledgers (about seven days) for a new entry, as Stellar Testnet had it at our runs. The
/// record that the number was issued gets about 30 days all the same, the owner and the balance do not.
#[test]
fn the_issued_record_gets_thirty_days_also_where_the_minimum_is_seven() {
    use stellar_tokens::non_fungible::NFTStorageKey;

    let w = world();
    w.e.ledger().with_mut(|ledger| ledger.min_persistent_entry_ttl = 120_960);
    let maya = maya_of(&w);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);
    w.e.as_contract(&w.client.address, || {
        let kept = w.e.storage().persistent();
        assert_eq!(kept.get_ttl(&DataKey::Issued(7)), 518_400);
        assert_eq!(kept.get_ttl(&NFTStorageKey::Owner(7)), 120_959);
        assert_eq!(kept.get_ttl(&NFTStorageKey::Balance(maya.clone())), 120_959);
    });
}

/// The owner and the balance are the library's entries. A first mint leaves them at the minimum (here the test host's own);
/// a call that reads one of them extends that one.
#[test]
fn a_mint_leaves_the_owner_at_the_networks_minimum_and_a_read_extends_it() {
    use stellar_tokens::non_fungible::NFTStorageKey;

    let w = world();
    let maya = Address::generate(&w.e);
    let left = |key: NFTStorageKey| {
        w.e.as_contract(&w.client.address, || w.e.storage().persistent().get_ttl(&key))
    };
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    assert_eq!(left(NFTStorageKey::Owner(7)), 4_095);
    assert_eq!(left(NFTStorageKey::Balance(maya.clone())), 4_095);

    assert_eq!(w.client.owner_of(&7), maya);
    assert_eq!(left(NFTStorageKey::Owner(7)), 518_400);
    assert_eq!(left(NFTStorageKey::Balance(maya.clone())), 4_095);
    assert_eq!(w.client.balance(&maya), 1);
    assert_eq!(left(NFTStorageKey::Balance(maya)), 518_400);
}

#[test]
fn an_approval_ends_when_the_token_moves() {
    let w = world();
    let maya = Address::generate(&w.e);
    let friend = Address::generate(&w.e);
    let market = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);
    w.client.approve(&maya, &market, &7, &(w.e.ledger().sequence() + 100));
    assert_eq!(w.client.get_approved(&7), Some(market.clone()));
    w.client.transfer(&maya, &friend, &7);

    assert_eq!(w.client.get_approved(&7), None);
    assert_eq!(
        w.client.try_transfer_from(&market, &friend, &market, &7).unwrap_err(),
        Ok(contract_error(INSUFFICIENT_APPROVAL))
    );
    assert_eq!(w.client.owner_of(&7), friend);
}

/// The approval is for the one who is named in it. Somebody else who signs as themselves gets nowhere with it.
#[test]
fn an_approval_serves_nobody_but_the_one_it_names() {
    let w = world();
    let maya = maya_of(&w);
    let market = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);
    w.client.approve(&maya, &market, &7, &(w.e.ledger().sequence() + 100));
    assert_eq!(
        w.client.try_transfer_from(&w.issuer, &maya, &w.issuer, &7).unwrap_err(),
        Ok(contract_error(INSUFFICIENT_APPROVAL))
    );
    assert_eq!(w.client.owner_of(&7), maya);
}

/// The storage entry of an approval can outlive the approval: here it was made for longer and then shortened.
#[test]
fn an_approval_that_was_shortened_ends_at_the_new_time() {
    let w = world();
    let maya = maya_of(&w);
    let market = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);
    let now = w.e.ledger().sequence();
    w.client.approve(&maya, &market, &7, &(now + 1_000));
    w.client.approve(&maya, &market, &7, &(now + 100));
    w.e.ledger().with_mut(|ledger| ledger.sequence_number += 100);
    assert_eq!(w.client.get_approved(&7), Some(market.clone()));
    w.e.ledger().with_mut(|ledger| ledger.sequence_number += 1);
    assert_eq!(w.client.get_approved(&7), None);
    assert_eq!(
        w.client.try_transfer_from(&market, &maya, &market, &7).unwrap_err(),
        Ok(contract_error(INSUFFICIENT_APPROVAL))
    );
}

/// What an operator approved for one token stays when the holder takes the operator back. Here the approved one is
/// the issuer, so it may move a guest's token. The holder's own act, naming the operator, began it.
#[test]
fn an_approval_that_an_operator_gave_stays_when_the_operator_is_taken_back() {
    let w = world();
    let maya = Address::generate(&w.e);
    let operator = Address::generate(&w.e);
    let live_until = w.e.ledger().sequence() + 100;
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);
    w.client.approve_for_all(&maya, &operator, &live_until);
    assert!(w.client.is_approved_for_all(&maya, &operator));
    w.client.approve(&operator, &w.issuer, &7, &live_until);
    w.client.approve_for_all(&maya, &operator, &0);

    assert!(!w.client.is_approved_for_all(&maya, &operator));
    assert_eq!(w.client.get_approved(&7), Some(w.issuer.clone()));
    w.client.transfer_from(&w.issuer, &maya, &w.issuer, &7);
    assert_eq!(w.client.owner_of(&7), w.issuer);
}
