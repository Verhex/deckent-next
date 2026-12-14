use super::{
    code,
    service::{count, identity},
    Cache, ServiceError,
};
use serde_json::{json, Value};
use tauri::{AppHandle, State};

fn invalid() -> String {
    code(ServiceError::InvalidAnswer)
}

fn project(run: &Value, scope: &str, id: &str) -> Option<Value> {
    if run["schemaVersion"] != 3 || run["runId"] != id || run["scopeId"] != scope {
        return None;
    }
    let state = &run["state"];
    let phase = match state["kind"].as_str()? {
        "terminal" => match state["outcome"].as_str()? {
            v @ ("completed" | "incomplete" | "failed" | "cancelled") => v,
            _ => return None,
        },
        v @ ("running" | "parked") => v,
        _ => return None,
    };
    // A malformed optional diagnostic must not hide a validated run. Environment
    // parks carry a requirement id here, never a diagnostic for the renderer.
    let failure = if phase == "parked" && state["reason"] == "progression-failed" {
        identity(&state["failureCode"]).filter(|code| {
            code.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
        })
    } else {
        None
    };
    let tasks=run["tasks"].as_array()?.iter().map(|task|{
        let phase=match task["phase"].as_str()? {
            v @ ("pending"|"active"|"evaluating"|"accepted"|"failed"|"cancelled"|"reconciling"|"skipped"|"awaiting-decision")=>v,
            _=>return None
        };
        Some(json!({"id":identity(&task["id"])?,"title":task["taskBrief"]["title"].as_str(),
            "kind":identity(&task["kind"])?,"phase":phase,"unknown":task["unresolvedEffects"].as_bool()?}))
    }).collect::<Option<Vec<_>>>()?;
    Some(
        json!({"id":id,"phase":phase,"revision":count(&run["revision"])?,"tasks":tasks,
        "cancelling":run["cancellationRequested"].as_bool()?,"reason":state["reason"].as_str(),"failureCode":failure}),
    )
}

#[tauri::command(async)]
pub(crate) fn run_view(
    app: AppHandle,
    cache: State<'_, Cache>,
    scope_id: String,
    run_id: String,
) -> Result<Value, String> {
    let location = cache.get(&app, false)?;
    let result = cache.read(
        &app,
        &location,
        "inspectRun",
        json!({"schemaVersion":1,"scopeId":scope_id,"runId":run_id}),
    )?;
    let mut view = project(&result["run"], &scope_id, &run_id).ok_or_else(invalid)?;
    if let Some(d) = result.get("progression") {
        if d["scopeId"] != scope_id || d["runId"] != run_id || d["revision"] != view["revision"] {
            return Err(invalid());
        }
        let state = match d["state"].as_str() {
            Some(v @ ("eligible" | "blocked" | "maintenance-only" | "unknown")) => v,
            _ => return Err(invalid()),
        };
        let reason = identity(&d["reason"]).ok_or_else(invalid)?;
        view["progression"] = json!({"state":state,"reason":reason,
            "observedAt":count(&d["observedAtMs"]).ok_or_else(invalid)?});
    }
    Ok(view)
}

#[tauri::command(async)]
pub(crate) fn workers(
    after: Option<String>,
    app: AppHandle,
    cache: State<'_, Cache>,
    scope_id: String,
) -> Result<Value, String> {
    let location = cache.get(&app, false)?;
    let result = cache.read(
        &app,
        &location,
        "inspectWorkers",
        json!({"schemaVersion":1,"scopeId":scope_id,"source":"current","after":after}),
    )?;
    if result["schemaVersion"] != 1 || result["scopeId"] != scope_id {
        return Err(invalid());
    }
    let source = &result["sources"][0];
    if source["status"] == "denied" {
        return Err("POLICY_DENIED".into());
    }
    if source["id"] != "current" || source["status"] != "available" {
        return Err(invalid());
    }
    let mut rows = vec![];
    let mut previous = after.as_deref();
    for w in source["workers"].as_array().ok_or_else(invalid)? {
        let key = &w["identity"];
        let id = identity(&key["attemptId"]).ok_or_else(invalid)?;
        if previous.is_some_and(|prev| prev >= id) {
            return Err(invalid());
        }
        previous = Some(id);
        if key["scopeId"] != scope_id || key["taskId"] != w["taskId"] {
            return Err(invalid());
        }
        let process =
            if w["custody"] == "released" || w.get("terminal").is_some_and(|v| v.is_object()) {
                "finished"
            } else {
                match w["process"].as_str() {
                    Some(v @ ("running" | "paused" | "created")) => v,
                    Some("exited") => "finished",
                    Some("missing" | "absent-unverified") => "lost",
                    _ => "unknown",
                }
            };
        rows.push(json!({"run":identity(&key["runId"]).ok_or_else(invalid)?,
            "task":identity(&key["taskId"]).ok_or_else(invalid)?,"id":identity(&key["attemptId"]).ok_or_else(invalid)?,
            "process":process,"age":count(&w["files"]["heartbeat"]["ageMs"])}));
    }
    let next = cursor(source, previous, rows.is_empty())?;
    if source["truncated"] != next.is_some() {
        return Err(invalid());
    }
    Ok(
        json!({"rows":rows,"partial":next.is_some(),"after":next,"at":count(&result["observedAt"]).ok_or_else(invalid)?}),
    )
}

