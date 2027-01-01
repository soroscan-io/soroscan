//! What contracts that keep money for others hold: vaults, lending pools,
//! trading pools and perpetual markets.
//!
//! Every number is one that the contract itself says, in the smallest unit of
//! its token. What a contract does is known by its functions, never by its
//! name. What cannot be read is a failure and never a zero.

mod archive;
pub mod chain;
mod directory;
pub mod events;
pub mod kind;
pub mod members;
pub mod model;
pub mod moments;
pub mod named;
pub mod owed;
pub mod past;
pub mod prices;
pub mod read;
pub mod record;
pub mod store;
pub mod stored;
pub mod trail;
pub mod value;
mod values;
