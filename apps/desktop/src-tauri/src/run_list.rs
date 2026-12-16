//! The page is the entire projection. Do not accept extra fields in an opaque cursor or row.
use super::{
    code,
    service::{count, hex, identity, strict},
    Cache, ServiceError,
};
use serde_json::{json, Value};
use std::collections::HashSet;
use tauri::{AppHandle, State};

fn cursor(value: &Value, scope: &str, filter: &str) -> Option<()> {
    if value.is_null() {
        return Some(());
    }
    strict(
        value,
        &["scopeId", "filter", "section", "runId", "openSet", "tag"],
    )?;
    identity(&value["runId"])?;
    hex(&value["openSet"], 64, 64)?;
    hex(&value["tag"], 64, 64)?;
    (value["scopeId"] == scope
        && value["filter"] == filter
        && matches!(value["section"].as_str()?, "open" | "terminal"))
    .then_some(())
}

fn page(result: &Value, scope: &str, filter: &str, limit: u64, after: &Value) -> Option<()> {
    strict(
        result,
        &[
            "schemaVersion",
            "scopeId",
            "filter",
            "workers",
            "unreadable",
            "runs",
            "total",
            "truncated",
            "nextAfter",
        ],
    )?;
    if result["schemaVersion"] != 1
        || result["scopeId"] != scope
        || result["filter"] != filter
        || !matches!(
            result["workers"].as_str()?,
            "complete" | "truncated" | "unavailable"
        )
    {
        return None;
    }
    for n in strict(&result["unreadable"], &["runs", "approvals", "dispatches"])?.values() {
        count(n)?;
    }
    let total = count(&result["total"])?;
    let rows = result["runs"].as_array()?;
    let size = rows.len() as u64;
    let next = &result["nextAfter"];
    cursor(next, scope, filter)?;
    if size > limit
        || size > total
        || result["truncated"].as_bool()? == next.is_null()
        || (!next.is_null()
            && (size != limit || size == total || next["runId"] != rows.last()?["runId"]))
    {
        return None;
    }
    let mut seen = HashSet::new();
    for row in rows {
        strict(
            row,
            &[
                "runId",
                "revision",
                "state",
                "blocker",
                "unresolvedEffects",
                "attention",
            ],
        )?;
        count(&row["revision"])?;
        row["unresolvedEffects"].as_bool()?;
        let attention = row["attention"].as_bool()?;
        if !seen.insert(identity(&row["runId"])?)
            || row["runId"] == after["runId"]
            || (filter == "attention" && !attention)
            || !matches!(
                row["state"].as_str()?,
                "progressing"
                    | "waiting"
                    | "blocked"
                    | "accepted"
                    | "failed"
                    | "cancelled"
                    | "parked"
                    | "incomplete"
                    | "unknown"
            )
        {
            return None;
        }
        if !row["blocker"].is_null()
            && !matches!(
                row["blocker"].as_str()?,
                "parked"
                    | "awaiting-decision"
                    | "none"
                    | "waiting-resource-slot"
                    | "waiting-pool-slot"
                    | "waiting-execution-slot"
                    | "pool-held"
                    | "waiting-dependency"
                    | "waiting-scope-conflict"
                    | "awaiting-approval"
                    | "worker-running"
                    | "worker-silent"
                    | "worker-stale-heartbeat"
                    | "worker-exited-unevaluated"
                    | "evaluation-not-ready"
                    | "evaluation-unknown"
                    | "unresolved-effect"
                    | "cancellation-pending"
                    | "not-admitted"
                    | "unknown"
            )
        {
            return None;
        }
    }
    Some(())
}

