//! The `run` command: rows in, one line of counts per group of them out. Rows are sorted by place,
//! then worked in groups; each group's tiles and blocks are fetched together (many requests at
//! once, cached on disk for later groups, batches and runs), and counted on all processors.

use crate::count::{count, plan, Counts, Plan, Rules, ANGLES, DIRECTIONS};
use crate::fetch::Store;
use crate::grid::{BlockId, TileId};
use rayon::prelude::*;
use serde::Deserialize;
use std::collections::HashSet;

/// Rows worked together: blocks of a group are held in memory, packed.
const GROUP: usize = 400;

#[derive(Deserialize)]
pub struct Payload {
    /// `[id, lat, lng]`
    pub rows: Vec<(i64, f64, f64)>,
    /// Metres around a location that the classes are counted in, and the canopy.
    pub land: f64,
    pub trees: f64,
    /// Canopy heights that count as trees, and as low vegetation.
    #[serde(rename = "treeHeight")]
    pub tree_height: f64,
    #[serde(rename = "lowHeight")]
    pub low_height: f64,
    /// How far sight lines are traced over the canopy, metres.
    pub reach: f64,
}

fn counts_json(c: &Counts) -> serde_json::Value {
    let canopy = c.canopy.as_ref().map(|k| {
        let mut v = vec![k.pixels as u64, k.low as u64, k.trees as u64, k.metres];
        for look in &k.looks {
            v.extend(look.iter().map(|&share| share as u64));
        }
        debug_assert_eq!(v.len(), 4 + ANGLES.len() * DIRECTIONS);
        v
    });
    serde_json::json!([c.id, c.classes, canopy])
}

/// Works the rows, calling `emit` with each line to print.
pub fn run(payload: &Payload, store: &Store, mut emit: impl FnMut(String)) {
    let rules = Rules { tree: payload.tree_height, low: payload.low_height };

    let mut failed: Vec<i64> = Vec::new();
    let mut plans: Vec<Plan> = Vec::new();
    for &(id, lat, lng) in &payload.rows {
        if lat.is_finite() && lng.is_finite() && lat.abs() <= 85.0 {
            plans.push(plan(id, lat, lng, payload.land, payload.trees, payload.reach));
        } else {
            failed.push(id);
        }
    }
    // Neighbours one after another, in strips of about 10 km, so that a group's blocks are few.
    plans.sort_by_key(|p| ((p.centre.1 / 16384.0) as i64, (p.centre.0 / 512.0) as i64));

    if !failed.is_empty() {
        emit(serde_json::json!({ "f": failed }).to_string());
    }
    for group in plans.chunks(GROUP) {
        let tiles: HashSet<TileId> = group.iter().flat_map(|p| p.classes.iter().chain(&p.canopy)).map(|p| p.block.tile).collect();
        let tiles: Vec<TileId> = tiles.into_iter().collect();
        let began = std::time::Instant::now();
        let headers = store.headers(&tiles);
        let headed = began.elapsed();
        let ids: HashSet<BlockId> = group.iter().flat_map(|p| p.classes.iter().chain(&p.canopy)).map(|p| p.block).collect();
        let ids: Vec<BlockId> = ids.into_iter().collect();
        let blocks = store.blocks(&ids, &headers);
        eprintln!(
            "group of {}: {} headers in {:.1} s, {} blocks in {:.1} s",
            group.len(),
            tiles.len(),
            headed.as_secs_f64(),
            ids.len(),
            (began.elapsed() - headed).as_secs_f64()
        );

        let done: Vec<Result<Counts, (i64, String)>> =
            group.par_iter().map(|p| count(p, &blocks, rules).map_err(|e| (p.id, e))).collect();
        let (mut rows, mut failures) = (Vec::new(), Vec::new());
        for result in &done {
            match result {
                Ok(c) => rows.push(counts_json(c)),
                Err((id, why)) => {
                    eprintln!("location {id}: {why}");
                    failures.push(*id);
                }
            }
        }
        if !rows.is_empty() {
            emit(serde_json::json!({ "r": rows }).to_string());
        }
        if !failures.is_empty() {
            emit(serde_json::json!({ "f": failures }).to_string());
        }
    }
}
