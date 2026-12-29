//! Shared offline data for the single-row delivery comparisons.
use admetos_sdk::{
    delivery::{Authority, Delivery, LEASE_MS, Lease, Observation, Record, Response, Status, Step},
    geometry::{Address, AppId},
    installation::Snapshot,
    owners::PinnedWriter,
};
use serde_json::json;

pub const NOW: u64 = 1_800_000_000_000;
pub const EVENT: &str = "evt_ledger00000001";
pub const WORKSPACE: &str = "org_000001";
pub const URN: &str = "urn:admetos:ledger:document:42";
pub const TYPE: &str = "com.admetos.ledger.document.changed";
pub const ACK: &[u8] = br#"{"accepted":["evt_ledger00000001"]}"#;
pub const PARTIAL: &[u8] = br#"{"accepted":[]}"#;

pub fn snapshot(at: u64, status: &str, id: &str, revision: u64, generation: u64) -> Snapshot {
    Snapshot::decode(&serde_json::to_vec(&json!({
        "snapshotVersion":1,"appId":"ledger","orgId":WORKSPACE,"observedAt":at,"expiresAt":at+60_000,
        "installation":{"accountsId":"ins_original","accountsGeneration":generation,
            "grant":{"installationId":id,"revision":revision},
            "scopes":["events:publish"],"status":status,"validFrom":NOW/1000}
    })).unwrap()).unwrap()
}
pub fn event(version: u8) -> Vec<u8> {
    serde_json::to_vec(&json!({"specversion":"1.0","id":EVENT,"time":"2026-12-28T00:00:00Z",
        "orgid":WORKSPACE,"subject":URN,"actortype":"system","actorid":"ledger","source":"adm://ledger",
        "type":TYPE,"datacontenttype":"application/json","idempotencykey":format!("sdk.{EVENT}"),
        "data":{"version":version}})).unwrap()
}
pub struct Trial {
    pub owner: PinnedWriter,
    pub moved: PinnedWriter,
    pub data: Vec<u8>,
    pub changed: Vec<u8>,
    pub active: Snapshot,
    pub off: Snapshot,
    pub successor: Snapshot,
}
impl Trial {
    pub fn new() -> Self {
        let app = AppId::new("ledger").unwrap();
        Self {
            owner: PinnedWriter::new_root(app).unwrap(),
            moved: PinnedWriter::new_root(app).unwrap(),
            data: event(1),
            changed: event(2),
            active: snapshot(NOW, "active", "original", 1, 1),
            off: snapshot(NOW, "removed", "original", 2, 1),
            successor: snapshot(NOW, "active", "restored", 3, 2),
        }
    }
    pub fn row<'a>(&'a self, state: &'a Delivery, time: u64) -> Observation<'a> {
        Observation {
            state,
            now: time,
            header: self.owner.expected(),
            writer: &self.owner,
            record: Record {
                address: Address::new(WORKSPACE, URN).unwrap(),
                id: EVENT,
                event_type: TYPE,
                bytes: &self.data,
                grant: self.active.grant(),
                accounts_id: self.active.accounts_id(),
                generation: 1,
            },
        }
    }
}
pub fn http(status: u16, body: &[u8]) -> Response<'_> {
    Response::Http {
        status,
        body,
        retry_after_ms: None,
    }
}
pub fn proceed<T>(step: Step<T>) -> T {
    let Step::Proceed(h) = step else {
        panic!("expected a network step")
    };
    h
}
pub fn stored<T>(step: Step<T>) -> Delivery {
    let Step::Store(s) = step else {
        panic!("expected a stored outcome")
    };
    s
}
pub fn label<T>(step: Step<T>) -> &'static str {
    match step {
        Step::Superseded => "superseded",
        Step::Proceed(_) => "proceed",
        Step::Store(row) => match row.status() {
            Status::Pending => "retry",
            Status::Sent => "sent",
            Status::Dead => "dead",
        },
    }
}
impl Trial {
    pub fn failed(&self, start: &Delivery) -> Delivery {
        let time = start.next_attempt_at();
        let take = Lease::take(&self.row(start, time)).unwrap().unwrap();
        let state = take.state().clone();
        let o = self.row(&state, time);
        let fresh = snapshot(time, "active", "original", 1, 1);
        let access = Authority::Allowed(&fresh);
        let m = proceed(take.token(&o, access).unwrap());
        let p = proceed(m.submit(&o, access).unwrap());
        stored(p.settle(&o, Response::Lost).unwrap())
    }
    pub fn decide(&self, point: &serde_json::Value) -> Option<&'static str> {
        let [step, lease, owner, binding, grant, outcome, attempt] = point.as_array()?.as_slice()
        else {
            return None;
        };
        let start = match attempt.as_u64()? {
            1 => Delivery::new(NOW).ok()?,
            8 => Delivery::decode(
                &serde_json::to_vec(&json!({"status":"pending","attempts":7,
                "nextAttemptAt":NOW,"lastError":"transient"}))
                .ok()?,
            )
            .ok()?,
            _ => return None,
        };
        let take = Lease::take(&self.row(&start, NOW)).ok()??;
        let claimed = take.state().clone();
        let pristine = self.row(&claimed, NOW);
        let other;
        let mut current = match lease.as_str()? {
            "current" => self.row(&claimed, NOW + 1),
            "expires" => self.row(&claimed, NOW + LEASE_MS),
            "none" => self.row(&start, NOW + 1),
            "successor" => {
                let t = NOW + LEASE_MS;
                other = Lease::take(&self.row(&claimed, t)).ok()??;
                self.row(other.state(), t)
            }
            _ => return None,
        };
        if !owner.as_bool()? {
            current.writer = &self.moved;
            current.header = self.moved.expected()
        }
        if !binding.as_bool()? {
            current.record.bytes = &self.changed;
        }
        let original = Authority::Allowed(&self.active);
        let access = match grant.as_str()? {
            "original" => original,
            "ended" => Authority::Allowed(&self.off),
            "restored" => Authority::Allowed(&self.successor),
            "unknown" => Authority::Unavailable,
            _ => return None,
        };
        let reply = match outcome.as_str()? {
            "exact" => http(200, ACK),
            "partial" => http(200, PARTIAL),
            "lost" => Response::Lost,
            "permanent" => http(403, b"{}"),
            "pressure" => http(429, b"{}"),
            _ => return None,
        };
        Some(match step.as_str()? {
            "mint" => label(take.token(&current, access).ok()?),
            "submit" => label(
                proceed(take.token(&pristine, original).ok()?)
                    .submit(&current, access)
                    .ok()?,
            ),
            "settle" => {
                let m = proceed(take.token(&pristine, original).ok()?);
                let p = proceed(m.submit(&pristine, original).ok()?);
                label(p.settle(&current, reply).ok()?)
            }
            _ => return None,
        })
    }
}
