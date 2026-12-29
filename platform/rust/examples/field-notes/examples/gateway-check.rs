//! Private controller for checks/gateway.py. Synthetic test data only.
//! The bootstrap message comes exclusively from the trusted local test
//! process. This protocol must never accept public or agent connections.
//! There is no listener, signing key, token source or reusable database.
#[allow(dead_code, unused_imports)]
#[path = "../src/store/mod.rs"]
mod store;

mod local {
    pub const ISSUER: &str = "https://accounts.admetos.org";
    pub const APP: &str = "field-notes";
}
use admetos_sdk::{
    access::Actor,
    auth::Refused,
    installation::{Snapshot, Status},
    mcp::{Profile, Session},
    wire::{MAX_BYTES, MAX_INTEGER, parse},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, BufRead, Read, Write},
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use store::{Error, Location, Outcome, Provision, Store};

fn now() -> Result<u64, Refused> {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Refused)?
        .as_millis();
    let t = u64::try_from(ms).map_err(|_| Refused)?;
    if t > MAX_INTEGER - 120_000 {
        return Err(Refused);
    }
    Ok(t)
}
fn receive(input: &mut impl BufRead) -> Outcome<Value> {
    let mut line = Vec::new();
    input
        .by_ref()
        .take(MAX_BYTES as u64 + 2)
        .read_until(b'\n', &mut line)
        .map_err(|_| Error::Unavailable)?;
    if line.pop() != Some(b'\n') {
        return Err(Error::InvalidInput);
    }
    Ok(parse(&line)?)
}
fn send(v: &Value) -> Outcome<()> {
    let mut output = io::stdout().lock();
    let data = serde_json::to_vec(v)?;
    output
        .write_all(&data)
        .and_then(|()| output.write_all(b"\n"))
        .and_then(|()| output.flush())
        .map_err(|_| Error::Unavailable)
}
fn text<'a>(v: &'a Value, k: &str) -> Outcome<&'a str> {
    v.get(k)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or(Error::InvalidInput)
}
#[path = "../src/review_worker.rs"]
mod review_worker;

fn publication(
    file: &Location,
    snapshot: &Snapshot,
    credentials: &admetos_sdk::delivery::http::Credentials,
    input: &mut impl BufRead,
) -> Outcome<()> {
    use review_worker::{Worker, refresh};
    let org = snapshot.workspace();
    let mut worker = Worker::Idle;
    let mut high = 0;
    for _ in 0..32 {
        let request = receive(input)?;
        let at = request["at"].as_u64().ok_or(Error::InvalidInput)?;
        if at < high || at > now()? + 45_000 {
            return Err(Error::Denied);
        }
        high = at;
        let mut db = Store::open(file, Store::limits()?)?;
        if request["op"] == "done" && matches!(worker, Worker::Idle) {
            let left = db.queued()?.len();
            return send(&json!({"remaining":left,"dead":db.letters(org)?.len()}));
        }
        if request["op"] == "recover" {
            refresh(&mut db, snapshot, at)?
        }
        send(&worker.step(&mut db, org, credentials, at, &request)?)?;
    }
    Err(Error::InvalidInput)
}