#[tauri::command(async)]
pub(crate) fn run_list(
    app: AppHandle,
    cache: State<'_, Cache>,
    binding: String,
    scope_id: String,
    filter: String,
    limit: u64,
    after: Value,
) -> Result<Value, String> {
    let location = cache.scoped(&app, &binding, &scope_id)?;
    if !matches!(filter.as_str(), "all" | "attention") || identity(&json!(scope_id)).is_none() {
        return Err(code(ServiceError::OperationRefused));
    }
    if limit == 0 || count(&json!(limit)).is_none() {
        return Err("RUN_LIST_LIMIT".into());
    }
    cursor(&after, &scope_id, &filter).ok_or("RUN_LIST_CURSOR_INVALID")?;
    let query =
        json!({"schemaVersion":1,"scopeId":scope_id,"filter":filter,"limit":limit,"after":after});
    let result = cache.read(&app, &location, "listRuns", query)?;
    cache.verify(&location, &binding, &scope_id)?;
    page(&result, &scope_id, &filter, limit, &after)
        .ok_or_else(|| code(ServiceError::InvalidAnswer))?;
    Ok(result)
}

#[cfg(test)]
pub(super) fn check_pages() {
    let cursor_value = json!({"scopeId":"s","filter":"attention","section":"terminal","runId":"r","openSet":"a".repeat(64),"tag":"f".repeat(64)});
    let result = json!({"schemaVersion":1,"scopeId":"s","filter":"attention","workers":"unavailable",
        "unreadable":{"runs":0,"approvals":1,"dispatches":2},"total":3,"truncated":true,"nextAfter":cursor_value,
        "runs":[{"runId":"r","revision":7,"state":"unknown","blocker":null,"unresolvedEffects":true,"attention":true}]});
    let valid = |value: &Value| page(value, "s", "attention", 1, &Value::Null).is_some();
    assert!(valid(&result));
    let mut mixed = result.clone();
    let mut open = result["runs"][0].clone();
    open["runId"] = json!("open");
    open["state"] = json!("blocked");
    mixed["runs"].as_array_mut().unwrap().insert(0, open);
    assert!(page(&mixed, "s", "attention", 2, &Value::Null).is_some());
    assert!(page(&mixed, "s", "attention", 3, &Value::Null).is_none());
    let mut empty = result.clone();
    empty["runs"] = json!([]);
    empty["total"] = json!(1);
    empty["unreadable"]["runs"] = json!(1);
    empty["nextAfter"] = Value::Null;
    assert!(!valid(&empty));
    assert!(page(&result, "s", "attention", 1, &cursor_value).is_none());
    assert!(cursor(&cursor_value, "t", "attention").is_none());
    assert!(cursor(&cursor_value, "s", "all").is_none());
    for (path, bad) in [
        ("/nextAfter/tag", json!("F".repeat(64))),
        ("/nextAfter/openSet", json!("abc")),
        ("/nextAfter/section", json!("other")),
        ("/nextAfter/runId", json!("other")),
        ("/runs/0/state", json!("ok")),
        ("/runs/0/blocker", json!("raw")),
        ("/runs/0/attention", json!(false)),
        ("/runs/0/unresolvedEffects", json!(1)),
        ("/runs/0/revision", json!(9007199254740992_u64)),
        ("/workers", json!("ok")),
        ("/unreadable/runs", json!(-1)),
        ("/truncated", json!(false)),
        ("/total", json!(1)),
        ("/scopeId", json!("other")),
        ("/filter", json!("all")),
    ] {
        let mut value = result.clone();
        *value.pointer_mut(path).unwrap() = bad;
        assert!(!valid(&value), "{path}");
    }
    for path in ["", "/nextAfter", "/runs/0", "/unreadable"] {
        let mut value = result.clone();
        value.pointer_mut(path).unwrap()["extra"] = json!(true);
        assert!(!valid(&value));
    }
    let mut last = result.clone();
    last["nextAfter"] = Value::Null;
    last["truncated"] = json!(false);
    assert!(page(&last, "s", "attention", 2, &Value::Null).is_some());
    last["runs"]
        .as_array_mut()
        .unwrap()
        .push(result["runs"][0].clone());
    assert!(page(&last, "s", "attention", 2, &Value::Null).is_none());
}
