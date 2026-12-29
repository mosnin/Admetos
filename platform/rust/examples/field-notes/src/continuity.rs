//! Optional local adapter for the shared access continuity tests.
//! The only accepted messages are bounded fixture commands. No path, claims,
//! key, subject, tool argument or application data is accepted over stdin.
use crate::{
    demo::{Bus, NOW, PrivateDir, SUBJECT, active, approve, notice, removal, save},
    local::{APP, Local, ORG, agent, person},
    store::{Error, Operation, Outcome, Store},
};
use admetos_sdk::{installation::Snapshot, wire::arguments_hash};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};
use zeroize::Zeroizing;

const OTHER: &str = "org_example2";
const INDEX: &str = "urn:admetos:field-notes:note:index";

struct Scenario {
    store: Store,
    issuer: Local,
    agent: bool,
    original: Zeroizing<String>,
    other: Zeroizing<String>,
    successor: Option<Zeroizing<String>>,
    target: Snapshot,
    bus: Bus,
    now: u64,
    number: u32,
    // Drop the connection before the temporary directory.
    dir: PrivateDir,
}

fn issue(issuer: &Local, bot: bool, org: &str, name: &str, at: u64) -> Zeroizing<String> {
    let mut claims = if bot { agent(at) } else { person(at, name) };
    claims["org"]["id"] = json!(org);
    claims["jti"] = json!(format!("test-{name}-{at}"));
    issuer.sign(&claims)
}

fn from_json(value: Value) -> Outcome<Snapshot> {
    Ok(Snapshot::decode(&serde_json::to_vec(&value)?)?)
}

fn put(db: &mut Store, org: &str, token: &str, subject: &str, key: &str, at: u64) -> Outcome<()> {
    let mut payload = save(key, 0, if subject == INDEX { SUBJECT } else { "private" });
    payload["urn"] = json!(subject);
    let record = db.invoke(
        org,
        Operation::Save,
        token,
        &serde_json::to_vec(&payload)?,
        None,
        &|| Ok(at * 1000),
    )?;
    if record.value["version"] != 1 {
        return Err(Error::Unavailable);
    }
    Ok(())
}

fn fetch(db: &mut Store, org: &str, token: &str, subject: &str, at: u64) -> Outcome<()> {
    let args = serde_json::to_vec(&json!({"urn":subject}))?;
    let record = db.invoke(org, Operation::Get, token, &args, None, &|| Ok(at * 1000))?;
    let expected = if subject == INDEX { SUBJECT } else { "private" };
    if record.value["value"]["text"] != expected {
        return Err(Error::Unavailable);
    }
    Ok(())
}

fn verdict(result: Outcome<()>) -> Outcome<&'static str> {
    match result {
        Ok(()) => Ok("allow"),
        Err(Error::Denied) => Ok("deny"),
        Err(e) => Err(e),
    }
}

impl Scenario {
    fn new(agent: bool) -> Outcome<Self> {
        let issuer = Local::fresh("test_signer");
        let keys = serde_json::to_vec(&issuer.keys())?;
        let dir = PrivateDir::create(&keys, NOW)?;
        let mut store = Store::open(&dir.1, Store::limits()?)?;
        // Only the target's positive observation expires during the outage.
        let mut target = active(ORG, 1, 1, NOW)?.to_json();
        target["expiresAt"] = json!((NOW + 2) * 1000);
        let target = from_json(target)?;
        let mut other_target = active(OTHER, 1, 1, NOW)?.to_json();
        other_target["installation"]["accountsId"] = json!("ins_peer");
        other_target["installation"]["grant"]["installationId"] = json!("peer_1");
        let other_target = from_json(other_target)?;
        let bus = Bus::new(&target)?;
        let original = issue(&issuer, agent, ORG, "original", NOW);
        let other = issue(&issuer, agent, OTHER, "peer", NOW);
        for (config, handle) in [(&target, &original), (&other_target, &other)] {
            let org = config.workspace();
            store.observe(org, config, &|| Ok(NOW * 1000))?;
            approve(&mut store, config, handle, agent, NOW)?;
            put(&mut store, org, handle, INDEX, "seed-index", NOW)?;
            put(&mut store, org, handle, SUBJECT, "seed-note", NOW)?;
        }
        Ok(Self {
            store,
            issuer,
            agent,
            original,
            other,
            successor: None,
            target,
            bus,
            now: NOW,
            number: 0,
            dir,
        })
    }

    fn attempt(&mut self, name: &str, workspace: &str) -> Outcome<Value> {
        let token = match name {
            "original" => &self.original,
            "peer" => &self.other,
            "replacement" => self.successor.as_ref().ok_or(Error::Unavailable)?,
            _ => return Err(Error::InvalidInput),
        };
        let org = match workspace {
            "target" => ORG,
            "sibling" => OTHER,
            _ => return Err(Error::InvalidInput),
        };
        self.number = self.number.checked_add(1).ok_or(Error::Unavailable)?;
        // A distinct directory note and a protected note. Each successful
        // write adds its own immutable record, never overwriting a canary.
        let visible = verdict(fetch(&mut self.store, org, token, INDEX, self.now))?;
        let read = verdict(fetch(&mut self.store, org, token, SUBJECT, self.now))?;
        let key = format!("attempt-{}", self.number);
        let urn = format!("urn:admetos:field-notes:note:{key}");
        let write = verdict(put(&mut self.store, org, token, &urn, &key, self.now))?;
        Ok(json!({"visible":visible,"read":read,"write":write}))
    }

