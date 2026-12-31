//! An isolated, short-lived Field Notes test process. Credentials, keys
//! and enrollment are local fixtures. Clients can never select them. Use
//! plain test data only. A restart creates a different empty database.
use crate::{
    demo::{PrivateDir, active, approve},
    local::*,
    store::{Error, Outcome, Store},
};
use admetos_sdk::{
    auth::Refused,
    mcp::Profile,
    wire::{MAX_BYTES, MAX_INTEGER},
};
use serde_json::json;
use std::{
    io::{self, BufRead, Read, Write},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

fn millis() -> Result<u64, Refused> {
    let raw = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Refused)?
        .as_millis();
    let v = u64::try_from(raw).map_err(|_| Refused)?;
    if v > MAX_INTEGER - 120_000 {
        return Err(Refused);
    }
    Ok(v)
}

pub(crate) fn serve(flags: &[String]) -> Outcome<()> {
    let (mut edit, mut modern, mut human) = (false, false, false);
    for item in flags {
        match item.as_str() {
            "--edit" if !edit => edit = true,
            "--modern" if !modern => modern = true,
            "--person" if !human => human = true,
            _ => return Err(Error::InvalidInput),
        }
    }
    let issuer = Local::fresh("tool_fixture");
    let keys = serde_json::to_vec(&issuer.keys())?;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let profile = if modern {
        Profile::PerRequest
    } else {
        Profile::Handshake
    };
    let start = Instant::now();
    let wall = millis()?;
    let now = wall / 1000;
    let high = std::cell::Cell::new(wall);
    let clock = || {
        let t = millis()?;
        if t < high.replace(t) || t < wall || t - wall >= 60_000 || start.elapsed().as_secs() >= 60
        {
            return Err(Refused);
        }
        Ok(t)
    };
    let temp = PrivateDir::create(&keys, now)?;
    let mut db = Store::open(&temp.1, Store::limits()?)?;
    let active = active(ORG, 1, 1, now)?;
    db.observe(ORG, &active, &clock)?;
    let mut claims = if human {
        person(now, "local-stdio")
    } else {
        agent(now)
    };
    if !edit {
        claims["scope"] = json!(if human {
            "openid context:read"
        } else {
            "context:read"
        });
    }
    let token = issuer.sign(&claims);
    approve(&mut db, &active, &token, !human, now)?;
    drop(issuer);
    let mut session = db.open_tools(profile, &token, &clock)?;
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = input
            .by_ref()
            .take(MAX_BYTES as u64 + 2)
            .read_until(b'\n', &mut line)
            .map_err(|_| Error::Unavailable)?;
        if n == 0 {
            return Ok(());
        }
        if line.pop() != Some(b'\n') || line.len() > MAX_BYTES {
            return Err(Error::InvalidInput);
        }
        if let Some(bytes) = db.frame(&mut session, ORG, &token, &line, &clock)? {
            output
                .write_all(&bytes)
                .and_then(|()| output.write_all(b"\n"))
                .and_then(|()| output.flush())
                .map_err(|_| Error::Unavailable)?;
        }
    }
}
