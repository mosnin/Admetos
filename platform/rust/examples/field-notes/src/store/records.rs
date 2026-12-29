//! The get, save and receipt contracts from the generated Field Notes app.
use super::authority::Boundary;
use super::*;
use admetos_sdk::{
    access::{Effect, Request, Rule},
    records::{Receipt, Write, prepare_key, record_etag, valid_operation_key},
    wire::{arguments_hash, parse},
};
use serde::Deserialize;
use serde_json::{Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[derive(Clone, Copy)]
pub(crate) enum Operation {
    Get,
    Save,
    Receipt,
}

impl Operation {
    pub(super) fn rule(self) -> Rule<'static> {
        let (tool, effect, scope) = match self {
            Self::Get => ("get", Effect::Read, Scope::ContextRead),
            Self::Save => ("save", Effect::Write, Scope::ContextWrite),
            Self::Receipt => ("receipt", Effect::Read, Scope::ContextRead),
        };
        Rule {
            app: APP,
            kind: "note",
            tool,
            scopes: Scopes::of(&[scope]),
            effect,
            agents: true,
        }
    }
}

/// Keep note text and actor evidence out of automatic logging.
pub(crate) struct Reply {
    pub value: Value,
    pub etag: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    urn: String,
    #[serde(default)]
    prepare: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Note {
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Save {
    urn: String,
    version: u64,
    value: Note,
    request_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Inspect {
    urn: String,
    request_id: String,
}

impl Store {
    /// Invoke one tool locally. The outer adapter must cap the transport
    /// before buffering, reject duplicate headers and enforce its own deadline.
    pub(crate) fn invoke(
        &mut self,
        target_org: &str,
        operation: Operation,
        token: &str,
        bytes: &[u8],
        if_match: Option<&str>,
        clock: Clock<'_>,
    ) -> Outcome<Reply> {
        let pending = self.gate.prepare()?;
        let started = clock()?;
        let high = std::cell::Cell::new(started);
        let bound = || {
            let now = clock()?;
            if now < high.replace(now) {
                return Err(Refused);
            }
            Ok(now)
        };
        let clock: Clock<'_> = &bound;
        let p = self.verifier.verify(token, started / 1000)?;
        // A request selects a resource, never an authority. Check the host's
        // target before the request body is interpreted or a row is read.
        if p.workspace() != target_org {
            return Err(Error::Denied);
        }
        let workspace = pending.identify(p.workspace())?;
        let input = parse(bytes)?;
        let subject = input["urn"].as_str().ok_or(Error::InvalidInput)?;
        let permit = workspace.enter(subject)?;
        let r = Request::new(&p, operation.rule(), permit.route().address())?;
        self.execute_record(&r, &input, if_match, clock)
    }

    pub(super) fn execute_record(
        &mut self,
        r: &Request<'_>,
        input: &Value,
        if_match: Option<&str>,
        clock: Clock<'_>,
    ) -> Outcome<Reply> {
        let operation = match r.rule().tool {
            "get" => Operation::Get,
            "save" => Operation::Save,
            "receipt" => Operation::Receipt,
            _ => return Err(Error::Denied),
        };
        if if_match.is_some() && r.rule().effect != Effect::Write {
            return Err(Error::InvalidInput);
        }
        // A single local writer. Even reads serialize with revocations. Larger
        // services must move this boundary together with their record owner.
        let _before_lock = clock()?;
        let tx = file::begin(&mut self.db, &self.pin, Some(r.address()))?;
        let writer = Boundary { db: &tx, clock };
        let grant = writer.authorize(&self.verifier, r)?;
        let output = match operation {
            Operation::Get => read(&tx, r, &grant, serde_json::from_value(input.clone())?)?,
            Operation::Save => save(&tx, r, &grant, input, if_match, clock()?)?,
            Operation::Receipt => inspect(&tx, r, &grant, serde_json::from_value(input.clone())?)?,
        };
        // Includes the lost-reply and duplicate-key branches. No await,
        // webhook delivery or application callback between check and commit.
        if writer.authorize(&self.verifier, r)? != grant {
            return Err(Error::Denied);
        }
        tx.commit()?;
        Ok(output)
    }
}

fn note(db: &Connection, r: &Request<'_>) -> Outcome<(u64, Option<String>)> {
    let a = r.address();
    let result: Option<(u64, String)> = db
        .query_row(
            "SELECT version,note FROM notes WHERE org=?1 AND subject=?2",
            params![a.workspace().as_str(), a.subject().as_str()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match result {
        Some((v, body)) if valid_note(&body) => Ok((v, Some(body))),
        Some(_) => Err(Error::Unavailable),
        None => Ok((0, None)),
    }
}

fn valid_note(s: &str) -> bool {
    !s.is_empty() && s.len() <= 12_000 && s.encode_utf16().count() <= 4000
}

fn read(db: &Connection, r: &Request<'_>, g: &Grant, args: Read) -> Outcome<Reply> {
    if args.urn != r.address().subject().as_str() {
        return Err(Error::InvalidInput);
    }
    let (version, body) = note(db, r)?;
    let mut output = json!({"version":version,"value":body.map(|text|json!({"text":text}))});
    if args.prepare {
        output["operationKey"] = json!(prepare_key(r, g, version)?);
    }
    Ok(Reply {
        value: output,
        etag: Some(record_etag(version)?),
    })
}

struct Saved {
    grant: Grant,
    intent: String,
    receipt: Receipt,
}

fn previous(db: &Connection, r: &Request<'_>, key: &str) -> Outcome<Option<Saved>> {
    let p = r.principal();
    let saved: Option<(String, u64, String, Vec<u8>)> = db
        .query_row(
            "SELECT lifetime,revision,intent,receipt FROM operations WHERE
        org=?1 AND subject=?2 AND kind=?3 AND actor=?4 AND operation=?5",
            params![
                p.workspace(),
                r.address().subject().as_str(),
                actor(p),
                p.id(),
                key
            ],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some((id, revision, intent, raw)) = saved else {
        return Ok(None);
    };
    let grant = Grant::new(&id, revision).map_err(|_| Error::Unavailable)?;
    let receipt = Receipt::decode(&raw).map_err(|_| Error::Unavailable)?;
    let v = receipt.to_json();
    if v["orgId"] != p.workspace()
        || v["subject"] != r.address().subject().as_str()
        || v["principal"]["kind"] != actor(p)
        || v["principal"]["id"] != p.id()
        || v["tool"] != "save"
    {
        return Err(Error::Unavailable);
    }
    Ok(Some(Saved {
        grant,
        intent,
        receipt,
    }))
}

fn inspect(db: &Connection, r: &Request<'_>, g: &Grant, args: Inspect) -> Outcome<Reply> {
    if args.urn != r.address().subject().as_str() || !valid_operation_key(&args.request_id) {
        return Err(Error::InvalidInput);
    }
    let receipt = previous(db, r, &args.request_id)?
        .filter(|s| s.grant == *g)
        .map(|s| s.receipt.to_json());
    Ok(Reply {
        value: json!({"receipt":receipt}),
        etag: None,
    })
}

fn save(
    db: &Connection,
    r: &Request<'_>,
    g: &Grant,
    input: &Value,
    tag: Option<&str>,
    at: u64,
) -> Outcome<Reply> {
    let args: Save = serde_json::from_value(input.clone())?;
    if args.urn != r.address().subject().as_str() || !valid_note(&args.value.text) {
        return Err(Error::InvalidInput);
    }
    let p = r.principal();
    let key = &args.request_id;
    let write = Write {
        target_argument: "urn",
        key_argument: Some("requestId"),
        key,
        expected_version: args.version,
        if_match: tag,
        accepts_if_match: true,
    };
    let binding = write.bind_at(r, g, input)?;
    let intent = arguments_hash(
        &json!({"requestHash":binding.request_hash(),"schemaVersion":1,
        "event":"changed","value":input["value"]}),
    )?;
    if let Some(saved) = previous(db, r, key)? {
        if *g != saved.grant || saved.intent != intent || !binding.compare(&saved.receipt) {
            return Err(Error::Conflict);
        }
        return Ok(Reply {
            value: saved.receipt.to_json(),
            etag: None,
        });
    }
    let (version, _) = note(db, r)?;
    let etag = record_etag(version)?;
    if args.version != version || tag.is_some_and(|provided| provided != etag) {
        return Err(Error::Precondition);
    }
    let org = p.workspace();
    let subject = r.address().subject().as_str();
    let next = binding.version();
    let time = OffsetDateTime::from_unix_timestamp_nanos(i128::from(at) * 1_000_000)
        .map_err(|_| Error::Unavailable)?
        .format(&Rfc3339)
        .map_err(|_| Error::Unavailable)?;
    // These ids are private database correlations. Neither one grants access.
    let (id, event): (String, String) = db.query_row(
        "SELECT 'rec_' || lower(hex(randomblob(16))), lower(hex(randomblob(16)))",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let receipt = binding.prepare_receipt(&id, &time, Some(&event))?.to_json();
    let rows = db.execute(
        "INSERT INTO notes VALUES(?1,?2,?3,?4)
        ON CONFLICT(org,subject) DO UPDATE SET version=excluded.version,note=excluded.note
        WHERE notes.version=?5",
        params![org, subject, next, args.value.text, version],
    )?;
    if rows != 1 {
        return Err(Error::Precondition);
    }
    db.execute(
        "INSERT INTO operations VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![
            org,
            subject,
            actor(p),
            p.id(),
            key,
            g.id(),
            g.revision(),
            intent,
            serde_json::to_vec(&receipt)?
        ],
    )?;
    let mut data = json!({"version":next});
    if p.kind() == Kind::Agent {
        data["agentId"] = json!(p.id());
    }
    let envelope = json!({"specversion":"1.0","id":event,"idempotencykey":format!("sdk.{event}"),"time":time,"orgid":org,"subject":subject,
        "actortype":"system","actorid":APP,"source":format!("adm://{APP}"),
        "type":format!("com.admetos.{APP}.note.changed"),"datacontenttype":"application/json","data":data});
    super::enqueue(
        db,
        r.address(),
        g,
        &event,
        &serde_json::to_vec(&envelope)?,
        at,
    )?;
    Ok(Reply {
        value: receipt,
        etag: None,
    })
}