// Confidential browser flow. The fixture uses the installed TypeScript
// sign-in verifier for the callback. Both hosts independently verify
// Accounts' signed logout token. Read membership from the local directory.
fn browser(input: &mut impl BufRead, boot: &Value) -> Outcome<()> {
    use admetos_sdk::auth::Role;
    use store::Operation::{Get, Receipt, Save};
    if text(boot, "issuer")? != local::ISSUER || text(boot, "role")? != "owner" {
        return Err(Error::Denied);
    }
    let start = now()?;
    let high = std::cell::Cell::new(start);
    let clock = || {
        let ms = now()?;
        if ms < high.replace(ms) || ms - start >= 60_000 {
            return Err(Refused);
        }
        Ok(ms)
    };
    let snapshot = Snapshot::decode(&serde_json::to_vec(&boot["snapshot"])?)?;
    let org = snapshot.workspace();
    let member = text(boot, "member")?;
    let client = text(boot, "client")?;
    let token = text(boot, "access")?;
    let sid = text(boot, "session")?;
    let version = boot["membershipVersion"]
        .as_u64()
        .ok_or(Error::InvalidInput)?;
    if version != 1
        || snapshot.app() != local::APP
        || snapshot.generation() != Some(1)
        || snapshot.status() != Status::Active
        || snapshot.grant().revision() != 1
        || !snapshot.fresh(start)
    {
        return Err(Error::Denied);
    }
    let decision = Provision {
        org,
        client_id: client,
        actor_id: member,
        actor: Actor::Person {
            role: Role::Owner,
            teams: &[],
            version,
        },
        grant: snapshot.grant(),
    };
    let keys = serde_json::to_vec(&boot["keys"])?;
    let file = Location::initialize("/tmp/direct.db".into(), &keys, start / 1000)?;
    let gate = Store::limits()?;
    let mut db = Store::open(&file, gate.clone())?;
    db.observe(org, &snapshot, &clock)?;
    let subject = "urn:admetos:field-notes:note:direct";
    let get = serde_json::to_vec(&json!({"urn":subject}))?;
    let save = serde_json::to_vec(&json!({"urn":subject,"version":0,"requestId":"only",
        "value":{"text":"synthetic"}}))?;
    let receipt = serde_json::to_vec(&json!({"urn":subject,"requestId":"only"}))?;
    if !matches!(
        db.invoke(org, Get, token, &get, None, &clock),
        Err(Error::Denied)
    ) {
        return Err(Error::Conflict);
    }
    let wrong = Provision {
        actor: Actor::Person {
            role: Role::Member,
            teams: &[],
            version,
        },
        ..decision
    };
    if !matches!(db.provision(&wrong, token, &clock), Err(Error::Denied)) {
        return Err(Error::Conflict);
    }
    db.provision(&decision, token, &clock)?;
    if db.invoke(org, Get, token, &get, None, &clock)?.value["version"] != 0
        || !matches!(
            db.invoke("org_otheruser", Get, token, &get, None, &clock),
            Err(Error::Denied)
        )
    {
        return Err(Error::Conflict);
    }
    let first = db.invoke(org, Save, token, &save, None, &clock)?.value;
    drop(db);
    let mut db = Store::open(&file, gate.clone())?;
    if first["version"] != 1
        || db
            .invoke(org, Receipt, token, &receipt, None, &clock)?
            .value["receipt"]
            != first
        || db.invoke(org, Save, token, &save, None, &clock)?.value != first
        || db.invoke(org, Get, token, &get, None, &clock)?.value["value"]["text"] != "synthetic"
    {
        return Err(Error::Conflict);
    }
    send(&json!({"commits":1,"replay":true,"inspected":true}))?;
    let end = receive(input)?;
    if text(&end, "sid")? != sid || text(&end, "sub")? != member {
        return Err(Error::Denied);
    }
    let media = text(&end, "type")?;
    let form = text(&end, "form")?.as_bytes();
    for _ in 0..2 {
        let notice = db.logout(client, media, form, &clock)?;
        if notice.subject() != member || notice.session_id() != sid {
            return Err(Error::Denied);
        }
    }
    drop(db);
    let mut db = Store::open(&file, gate)?;
    for (op, args) in [(Get, &get), (Save, &save), (Receipt, &receipt)] {
        if !matches!(
            db.invoke(org, op, token, args, None, &clock),
            Err(Error::Denied)
        ) {
            return Err(Error::Conflict);
        }
    }
    if !matches!(db.provision(&decision, token, &clock), Err(Error::Denied)) {
        return Err(Error::Conflict);
    }
    let queue = db.queued()?;
    if queue.len() != 1 || queue[0]["data"] != json!({"version":1}) {
        return Err(Error::Conflict);
    }
    send(&json!({"logout":true,"denied":4,"events":queue.len()}))
}

