//! The built program.
//!
//! The tests in `test.rs` run the Rust code compiled into the test binary.
//! These load the wasm file itself, the one that would be deployed, and repeat
//! the guarantees that matter most on it. They are compiled only with
//! `--features built-program`, after the built file has been copied to
//! `built/novapass_keepsake.wasm` (see the README). The typed client is the
//! same one; only what stands behind the contract address differs.
extern crate std;

use soroban_sdk::{testutils::Address as _, Address, Env, String};

use super::{
    assert_not_issued, keepsake_error, not_authorized, sign_call, sign_mint, World, BASE_URI,
};
use crate::{KeepsakeError, NovaPassKeepsakeClient};
use soroban_sdk::IntoVal;

const PROGRAM: &[u8] = include_bytes!("../../built/novapass_keepsake.wasm");

fn deploy_built(e: &Env, issuer: &Address, base_uri: &str) -> Address {
    e.register(
        PROGRAM,
        (
            issuer.clone(),
            String::from_str(e, base_uri),
            String::from_str(e, "After Hours"),
            String::from_str(e, "AFTR"),
        ),
    )
}

fn built_world<'a>() -> World<'a> {
    let e = Env::default();
    let issuer = Address::generate(&e);
    let client = NovaPassKeepsakeClient::new(&e, &deploy_built(&e, &issuer, BASE_URI));
    World { e, issuer, client }
}

#[test]
fn the_built_program_deploys_with_its_issuer_and_public_details() {
    let w = built_world();
    assert_eq!(w.client.issuer(), w.issuer);
    assert_eq!(w.client.name(), String::from_str(&w.e, "After Hours"));
    assert_eq!(w.client.symbol(), String::from_str(&w.e, "AFTR"));
    assert!(!w.client.is_issued(&7));
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn the_built_program_refuses_a_base_uri_that_is_not_https() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    deploy_built(&e, &issuer, "http://example.invalid/after-hours/");
}