fn cursor<'a>(page: &'a Value, last: Option<&str>, empty: bool) -> Result<Option<&'a str>, String> {
    match page.get("nextAfter") {
        Some(Value::Null) => Ok(None),
        Some(value) if !empty && last.is_some() && identity(value) == last => Ok(identity(value)),
        _ => Err(invalid()),
    }
}

#[tauri::command(async)]
pub(crate) fn inventory(
    app: AppHandle,
    cache: State<'_, Cache>,
    scope_id: String,
    after: Option<String>,
) -> Result<Value, String> {
    let location = cache.get(&app, false)?;
    let result = cache.read(
        &app,
        &location,
        "inspectInventory",
        json!({"schemaVersion":1,"scopeId":scope_id,"after":after}),
    )?;
    if result["schemaVersion"] != 1 {
        return Err(invalid());
    }
    let page = &result["page"];
    let mut previous = after.as_deref();
    let mut rows = vec![];
    for row in page["entries"].as_array().ok_or_else(invalid)? {
        let key = &row["identity"];
        let id = identity(&key["attemptId"]).ok_or_else(invalid)?;
        if key["scopeId"] != scope_id
            || previous.is_some_and(|p| p >= id)
            || !matches!(
                row["launch"].as_str(),
                Some("pending" | "granted" | "prevented-before-launch")
            )
        {
            return Err(invalid());
        }
        previous = Some(id);
        let ended = match row.get("terminal") {
            Some(Value::Null) => false,
            Some(Value::Object(_)) => true,
            _ => return Err(invalid()),
        };
        rows.push(json!({"run":identity(&key["runId"]).ok_or_else(invalid)?,"task":identity(&key["taskId"]).ok_or_else(invalid)?,
            "id":id,"generation":count(&key["generation"]).filter(|v|*v>0).ok_or_else(invalid)?,
            "layout":identity(&key["layoutRevision"]).ok_or_else(invalid)?,"ended":ended,"launch":row["launch"]}));
    }
    Ok(json!({"rows":rows,"after":cursor(page,previous,rows.is_empty())?}))
}

#[test]
fn check_run_projection() {
    let mut run = json!({"schemaVersion":3,"scopeId":"s","runId":"r","revision":0,
        "state":{"kind":"parked","reason":"progression-failed","failureCode":"WORKER_MODEL_NOT_ACTIVE","note":"private"},
        "cancellationRequested":false,"tasks":[]});
    let view = project(&run, "s", "r").unwrap();
    assert_eq!(view["failureCode"], "WORKER_MODEL_NOT_ACTIVE");
    assert!(!view.to_string().contains("private"));
    assert!(project(&run, "other", "r").is_none());
    run["state"]["reason"] = json!("environment-not-ready");
    assert!(project(&run, "s", "r").unwrap()["failureCode"].is_null());
    run["state"]["reason"] = json!("progression-failed");
    for invalid in [json!("not a code"), json!(""), json!("A".repeat(257)), json!(42), Value::Null] {
        run["state"]["failureCode"] = invalid;
        let view = project(&run, "s", "r").unwrap();
        assert!(view["failureCode"].is_null());
        assert_eq!(view["reason"], "progression-failed");
        assert_eq!(view["phase"], "parked");
    }
    assert!(project(&run, "s", "other").is_none());
    run["state"] = json!({"kind":"running","failureCode":"POLICY_DENIED"});
    assert!(project(&run, "s", "r").unwrap()["failureCode"].is_null());
    run["state"]["kind"] = json!("invalid");
    assert!(project(&run, "s", "r").is_none());
}
