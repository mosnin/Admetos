//! Validation of retained owner changes. All numbers stay within the
//! JavaScript safe interval. Check subtraction before using it.
use super::*;

pub(super) enum Change<'a> {
    Live(Writer<'a>),
    Split {
        parent: Writer<'a>,
        left: Writer<'a>,
        right: Writer<'a>,
    },
    Join {
        parent: Writer<'a>,
        left: Writer<'a>,
        right: Writer<'a>,
        target: Box<Writer<'a>>,
    },
}

fn units(v: &Value, k: &str) -> Result<u64> {
    natural(&v[k]).ok_or(Unavailable)
}

fn split(v: &Value) -> Result<Change<'_>> {
    let p = Writer::read(&v["parent"])?;
    let l = Writer::read(&v["left"])?;
    let r = Writer::read(&v["right"])?;
    let review = &v["review"];
    let counts = &v["counts"];
    require(
        exact(review, &["reference", "maxRows", "maxSharedRows"])
            && exact(counts, &["parent", "left", "right", "shared"]),
    )?;
    let max = units(review, "maxRows")?;
    let cap = units(review, "maxSharedRows")?;
    let total = units(counts, "parent")?;
    let left = units(counts, "left")?;
    let right = units(counts, "right")?;
    let shared = units(counts, "shared")?;
    require(
        total <= max
            && shared <= cap
            && cap <= max
            && shared <= left.min(right)
            && left <= total
            && right <= total
            && left - shared == total - right,
    )?;
    require(
        l.app == p.app
            && r.app == p.app
            && l.tree == p.tree
            && r.tree == p.tree
            && p.owner != l.owner
            && p.owner != r.owner
            && l.owner != r.owner,
    )?;
    if v["splitVersion"] == 1 {
        require(
            exact(
                v,
                &[
                    "splitVersion",
                    "parent",
                    "left",
                    "right",
                    "review",
                    "counts",
                    "recordedAt",
                ],
            ) && p.range.is_none()
                && l.range.is_none()
                && r.range.is_none()
                && p.prefix.children() == Some([l.prefix, r.prefix]),
        )?;
    } else {
        require(
            v["splitVersion"] == 2
                && exact(
                    v,
                    &[
                        "splitVersion",
                        "parent",
                        "left",
                        "right",
                        "review",
                        "counts",
                        "recordedAt",
                        "cut",
                    ],
                ),
        )?;
        let cut = &v["cut"];
        require(
            exact(cut, &["at", "leftRecords", "rightRecords"])
                && left - shared >= positive(&cut["leftRecords"]).ok_or(Unavailable)?
                && right - shared >= positive(&cut["rightRecords"]).ok_or(Unavailable)?,
        )?;
        let at = boundary(&cut["at"]).map_err(|_| Unavailable)?;
        let span = p.range.unwrap_or(Interval {
            anchor: p.owner,
            lower: None,
            upper: None,
        });
        require(
            l.prefix == p.prefix
                && r.prefix == p.prefix
                && l.range
                    == Some(Interval {
                        upper: Some(at),
                        ..span
                    })
                && r.range
                    == Some(Interval {
                        lower: Some(at),
                        ..span
                    }),
        )?;
    }
    Ok(Change::Split {
        parent: p,
        left: l,
        right: r,
    })
}

fn join(v: &Value) -> Result<Change<'_>> {
    require(
        v["joinVersion"] == 1
            && exact(
                v,
                &[
                    "joinVersion",
                    "pair",
                    "target",
                    "review",
                    "recordedAt",
                    "counts",
                ],
            ),
    )?;
    let pair = &v["pair"];
    let review = &v["review"];
    let counts = &v["counts"];
    require(
        exact(pair, &["parent", "left", "right"])
            && exact(
                review,
                &["reference", "maxRows", "maxSharedRows", "maxBytes"],
            )
            && exact(
                counts,
                &[
                    "left",
                    "right",
                    "target",
                    "shared",
                    "sourceBytes",
                    "sharedBytes",
                    "targetBytes",
                ],
            ),
    )?;
    let max = units(review, "maxRows")?;
    let cap = units(review, "maxSharedRows")?;
    let bytes = units(review, "maxBytes")?;
    let left = units(counts, "left")?;
    let right = units(counts, "right")?;
    let shared = units(counts, "shared")?;
    let target = units(counts, "target")?;
    let source_bytes = units(counts, "sourceBytes")?;
    let shared_bytes = units(counts, "sharedBytes")?;
    let target_bytes = units(counts, "targetBytes")?;
    // Each addend fits in 53 bits.
    require(
        left + right <= max
            && cap <= max / 2
            && shared <= left.min(right).min(cap)
            && target + shared == left + right
            && source_bytes <= bytes
            && target_bytes + shared_bytes == source_bytes
            && shared_bytes >= shared
            && target_bytes >= shared_bytes + (target - shared)
            && (shared == 0) == (shared_bytes == 0)
            && (target == shared) == (target_bytes == shared_bytes),
    )?;
    let p = Writer::read(&pair["parent"])?;
    let l = Writer::read(&pair["left"])?;
    let r = Writer::read(&pair["right"])?;
    let t = Writer::read(&v["target"])?;
    // The inventory walk checks the pair against the actual split that
    // produced each side, including replacements from nested joins.
    require(
        p.app == t.app
            && p.prefix == t.prefix
            && p.range == t.range
            && (t.prefix == Cell::ROOT && t.range.is_none() || t.tree == p.tree)
            && ![p.tree, p.owner, l.owner, r.owner].contains(&t.owner),
    )?;
    Ok(Change::Join {
        parent: p,
        left: l,
        right: r,
        target: Box::new(t),
    })
}

pub(super) fn decode(v: &Value) -> Result<Change<'_>> {
    if v.get("ownerVersion").is_some() {
        return Ok(Change::Live(Writer::read(v)?));
    }
    require(
        v["recordedAt"].as_str().is_some_and(utc)
            && v["review"]["reference"].as_str().is_some_and(operation_key),
    )?;
    if v.get("splitVersion").is_some() {
        split(v)
    } else {
        join(v)
    }
}