fn run() -> Outcome<()> {
    let mut input = io::stdin().lock();
    let boot = receive(&mut input)?;
    if boot["flow"] == "direct" {
        return browser(&mut input, &boot);
    }
    if text(&boot, "issuer")? != local::ISSUER
        || text(&boot, "agent")? != "agt_demo_0001"
        || text(&boot, "path")? != "/tmp/field-notes.db"
    {
        return Err(Error::Denied);
    }
    let origin = Instant::now();
    let start = now()?;
    let high = std::cell::Cell::new(start);
    let clock = || {
        let t = now()?;
        if t < high.replace(t) || t - start >= 60_000 || origin.elapsed().as_secs() >= 60 {
            return Err(Refused);
        }
        Ok(t)
    };
    let snapshot = Snapshot::decode(&serde_json::to_vec(&boot["snapshot"])?)?;
    let org = snapshot.workspace();
    if snapshot.app() != local::APP
        || snapshot.status() != Status::Active
        || snapshot.generation() != Some(1)
        || snapshot.grant().revision() != 1
        || !snapshot.fresh(start)
    {
        return Err(Error::Denied);
    }
    let decision = Provision {
        org,
        actor_id: text(&boot, "agent")?,
        actor: Actor::Agent,
        client_id: text(&boot, "govern")?,
        grant: snapshot.grant(),
    };
    let file = Location::initialize(
        "/tmp/field-notes.db".into(),
        &serde_json::to_vec(&boot["keys"])?,
        start / 1000,
    )?;
    let mut db = Store::open(&file, Store::limits()?)?;
    db.observe(org, &snapshot, &clock)?;
    let mut channels: BTreeMap<u64, Session<'static>> = BTreeMap::new();
    let mut bound = BTreeSet::new();
    send(&json!({"ready":true}))?;
    for index in 0..256 {
        let message = receive(&mut input)?;
        if message == json!({"finish":true}) {
            // Independent reopen. Two committed operations must produce
            // exactly two records in the durable outbox despite a lost reply.
            drop(db);
            let mut reader = Store::open(&file, Store::limits()?)?;
            let queued = reader.queued()?;
            if queued.len() != 2
                || !queued.iter().enumerate().all(|(i, e)| {
                    e["orgid"] == org
                        && e["subject"] == "urn:admetos:field-notes:note:bridge"
                        && e["data"]["version"] == i + 1
                })
            {
                return Err(Error::Conflict);
            }
            drop(reader);
            send(
                &json!({"frames":index,"sessions":channels.len(),"exchanges":bound.len(),"outbox":queued.len()}),
            )?;
            let credentials = admetos_sdk::delivery::http::Credentials::new(
                local::APP,
                text(&boot, "client")?,
                text(&boot, "secret")?,
            )?;
            return publication(&file, &snapshot, &credentials, &mut input);
        }
        let slot = message["channel"]
            .as_u64()
            .filter(|s| (1..=32).contains(s))
            .ok_or(Error::InvalidInput)?;
        let token = text(&message, "token")?;
        let body = text(&message, "body")?.as_bytes();
        if message["open"] == true {
            if channels.contains_key(&slot) {
                return Err(Error::Conflict);
            }
            let session = db.open_tools(Profile::Handshake, token, &clock)?;
            // The test operator authorized exactly one agent from the
            // preselected Govern client for this installation. Match each
            // exchanged credential to that independent decision in SQLite.
            if bound.insert(Sha256::digest(token.as_bytes())) {
                db.provision(&decision, token, &clock)?;
            }
            channels.insert(slot, session);
        }
        let channel = channels.get_mut(&slot).ok_or(Error::Denied)?;
        let response = db.frame(channel, org, token, body, &clock)?;
        let value = response.as_deref().map(parse).transpose()?;
        send(&json!({"reply":value}))?;
    }
    Err(Error::InvalidInput)
}
fn main() -> std::process::ExitCode {
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(kind) => {
            eprintln!("Private gateway check stopped ({kind:?}).");
            std::process::ExitCode::FAILURE
        }
    }
}
