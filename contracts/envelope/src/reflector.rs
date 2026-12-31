use soroban_sdk::{contractclient, symbol_short, Address, Env, Symbol};

#[derive(Clone, Debug)]
pub struct FxPrice {
    pub price: i128,
    pub scale: i128,
    pub ts: u64,
}

// Only the generated ReflectorFxClient is used. NOTE: this is NOT the real
// Reflector/SEP-40 interface (see the note at the top of lib.rs).
#[allow(dead_code)]
#[contractclient(name = "ReflectorFxClient")]
pub trait ReflectorFx {
    fn lastprice(e: Env, symbol: Symbol) -> (i128, i128, u64);
    fn price(e: Env, symbol: Symbol, ts: u64) -> (i128, i128, u64);
}

pub fn get_fx_addr(env: &Env) -> Address {
    env.storage()
        .instance()
        .get::<Symbol, Address>(&Symbol::new(env, "reflector_fx"))
        .expect("reflector fx not configured (call init)")
}

pub fn last_usd(env: &Env) -> FxPrice {
    let (p, s, t) = ReflectorFxClient::new(env, &get_fx_addr(env)).lastprice(&symbol_short!("USD"));
    FxPrice { price: p, scale: s, ts: t }
}

pub fn usd_at(env: &Env, ts: u64) -> FxPrice {
    let (p, s, t) = ReflectorFxClient::new(env, &get_fx_addr(env)).price(&symbol_short!("USD"), &ts);
    FxPrice { price: p, scale: s, ts: t }
}