#[test]
fn the_built_program_lets_the_issuer_mint_once_to_the_recipient() {
    let w = built_world();
    let maya = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    // What this one call used, as the test host measures it. An estimate, not a network's bill.
    std::println!("built program, mint: {:?}", w.e.cost_estimate().resources());
    std::println!("built program, mint: {:?}", w.e.cost_estimate().fee());

    assert_eq!(w.client.owner_of(&7), maya);
    assert_eq!(w.client.balance(&maya), 1);
    assert!(w.client.is_issued(&7));
    assert_eq!(
        w.client.token_uri(&7),
        String::from_str(&w.e, "https://example.invalid/after-hours/7")
    );
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_built_program_refuses_a_mint_nobody_signed() {
    let w = built_world();
    let maya = Address::generate(&w.e);
    w.client.mint(&maya, &7);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_built_program_refuses_another_accounts_mint_as_an_authorization_failure() {
    let w = built_world();
    let maya = Address::generate(&w.e);
    let outsider = Address::generate(&w.e);
    sign_mint(&w, &outsider, &maya, 7);
    w.client.mint(&maya, &7);
}

#[test]
fn the_built_program_changes_nothing_when_another_account_or_the_recipient_tries_to_mint() {
    let w = built_world();
    let maya = Address::generate(&w.e);
    let outsider = Address::generate(&w.e);
    sign_mint(&w, &outsider, &maya, 7);
    assert_eq!(w.client.try_mint(&maya, &7).unwrap_err(), Ok(not_authorized()));
    assert_not_issued(&w, &maya, 7);
    sign_mint(&w, &maya, &maya, 7);
    assert_eq!(w.client.try_mint(&maya, &7).unwrap_err(), Ok(not_authorized()));
    assert_not_issued(&w, &maya, 7);
    // The issuer's signature for one recipient and number covers no other.
    sign_mint(&w, &w.issuer, &maya, 7);
    assert_eq!(w.client.try_mint(&outsider, &7).unwrap_err(), Ok(not_authorized()));
    assert_eq!(w.client.try_mint(&maya, &8).unwrap_err(), Ok(not_authorized()));
    assert_not_issued(&w, &maya, 7);
    assert_not_issued(&w, &maya, 8);
}

#[test]
fn the_built_program_never_issues_a_number_twice_also_after_a_transfer() {
    let w = built_world();
    let maya = Address::generate(&w.e);
    let other = Address::generate(&w.e);
    w.e.mock_all_auths();
    w.client.mint(&maya, &7);

    let already = Ok(keepsake_error(KeepsakeError::AlreadyIssued));
    assert_eq!(w.client.try_mint(&other, &7).unwrap_err(), already);
    assert_eq!(w.client.try_mint(&maya, &7).unwrap_err(), already);
    assert_eq!(w.client.owner_of(&7), maya);
    assert_eq!(w.client.balance(&other), 0);

    w.client.transfer(&maya, &other, &7);
    assert_eq!(w.client.owner_of(&7), other);
    assert_eq!(w.client.try_mint(&maya, &7).unwrap_err(), already);
    assert_eq!(w.client.owner_of(&7), other);
    assert_eq!(w.client.balance(&maya), 0);
    assert_eq!(w.client.balance(&other), 1);
}

#[test]
fn the_built_program_refuses_number_zero() {
    let w = built_world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    assert_eq!(
        w.client.try_mint(&maya, &0).unwrap_err(),
        Ok(keepsake_error(KeepsakeError::InvalidTokenNumber))
    );
    assert!(!w.client.is_issued(&0));
}

#[test]
fn the_built_programs_issuer_cannot_move_a_guests_token() {
    let w = built_world();
    let maya = Address::generate(&w.e);
    sign_mint(&w, &w.issuer, &maya, 7);
    w.client.mint(&maya, &7);
    sign_call(&w, &w.issuer, "transfer", (maya.clone(), w.issuer.clone(), 7u32).into_val(&w.e));
    assert_eq!(
        w.client.try_transfer(&maya, &w.issuer, &7).unwrap_err(),
        Ok(not_authorized())
    );
    assert_eq!(w.client.owner_of(&7), maya);
}

/// The collection and the program are two entries of their own; a mint asks for 30 days for both.
#[test]
fn the_built_programs_mint_extends_the_collection_and_the_program() {
    use soroban_sdk::testutils::{Deployer as _, Ledger as _};

    let w = built_world();
    let maya = Address::generate(&w.e);
    w.e.mock_all_auths();
    let left = || {
        (
            w.e.deployer().get_contract_instance_ttl(&w.client.address),
            w.e.deployer().get_contract_code_ttl(&w.client.address),
        )
    };
    let pass = |ledgers: u32| w.e.ledger().with_mut(|ledger| ledger.sequence_number += ledgers);
    assert_eq!(left(), (4_095, 4_095));

    w.client.mint(&maya, &7);
    assert_eq!(left(), (518_400, 518_400));
    pass(17_279);
    w.client.mint(&maya, &8);
    assert_eq!(left(), (501_121, 501_121));
    pass(1);
    w.client.mint(&maya, &9);
    assert_eq!(left(), (518_400, 518_400));
}

/// Every collection of this program shares the program's one entry, and has a life of its own. That is why the first
/// keepsake of a second collection can be cheap: somebody else's mint has paid for the program already.
#[test]
fn two_collections_share_the_built_programs_life_and_not_their_own() {
    use soroban_sdk::testutils::{Deployer as _, Ledger as _};

    let w = built_world();
    let maya = Address::generate(&w.e);
    let second = NovaPassKeepsakeClient::new(&w.e, &deploy_built(&w.e, &w.issuer, BASE_URI));
    w.e.mock_all_auths();
    let left = |collection: &Address| {
        (
            w.e.deployer().get_contract_instance_ttl(collection),
            w.e.deployer().get_contract_code_ttl(collection),
        )
    };
    w.client.mint(&maya, &7);
    assert_eq!(left(&w.client.address), (518_400, 518_400));
    assert_eq!(left(&second.address), (4_095, 518_400));

    w.e.ledger().with_mut(|ledger| ledger.sequence_number += 1_000);
    second.mint(&maya, &7);
    assert_eq!(left(&second.address), (518_400, 517_400)); // its own life anew, the program's as it was
    assert_eq!(left(&w.client.address), (517_400, 517_400));
}
