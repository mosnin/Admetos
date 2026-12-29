//! Local test data, publisher and one end-to-end walk through the host.
//! None of this module is a production provisioner, clock or identity source.
use crate::{
    local::*,
    store::{Error, Location, Operation, Outcome, Provision, Reply, Store},
};
use admetos_sdk::{
    access::Actor,
    auth::Role,
    installation::Snapshot,
    webhooks::{Delivery, Receiver, WINDOW},
};
use hmac::{Hmac, KeyInit, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use std::{fs, path::PathBuf};
use zeroize::Zeroizing;

pub(crate) const NOW: u64 = 1_800_000_000;
pub(crate) const SUBJECT: &str = "urn:admetos:field-notes:note:one";
pub(crate) const FORM: &str = "application/x-www-form-urlencoded;charset=UTF-8";

/// Local issuer only. Accounts posts a single form field to a pinned URL.
pub(crate) fn logout_form(k: &Local, who: &str, sid: &str, at: u64) -> Zeroizing<String> {
    let mut header = k.header();
    header["typ"] = json!("logout+jwt");
    let payload = json!({"iss":ISSUER,"aud":CLIENT,"sub":who,"sid":sid,"jti":format!("logout-{sid}-{at}"),
        "iat":at,"exp":at+120,"events":{(admetos_sdk::auth::LOGOUT_EVENT):{}}});
    let token = k.sign_test_bytes(
        &serde_json::to_vec(&header).expect("fixture header"),
        &serde_json::to_vec(&payload).expect("fixture notice"),
    );
    Zeroizing::new(format!("logout_token={}", token.as_str()))
}
const SUB: &str = "sub_00000000000000000000000000000001";

pub(crate) struct PrivateDir(PathBuf, pub(crate) Location);

impl PrivateDir {
    pub(crate) fn create(keys: &[u8], observed: u64) -> Outcome<Self> {
        let path = std::env::temp_dir().join(format!("field-notes-{}", random_hex(16)?));
        let mut dir = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        dir.create(&path).map_err(|_| Error::Unavailable)?;
        match Location::initialize(path.join("example.db"), keys, observed) {
            Ok(location) => Ok(Self(path, location)),
            Err(error) => {
                let _ = fs::remove_dir_all(&path);
                Err(error)
            }
        }
    }
    #[cfg(any(test, feature = "access-review"))]
    pub(crate) fn path(&self) -> &std::path::Path {
        self.1.path()
    }
}

impl Drop for PrivateDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn random_hex(count: usize) -> Outcome<String> {
    let mut random = Zeroizing::new(vec![0; count]);
    getrandom::fill(&mut random).map_err(|_| Error::Unavailable)?;
    Ok(hex(&random))
}

pub(crate) fn active(org: &str, generation: u64, revision: u64, at: u64) -> Outcome<Snapshot> {
    Ok(Snapshot::decode(&serde_json::to_vec(&json!({
        "snapshotVersion":1,"appId":APP,"orgId":org,"observedAt":at*1000,"expiresAt":at*1000+60_000,
        "installation":{"accountsId":"ins_demo","accountsGeneration":generation,
            "grant":{"installationId":format!("local_{generation}"),"revision":revision},
            "scopes":["context:read","context:write","events:subscribe","events:publish"],
            "status":"active","validFrom":at}
    }))?)?)
}

pub(crate) fn approve(
    store: &mut Store,
    s: &Snapshot,
    token: &str,
    bot: bool,
    at: u64,
) -> Outcome<()> {
    let teams = [TEAM.to_owned()];
    let decision = Provision {
        org: s.workspace(),
        client_id: if bot { GOVERN } else { CLIENT },
        actor_id: if bot { AGENT } else { USER },
        actor: if bot {
            Actor::Agent
        } else {
            Actor::Person {
                role: Role::Member,
                teams: &teams,
                version: 3,
            }
        },
        grant: s.grant(),
    };
    store.provision(&decision, token, &|| Ok(at * 1000))
}

pub(crate) struct Bus {
    key: Zeroizing<String>,
    pub receiver: Receiver,
}

impl Bus {
    pub(crate) fn new(installation: &Snapshot) -> Outcome<Self> {
        let key = Zeroizing::new(format!("whsec_{}", random_hex(32)?));
        let receiver = Receiver::new(installation, SUB, &key, WINDOW)?;
        Ok(Self { key, receiver })
    }
    pub(crate) fn send(&self, store: &mut Store, event: &Value, at: u64) -> Outcome<()> {
        let raw = serde_json::to_vec(event)?;
        let mut mac =
            Hmac::<Sha256>::new_from_slice(self.key.as_bytes()).map_err(|_| Error::Unavailable)?;
        mac.update(format!("{at}.").as_bytes());
        mac.update(&raw);
        let signature = format!("t={at},v1={}", hex(&mac.finalize().into_bytes()));
        let input = Delivery {
            body: &raw,
            content_type: &["application/cloudevents+json"],
            subscription: &[SUB],
            signature: &[&signature],
        };
        store.receive(&self.receiver, &input, &|| Ok(at * 1000))
    }
}

pub(crate) fn notice(org: &str, id: &str, name: &str, subject: &str, data: Value) -> Value {
    json!({"specversion":"1.0","time":"2027-01-15T08:00:01.000Z","id":id,
        "source":"adm://accounts","actorid":"accounts","actortype":"system","orgid":org,
        "type":format!("com.admetos.accounts.{name}"),"datacontenttype":"application/json",
        "subject":format!("urn:admetos:accounts:{subject}"),"data":data})
}

pub(crate) fn removal() -> Value {
    notice(
        ORG,
        "notice_one",
        "installation.removed",
        "installation:ins_demo",
        json!({"org":ORG,"by":"operator","appId":APP,"installationId":"ins_demo","generation":1}),
    )
}

pub(crate) fn save(key: &str, before: u64, text: &str) -> Value {
    json!({"urn":SUBJECT,"requestId":key,"version":before,"value":{"text":text}})
}

pub(crate) fn call(
    db: &mut Store,
    op: Operation,
    token: &str,
    args: &Value,
    tag: Option<&str>,
    at: u64,
) -> Outcome<Reply> {
    db.invoke(ORG, op, token, &serde_json::to_vec(args)?, tag, &|| {
        Ok(at * 1000)
    })
}
fn require(condition: bool) -> Outcome<()> {
    if condition {
        Ok(())
    } else {
        Err(Error::Unavailable)
    }
}

pub(crate) fn run() -> Outcome<Value> {
    use Operation::{Get, Receipt, Save};
    let issuer = Local::fresh("signing_1");
    let keys = serde_json::to_vec(&issuer.keys())?;
    let dir = PrivateDir::create(&keys, NOW)?;
    let budget = Store::limits()?;
    let connect = || Store::open(&dir.1, budget.clone());
    let mut db = connect()?;
    let initial = active(ORG, 1, 1, NOW)?;
    db.observe(ORG, &initial, &|| Ok(NOW * 1000))?;
    let user = issuer.sign(&person(NOW, "first"));
    let bot = issuer.sign(&agent(NOW));
    approve(&mut db, &initial, &user, false, NOW)?;
    approve(&mut db, &initial, &bot, true, NOW)?;
    let query = json!({"urn":SUBJECT,"prepare":true});
    let read = call(&mut db, Get, &user, &query, None, NOW)?;
    require(read.value["version"] == 0 && read.value["value"].is_null())?;
    let key = read.value["operationKey"]
        .as_str()
        .ok_or(Error::InvalidInput)?;
    let first = save(key, 0, "Meeting notes • 東京");
    let wrote = call(&mut db, Save, &user, &first, read.etag.as_deref(), NOW)?;
    let inspect = json!({"urn":SUBJECT,"requestId":key});
    drop(db);
    let mut db = connect()?;
    let replay = call(&mut db, Save, &user, &first, read.etag.as_deref(), NOW)?;
    let found = call(&mut db, Receipt, &user, &inspect, None, NOW)?;
    require(wrote.value == replay.value && wrote.value == found.value["receipt"])?;
    require(call(&mut db, Receipt, &bot, &inspect, None, NOW)?.value["receipt"].is_null())?;
    let before = call(&mut db, Get, &bot, &query, None, NOW)?;
    let second = save("agent-review", 1, "Meeting notes • reviewed");
    let revised = call(&mut db, Save, &bot, &second, before.etag.as_deref(), NOW)?;
    require(revised.value["version"] == 2)?;
    drop(db);
    let mut db = connect()?;
    let after = call(&mut db, Get, &user, &json!({"urn":SUBJECT}), None, NOW)?;
    require(after.value["version"] == 2 && after.value["value"] == second["value"])?;
    let bus = Bus::new(&initial)?;
    bus.send(&mut db, &removal(), NOW + 1)?;
    bus.send(&mut db, &removal(), NOW + 1)?;
    for credential in [&user, &bot] {
        require(matches!(
            call(&mut db, Get, credential, &query, None, NOW + 1),
            Err(Error::Denied)
        ))?;
    }
    db.observe_keys(&keys, NOW + 1)?;
    let renewed = active(ORG, 2, 3, NOW + 2)?;
    db.observe(ORG, &renewed, &|| Ok((NOW + 2) * 1000))?;
    let fresh = issuer.sign(&person(NOW + 2, "second"));
    approve(&mut db, &renewed, &fresh, false, NOW + 2)?;
    let denied = save("stale", 2, "Must not appear");
    for credential in [&user, &bot] {
        for (tool, body) in [(Get, &query), (Save, &denied), (Receipt, &inspect)] {
            require(matches!(
                call(&mut db, tool, credential, body, None, NOW + 2),
                Err(Error::Denied)
            ))?;
        }
    }
    require(call(&mut db, Get, &fresh, &query, None, NOW + 2)?.value["version"] == 2)?;
    require(call(&mut db, Receipt, &fresh, &inspect, None, NOW + 2)?.value["receipt"].is_null())?;
    let form = logout_form(&issuer, USER, "second", NOW + 2);
    db.logout(CLIENT, FORM, form.as_bytes(), &|| Ok((NOW + 2) * 1000))?;
    require(matches!(
        call(&mut db, Get, &fresh, &query, None, NOW + 3),
        Err(Error::Denied)
    ))?;
    Ok(
        json!({"grant":initial.grant().to_json(),"orgId":ORG,"get":query,"inspection":inspect,
        "saves":[{"kind":"person","id":USER,"read":read.value,"etag":read.etag,"input":first,"receipt":wrote.value},
        {"kind":"agent","id":AGENT,"read":before.value,"etag":before.etag,"input":second,"receipt":revised.value}],
        "replay":replay.value,"found":found.value,"final":after.value,"events":db.queued()?}),
    )
}
