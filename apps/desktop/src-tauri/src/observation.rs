//! Optional, revision-bound inspection evidence. Never merge a partial observation into another attempt.
use crate::service::{count, identity, strict};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub(super) fn stop(value: &Value) -> Option<&str> {
    match value.as_str()? {
        v @ ("read-call-unanswered"
        | "item-error"
        | "inactivity"
        | "deadline"
        | "cancelled"
        | "seal-refused"
        | "unknown") => Some(v),
        _ => Some("unknown"),
    }
}

pub(super) fn attempt(key: &Value, scope: &str) -> Option<Value> {
    strict(
        key,
        &[
            "scopeId",
            "runId",
            "taskId",
            "attemptId",
            "layoutRevision",
            "generation",
        ],
    )?;
    if identity(&key["scopeId"])? != scope {
        return None;
    }
    Some(
        json!({"id":identity(&key["attemptId"])?,"run":identity(&key["runId"])?,
        "task":identity(&key["taskId"])?,"layout":identity(&key["layoutRevision"])?,
        "generation":count(&key["generation"]).filter(|n| *n > 0)?}),
    )
}

fn delivery(d: &Value) -> Option<()> {
    if d.is_null() {
        return Some(());
    }
    strict(
        d,
        &[
            "state",
            "attempts",
            "claimUntil",
            "nextEligibleAt",
            "lastOutcome",
        ],
    )?;
    let state = d["state"].as_str()?;
    let last = &d["lastOutcome"];
    if !matches!(
        state,
        "claimed" | "queued" | "terminal" | "prevented" | "exhausted"
    ) || count(&d["attempts"])? == 0
        || !last.is_null()
            && !matches!(
                last.as_str()?,
                "terminal" | "prevented" | "unresolved" | "unavailable" | "denied"
            )
        || (state == "terminal") != (last == "terminal")
        || (state == "prevented") != (last == "prevented")
    {
        return None;
    }
    for (key, required) in [("claimUntil", "claimed"), ("nextEligibleAt", "queued")] {
        if state == required {
            count(&d[key])?;
        } else if !d[key].is_null() {
            return None;
        }
    }
    Some(())
}

pub(super) fn observation(value: &Value, run: &Value) -> Option<Value> {
    strict(
        value,
        &[
            "schemaVersion",
            "scopeId",
            "runId",
            "revision",
            "observedAt",
            "stopReason",
            "attempts",
        ],
    )?;
    let scope = identity(&run["scopeId"])?;
    if value["schemaVersion"] != 1
        || value["scopeId"] != scope
        || value["runId"] != run["runId"]
        || value["revision"] != run["revision"]
    {
        return None;
    }
    let mut tasks = HashMap::new();
    for task in run["tasks"].as_array()? {
        if tasks
            .insert(identity(&task["id"])?, &task["resultBrief"]["attemptId"])
            .is_some()
        {
            return None;
        }
    }
    let mut rows = vec![];
    let mut seen = HashSet::new();
    let mut current = HashSet::new();
    for row in value["attempts"].as_array()? {
        strict(
            row,
            &[
                "identity",
                "current",
                "reservedAtMs",
                "slot",
                "delivery",
                "stopReason",
                "terminalRecorded",
                "prevented",
                "grantedAtMs",
                "warnAfterMs",
                "receivedAt",
                "freshness",
                "silent",
            ],
        )?;
        let key = &row["identity"];
        let mut projected = attempt(key, scope)?;
        let task = key["taskId"].as_str()?;
        let bound = *tasks.get(task)?;
        let active = row["current"].as_bool()?;
        if key["runId"] != run["runId"]
            || key["layoutRevision"] != run["layoutRevision"]
            || !seen.insert(key["attemptId"].as_str()?)
            || (active && !current.insert(task))
            || (!bound.is_null() && (bound == &key["attemptId"]) != active)
            || !matches!(row["slot"].as_str()?, "held" | "released" | "unknown")
            || !matches!(
                row["freshness"].as_str()?,
                "fresh" | "stale" | "future" | "unknown"
            )
            || !(row["silent"].is_boolean() || row["silent"].is_null())
            || (row["silent"].is_boolean() && row["freshness"] != "fresh")
            || (!row["delivery"].is_null() && run["cancellationRequested"] != true)
        {
            return None;
        }
        for key in ["reservedAtMs", "grantedAtMs", "warnAfterMs", "receivedAt"] {
            if !row[key].is_null() {
                count(&row[key])?;
            }
        }
        delivery(&row["delivery"])?;
        projected["stopReason"] = json!(stop(&row["stopReason"])?);
        projected["ended"] = json!(row["terminalRecorded"].as_bool()?);
        projected["prevented"] = json!(row["prevented"].as_bool()?);
        for key in [
            "current",
            "slot",
            "delivery",
            "freshness",
            "silent",
            "warnAfterMs",
            "grantedAtMs",
            "receivedAt",
        ] {
            projected[key] = row[key].clone();
        }
        rows.push(projected);
    }
    Some(
        json!({"at":count(&value["observedAt"])?,"stopReason":stop(&value["stopReason"])?,"rows":rows}),
    )
}
