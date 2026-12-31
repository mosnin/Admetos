//! Private accounting for one gate. The caller holds the single lock across
//! every stage change, including release on a failed transition. No I/O,
//! application callbacks, credentials or knowledge of the owner lives here.

use super::{Adoption, Hold, Limits, Usage};
use crate::geometry::{Address, Cell, Geometry, Home, Route, Workspace};
use std::{
    collections::{BTreeMap, btree_map::Entry},
    sync::Arc,
};

type Text = Arc<str>;

/// An accounting token has exactly one stage. It cannot be cloned or
/// manufactured by the transport.
pub(super) struct Debit(Stage);

enum Stage {
    Pending,
    Identified(Text),
    Routed {
        workspace: Text,
        home: Home,
        subject: Option<Text>,
    },
}

pub(super) struct Ledger {
    limits: Limits,
    layout: Geometry,
    total: usize,
    workspaces: BTreeMap<Text, usize>,
    homes: BTreeMap<Home, usize>,
    cells: BTreeMap<Cell, usize>,
    // Empty unless the operator explicitly enabled record accounting.
    records: BTreeMap<(Text, Text), usize>,
    healthy: bool,
}

fn decrease<K: Ord>(map: &mut BTreeMap<K, usize>, key: K) -> bool {
    match map.entry(key) {
        Entry::Occupied(mut held) if *held.get() > 1 => {
            *held.get_mut() -= 1;
            true
        }
        Entry::Occupied(last) if *last.get() == 1 => {
            last.remove();
            true
        }
        _ => false,
    }
}

impl Ledger {
    pub(super) fn new(limits: Limits, layout: Geometry) -> Result<Self, Hold> {
        if limits.total == 0
            || limits.per_workspace == 0
            || limits.per_cell == 0
            || limits.per_record == Some(0)
        {
            return Err(Hold::Invalid);
        }
        Ok(Self {
            limits,
            layout,
            total: 0,
            workspaces: BTreeMap::new(),
            homes: BTreeMap::new(),
            cells: BTreeMap::new(),
            records: BTreeMap::new(),
            healthy: true,
        })
    }

    pub(super) fn check(&self) -> Result<(), Hold> {
        if self.healthy {
            Ok(())
        } else {
            Err(Hold::Unavailable)
        }
    }

    pub(super) fn reserve(&mut self) -> Result<Debit, Hold> {
        if self.total >= self.limits.total {
            return Err(Hold::Total);
        }
        self.total += 1;
        Ok(Debit(Stage::Pending))
    }

    pub(super) fn identify(
        &mut self,
        debit: &mut Debit,
        workspace: Workspace<'_>,
    ) -> Result<(), Hold> {
        if !matches!(debit.0, Stage::Pending) {
            return Err(Hold::Invalid);
        }
        let id = Text::from(workspace.as_str());
        let count = self.workspaces.entry(Arc::clone(&id)).or_default();
        if *count >= self.limits.per_workspace {
            return Err(Hold::Workspace);
        }
        *count += 1;
        debit.0 = Stage::Identified(id);
        Ok(())
    }

    pub(super) fn enter<'a>(
        &mut self,
        debit: &mut Debit,
        address: Address<'a>,
    ) -> Result<Route<'a>, Hold> {
        let Stage::Identified(workspace) = &debit.0 else {
            return Err(Hold::Invalid);
        };
        if workspace.as_ref() != address.workspace().as_str() {
            return Err(Hold::Invalid);
        }
        let route = self.layout.route(address);
        // Do not insert an empty cell when a record is full. A refusal
        // must leave all the routing indices exactly as they were.
        let cell = self.cells.entry(route.cell());
        if matches!(&cell, Entry::Occupied(c) if *c.get() >= self.limits.per_cell) {
            return Err(Hold::Cell);
        }
        let subject = if let Some(limit) = self.limits.per_record {
            let subject = Text::from(address.subject().as_str());
            let key = (Arc::clone(workspace), Arc::clone(&subject));
            let count = self.records.entry(key).or_default();
            if *count >= limit {
                return Err(Hold::Record);
            }
            *count += 1;
            Some(subject)
        } else {
            None
        };
        *cell.or_default() += 1;
        *self.homes.entry(address.home()).or_default() += 1;
        debit.0 = Stage::Routed {
            workspace: Arc::clone(workspace),
            home: address.home(),
            subject,
        };
        Ok(route)
    }

    pub(super) fn release(&mut self, debit: Debit) -> Result<(), Hold> {
        let Some(left) = self.total.checked_sub(1) else {
            self.healthy = false;
            return Err(Hold::Unavailable);
        };
        self.total = left;
        let ok = match debit.0 {
            Stage::Pending => true,
            Stage::Identified(id) => decrease(&mut self.workspaces, id),
            Stage::Routed {
                workspace,
                home,
                subject,
            } => {
                // Regroup may have moved the charge. A permit's original
                // route remains a tracing value only.
                let cell = self.layout.cell(home);
                decrease(&mut self.workspaces, Arc::clone(&workspace))
                    && decrease(&mut self.homes, home)
                    && decrease(&mut self.cells, cell)
                    && match (self.limits.per_record, subject) {
                        (Some(_), Some(s)) => decrease(&mut self.records, (workspace, s)),
                        (None, None) => true,
                        _ => false,
                    }
            }
        };
        self.healthy &= ok;
        self.check()
    }

    pub(super) fn usage(&self) -> Usage {
        Usage {
            revision: self.layout.revision(),
            total: self.total,
            identified: self.workspaces.values().sum(),
            routed: self.homes.values().sum(),
            workspaces: self.workspaces.len(),
            homes: self.homes.len(),
            cells: self.cells.len(),
        }
    }

    pub(super) fn reconfigure(&mut self, expected: u64, next: Geometry) -> Result<(), Hold> {
        if self.total != 0 {
            return Err(Hold::Active);
        }
        if self.layout.revision() != expected || next.revision() <= expected {
            return Err(Hold::Revision);
        }
        self.layout = next;
        Ok(())
    }

    pub(super) fn regroup(&mut self, expected: u64, next: Geometry) -> Result<Adoption, Hold> {
        let revision = next.revision();
        if self.layout.revision() != expected || revision <= expected {
            return Err(Hold::Revision);
        }
        let mut cells = BTreeMap::new();
        let mut regrouped = 0;
        for (&home, &n) in &self.homes {
            let cell = next.cell(home);
            let count = cells.entry(cell).or_insert(0);
            *count += n;
            if *count > self.limits.per_cell {
                return Err(Hold::Cell);
            }
            if cell != self.layout.cell(home) {
                regrouped += n;
            }
        }
        self.layout = next;
        self.cells = cells;
        Ok(Adoption {
            revision,
            active: self.total,
            regrouped,
        })
    }
}
