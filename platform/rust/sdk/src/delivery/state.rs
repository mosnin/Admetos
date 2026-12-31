//! Durable, bounded, single-event delivery state.
use super::*;
use crate::wire::natural;

/// Persist pending and dead rows. Sent rows may be deleted on acknowledgement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    /// Due time is either the retry time or the current lease expiry.
    Pending,
    /// No further processing is allowed.
    Sent,
    /// Requires an explicit owner decision.
    Dead,
}
/// The native subset of the platform delivery format. Error text is a closed
/// vocabulary and never includes credentials, headers, replies or event bodies.
/// Decode only from trusted storage, alongside the exact immutable event.
#[derive(Clone, Eq, PartialEq)]
pub struct Delivery {
    status: Status,
    attempts: u8,
    next: u64,
    claim: Option<String>,
    sent: Option<u64>,
    dead: Option<u64>,
    redriven: Option<u64>,
    error: Option<&'static str>,
}
fn plus(time: u64, delay: u64) -> Result<u64, InvalidMessage> {
    time.checked_add(delay)
        .filter(|&v| v <= MAX_INTEGER)
        .ok_or(InvalidMessage)
}
fn optional(v: &Value, key: &str) -> Option<Option<u64>> {
    match v.get(key) {
        None => Some(None),
        Some(t) => Some(Some(natural(t)?)),
    }
}
impl Delivery {
    /// Start due immediately in the same transaction that records the event.
    pub fn new(now: u64) -> Result<Self, InvalidMessage> {
        Ok(Self {
            status: Status::Pending,
            attempts: 0,
            next: plus(now, 0)?,
            claim: None,
            sent: None,
            dead: None,
            redriven: None,
            error: None,
        })
    }
    /// Restore this native worker's durable state. Unknown or inconsistent
    /// values halt the row, never replace them with a new one.
    pub fn decode(bytes: &[u8]) -> Result<Self, InvalidMessage> {
        if bytes.len() > 1024 {
            return Err(InvalidMessage);
        }
        Self::read(&parse(bytes)?).ok_or(InvalidMessage)
    }
    fn read(v: &Value) -> Option<Self> {
        if !exact(
            v,
            &[
                "status",
                "attempts",
                "nextAttemptAt",
                "claimId",
                "lastError",
                "sentAt",
                "deadAt",
                "redrivenAt",
            ],
        ) {
            return None;
        }
        let attempts = u8::try_from(natural(&v["attempts"])?).ok()?;
        let next = natural(&v["nextAttemptAt"])?;
        let sent = optional(v, "sentAt")?;
        let dead = optional(v, "deadAt")?;
        let redriven = optional(v, "redrivenAt")?;
        if attempts > MAX_ATTEMPTS
            || redriven.is_some_and(|t| {
                t > next || dead.is_some_and(|d| d < t) || sent.is_some_and(|s| s < t)
            })
        {
            return None;
        }
        let claim = match v.get("claimId") {
            None => None,
            Some(s) if uuid_v4(s.as_str()?) && next >= LEASE_MS => Some(s.as_str()?.to_owned()),
            _ => return None,
        };
        let error = match v.get("lastError") {
            None => None,
            Some(code) => Some(
                *[
                    "unavailable",
                    "refused",
                    "transient",
                    "invalid_token_response",
                    "missing_acknowledgement",
                    "grant_changed",
                    "access_unavailable",
                    "retry",
                    "dead",
                ]
                .iter()
                .find(|s| code.as_str() == Some(**s))?,
            ),
        };
        let status = match v["status"].as_str()? {
            "pending"
                if attempts < MAX_ATTEMPTS
                    && sent.is_none()
                    && dead.is_none()
                    && (attempts == 0 || error.is_some())
                    && (attempts > 0 || redriven.is_some() || error.is_none()) =>
            {
                Status::Pending
            }
            "sent"
                if attempts > 0
                    && sent.is_some()
                    && dead.is_none()
                    && error.is_none()
                    && claim.is_none() =>
            {
                Status::Sent
            }
            "dead"
                if attempts > 0
                    && dead.is_some()
                    && sent.is_none()
                    && error.is_some()
                    && claim.is_none() =>
            {
                Status::Dead
            }
            _ => return None,
        };
        Some(Self {
            status,
            attempts,
            next,
            claim,
            sent,
            dead,
            redriven,
            error,
        })
    }
    /// Exact storage document. The claim id is private worker state.
    pub fn to_json(&self) -> Value {
        let status = match self.status {
            Status::Dead => "dead",
            Status::Sent => "sent",
            Status::Pending => "pending",
        };
        let mut v = json!({"status":status,"attempts":self.attempts,"nextAttemptAt":self.next});
        if let Some(id) = &self.claim {
            v["claimId"] = json!(id)
        }
        if let Some(reason) = self.error {
            v["lastError"] = json!(reason)
        }
        for (name, value) in [
            ("deadAt", self.dead),
            ("sentAt", self.sent),
            ("redrivenAt", self.redriven),
        ] {
            if let Some(t) = value {
                v[name] = json!(t)
            }
        }
        v
    }
    /// Current durable phase.
    pub const fn status(&self) -> Status {
        self.status
    }
    /// Failed or completed attempts since the last explicit redrive.
    pub const fn attempts(&self) -> u8 {
        self.attempts
    }
    /// Next due time, for the pending index only.
    pub const fn next_attempt_at(&self) -> u64 {
        self.next
    }
    /// True when an independent new claim may be attempted.
    pub const fn due(&self, now: u64) -> bool {
        matches!(self.status, Status::Pending) && now >= self.next && now <= MAX_INTEGER
    }
    /// Safe machine reason. Never log a remote payload as a failure.
    pub const fn reason(&self) -> Option<&'static str> {
        self.error
    }
    /// Time of failure for authorized operator views.
    pub const fn dead_at(&self) -> Option<u64> {
        self.dead
    }
    /// Time of the last administrative redrive.
    pub const fn redriven_at(&self) -> Option<u64> {
        self.redriven
    }

    pub(super) fn claim(&self, now: u64) -> Result<Self, InvalidMessage> {
        let id = nonce_hex()?;
        let uuid = format!(
            "{}-{}-{}-{}-{}",
            &id[..8],
            &id[8..12],
            &id[12..16],
            &id[16..20],
            &id[20..]
        );
        Ok(Self {
            next: plus(now, LEASE_MS)?,
            claim: Some(uuid),
            ..self.clone()
        })
    }
    pub(super) fn settle(mut self, now: u64, outcome: Outcome) -> Result<Self, InvalidMessage> {
        self.attempts += 1;
        self.claim = None;
        match outcome {
            Outcome::Sent => {
                self.status = Status::Sent;
                self.sent = Some(now);
                self.error = None;
            }
            Outcome::Retry(reason, delay) if self.attempts < MAX_ATTEMPTS => {
                self.next = plus(now, retry_delay_ms(self.attempts).max(delay))?;
                self.error = Some(reason);
            }
            Outcome::Dead(reason) | Outcome::Retry(reason, _) => {
                self.status = Status::Dead;
                self.dead = Some(now);
                self.error = Some(reason);
            }
        }
        Ok(self)
    }
    /// Only after operator authorization for the exact workspace and event.
    /// Keep the original event and immutable binding. A new grant cannot
    /// release an old event. The next worker must recheck every condition.
    pub fn redrive(&self, now: u64) -> Result<Option<Self>, InvalidMessage> {
        if now > MAX_INTEGER || self.dead.is_some_and(|t| now < t) {
            return Err(InvalidMessage);
        }
        if self.status != Status::Dead {
            return Ok(None);
        }
        Ok(Some(Self {
            redriven: Some(now),
            error: self.error,
            ..Self::new(now)?
        }))
    }
}