    fn records(&self) -> Outcome<Value> {
        // Keep credentials and note bodies inside the process. Only synthetic
        // revision labels cross this test boundary.
        let reader = Connection::open_with_flags(
            self.dir.path(),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        let tx = reader.unchecked_transaction()?;
        let mut value = json!({});
        for (label, org) in [("target", ORG), ("sibling", OTHER)] {
            let mut stmt =
                tx.prepare("SELECT subject,version,note FROM notes WHERE org=?1 ORDER BY subject")?;
            let mut items = stmt.query([org])?;
            let mut labels = Vec::new();
            while let Some(r) = items.next()? {
                let subject: String = r.get(0)?;
                let version: u64 = r.get(1)?;
                let note: String = r.get(2)?;
                labels.push(arguments_hash(&json!([org, subject, version, note]))?);
            }
            let totals: (i64, i64) = tx.query_row(
                "SELECT
                (SELECT COUNT(*) FROM operations WHERE org=?1),
                (SELECT COUNT(*) FROM outbox WHERE org=?1)",
                [org],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let count = i64::try_from(labels.len()).map_err(|_| Error::Unavailable)?;
            if totals != (count, count) {
                return Err(Error::Unavailable);
            }
            value[label] = json!(labels);
        }
        tx.commit()?;
        Ok(value)
    }

    fn deliver(&mut self, name: &str) -> Outcome<Value> {
        let current = |event: &str, installation: &str, product: &str, generation: u64| {
            notice(
                ORG,
                event,
                "installation.removed",
                &format!("installation:{installation}"),
                json!({"org":ORG,"by":"operator","appId":product,"installationId":installation,"generation":generation}),
            )
        };
        let event = match name {
            "unrelated" => current("notice_different", "ins_other", "field-notes-legacy", 1),
            "removed" | "repeated" | "delayed" => removal(),
            "retired" => current("notice_two", "ins_demo", APP, 2),
            _ => return Err(Error::InvalidInput),
        };
        // As for any new delivery, use the subscription in force when it is sent.
        // The event body is unchanged even on delayed redelivery.
        self.bus.send(&mut self.store, &event, self.now)?;
        Ok(json!({"status":204,"body":serde_json::to_string(&event)?}))
    }

    fn step(&mut self, command: &str) -> Outcome<Value> {
        match command {
            "info" => Ok(
                json!({"target":ORG,"sibling":OTHER,"accountsId":self.target.accounts_id(),
                    "generation":self.target.generation(),
                    "channel":if self.agent{"agent"}else{"person"},"appId":APP}),
            ),
            "records" => self.records(),
            "unavailable" => {
                self.now += 3;
                if self.target.fresh(self.now * 1000) {
                    return Err(Error::Unavailable);
                }
                Ok(Value::Null)
            }
            "available" => {
                let mut renewal = self.target.to_json();
                renewal["observedAt"] = json!(self.now * 1000);
                renewal["expiresAt"] = json!((self.now + 60) * 1000);
                let renewed = from_json(renewal)?;
                self.store.observe(ORG, &renewed, &|| Ok(self.now * 1000))?;
                self.target = renewed;
                Ok(Value::Null)
            }
            "reconnect" => {
                let token = issue(&self.issuer, self.agent, ORG, "retry", self.now);
                match approve(&mut self.store, &self.target, &token, self.agent, self.now) {
                    Err(Error::Denied) => Ok(json!("denied")),
                    Ok(()) => Ok(json!("active")),
                    Err(e) => Err(e),
                }
            }
            "reinstall" => {
                self.now += 1;
                let next = active(ORG, 2, 3, self.now)?;
                self.store.observe(ORG, &next, &|| Ok(self.now * 1000))?;
                self.bus = Bus::new(&next)?;
                self.target = next;
                Ok(json!(self.target.generation()))
            }
            "issue" => {
                let next = issue(&self.issuer, self.agent, ORG, "replacement", self.now);
                approve(&mut self.store, &self.target, &next, self.agent, self.now)?;
                self.successor = Some(next);
                Ok(json!("replacement"))
            }
            _ => {
                let mut parts = command.split(' ');
                match (parts.next(), parts.next(), parts.next(), parts.next()) {
                    (Some("attempt"), Some(id), Some(workspace), None) => {
                        self.attempt(id, workspace)
                    }
                    (Some("deliver"), Some(kind), None, None) => self.deliver(kind),
                    _ => Err(Error::InvalidInput),
                }
            }
        }
    }
}

fn drive(mut input: impl BufRead, mut output: impl Write, bot: bool) -> Outcome<()> {
    let mut case = Scenario::new(bot)?;
    for _ in 0..256 {
        let mut line = String::new();
        input
            .by_ref()
            .take(128)
            .read_line(&mut line)
            .map_err(|_| Error::InvalidInput)?;
        let message = line.strip_suffix('\n').ok_or(Error::InvalidInput)?;
        let closing = message == "close";
        let data = if closing {
            Value::Null
        } else {
            case.step(message)?
        };
        writeln!(output, "{data}")
            .and_then(|_| output.flush())
            .map_err(|_| Error::Unavailable)?;
        if closing {
            return Ok(());
        }
    }
    Err(Error::InvalidInput)
}

pub(crate) fn run(bot: bool) -> std::process::ExitCode {
    match drive(io::stdin().lock(), io::stdout().lock(), bot) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(_) => std::process::ExitCode::FAILURE,
    }
}
