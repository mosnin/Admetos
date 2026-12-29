//! Incoming negative facts. Key withdrawal is issuer-wide. Installation,
//! membership and agent effects are workspace-local. Only the separate
//! private control plane can create a new grant or admit a new credential.
use super::*;
use admetos_sdk::{
    installation::Status,
    webhooks::{Change, Delivery, Reason, Receiver},
};
use serde_json::json;

fn hold(
    db: &Connection,
    s: &Snapshot,
    kind: &str,
    id: &str,
    version: Option<u64>,
    status: &str,
    now_ms: u64,
) -> Outcome<()> {
    // Existing terminals stay terminal. A removal wins an equal-version
    // conflict with a role event. Preserve tombstones for absent actors too.
    let previous: Option<(u64, String, u64)> = db
        .query_row(
            "SELECT membership,status,valid_from FROM actors WHERE org=?1 AND kind=?2 AND actor=?3",
            params![s.workspace(), kind, id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let (marked, old, cut) = previous.unwrap_or_default();
    if old == "terminal" || (status != "terminal" && version.is_some_and(|n| n < marked)) {
        return Ok(());
    }
    let next = version.unwrap_or(marked).max(marked);
    let status = if old == "absent" && next == marked && status == "review" {
        "absent"
    } else {
        status
    };
    db.execute(
        "INSERT INTO actors VALUES(?1,?2,?3,?4,?5,'',X'5b5d',?6,?7)
        ON CONFLICT(org,kind,actor) DO UPDATE SET membership=excluded.membership,
        role='',teams=excluded.teams,status=excluded.status,valid_from=excluded.valid_from",
        params![
            s.workspace(),
            kind,
            id,
            s.grant().id(),
            next,
            status,
            (now_ms / 1000 + 1).max(cut)
        ],
    )?;
    Ok(())
}

fn close(
    db: &Connection,
    s: &Snapshot,
    terminal: bool,
    generation: Option<u64>,
    now: u64,
) -> Outcome<()> {
    if s.status() == Status::Deleted
        || (!terminal && s.status() == Status::Removed && generation <= s.generation())
    {
        return Ok(());
    }
    let mut value = s.to_json();
    if now > MAX_INTEGER - Snapshot::MAX_AGE || s.grant().revision() >= MAX_INTEGER {
        return Err(Error::Unavailable);
    }
    value["observedAt"] = json!(now);
    value["expiresAt"] = json!(now + Snapshot::MAX_AGE);
    let next = &mut value["installation"];
    next["status"] = if terminal {
        json!("deleted")
    } else {
        json!("removed")
    };
    next["grant"]["revision"] = json!(s.grant().revision() + 1);
    if let Some(n) = generation {
        next["accountsGeneration"] = json!(n);
    }
    pin_owner(db, &Snapshot::decode(&serde_json::to_vec(&value)?)?, now)
}

impl Store {
    /// Called only by the endpoint with its privately bound receiver.
    /// Do not acknowledge before commit. On any failure keep the affected
    /// endpoint on hold until a trusted reconciliation completes.
    pub(crate) fn receive(
        &mut self,
        receiver: &Receiver,
        d: &Delivery<'_>,
        clock: Clock<'_>,
    ) -> Outcome<()> {
        let start = clock()?;
        let notice = receiver.verify(d, start / 1000)?;
        let tx = file::begin(&mut self.db, &self.pin, None)?;
        let org = notice.workspace();
        // Keep processing authenticated denials even if positive access is on hold.
        let s = snapshot(&tx, org)?.ok_or(Error::Denied)?;
        let now = clock()?;
        if now < start || now > MAX_INTEGER {
            return Err(Error::Denied);
        }
        let change = notice.change(&s, now / 1000)?;
        let prior:Option<String>=tx.query_row(
            "SELECT reference FROM changes WHERE org=?1 AND subscription=?2 AND lifetime=?3 AND event=?4",
            params![org,notice.subscription(),s.grant().id(),notice.event_id()],|r|r.get(0)).optional()?;
        let mut update = None;
        if let Some(known) = prior {
            if known != notice.body_reference() {
                tx.execute(
                    "INSERT INTO review_required VALUES(?1) ON CONFLICT DO NOTHING",
                    [org],
                )?;
                tx.commit()?;
                return Err(Error::Conflict);
            }
        } else {
            match change {
                Change::Superseded | Change::OtherApplication => (),
                Change::InstallationRemoved { generation } => {
                    close(&tx, &s, false, *generation, now)?
                }
                Change::OrganizationDeleted => close(&tx, &s, true, None, now)?,
                Change::SigningKeyRetired { key_id } => {
                    withdraw(&tx, "key", key_id)?;
                    update = Some(keys::View::retire(&tx, key_id)?);
                }
                Change::AgentRevoked { agent_id } => {
                    hold(&tx, &s, "agent", agent_id, None, "terminal", now)?
                }
                Change::Person {
                    user_id,
                    version,
                    reason,
                } => {
                    let status = match reason {
                        Reason::Erased => "terminal",
                        Reason::Removed => "absent",
                        Reason::RoleChanged | Reason::TeamsChanged => "review",
                    };
                    hold(&tx, &s, "person", user_id, *version, status, now)?;
                }
                _ => return Err(Error::Denied),
            }
            tx.execute(
                "INSERT INTO changes VALUES(?1,?2,?3,?4,?5)",
                params![
                    org,
                    notice.subscription(),
                    s.grant().id(),
                    notice.event_id(),
                    notice.body_reference()
                ],
            )?;
        }
        let end = clock()?;
        if end < now {
            return Err(Error::Denied);
        }
        notice.change(&s, end / 1000)?;
        tx.commit()?;
        if let Some((view, result)) = update {
            self.verifier = view;
            result?;
        }
        Ok(())
    }
}
