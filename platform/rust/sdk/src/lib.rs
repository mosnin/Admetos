//! Native backend support for Admetos applications.
//! Every permit, signature and identity has a separate, limited purpose.
#![forbid(unsafe_code)]
pub use admetos_geometry as geometry;
pub mod access;
pub mod admission;
pub mod auth;
pub mod catalog;
pub mod delivery;
pub mod directory;
pub mod discovery;
pub mod installation;
pub mod mcp;
pub mod owners;
pub mod records;
pub mod routing;
pub mod scope;
pub mod status;
pub mod webhooks;
pub mod wire;
pub mod workload;
