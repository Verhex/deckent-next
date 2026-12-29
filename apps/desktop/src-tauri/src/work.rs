use super::{
    code, observation::{attempt, observation, stop}, operation,
    service::{count, identity},
    Answer, Cache, ServiceError,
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
    let delivery_status = run["deliveryStatus"].as_str().filter(|s| {
        matches!(
            *s,
            "none"
                | "awaiting-delivery"
                | "patch-not-prepared"
                | "delivered"
                | "partial"
                | "unknown"
                | "set-aside"
                | "rolled-back"
                | "not-visible"
                | "reference-only"
        )
    });
    let tasks=run["tasks"].as_array()?.iter().map(|task|{
        let phase=match task["phase"].as_str()? {
            v @ ("pending"|"active"|"evaluating"|"accepted"|"failed"|"cancelled"|"reconciling"|"skipped"|"awaiting-decision")=>v,
            _=>return None
        };
        // D8 F6 (C7): a cancelled task says whether it stopped before launch or exited under the cancel.
        let cancelled=task["cancellation"]["reason"].as_str().filter(|r| matches!(*r,"prevented-before-launch"|"exited-under-cancellation"));
        // D8 F7 (A2 D1-D4, D13): the patch delivery outlook and the worker's own file list, a claim. No result brief: unknown (D12).
        let brief=&task["resultBrief"];
        let delivery=match (brief["deliveryOutlook"].as_str(),brief["setAside"]==true) {
            (Some("awaiting-delivery"),true)=>Some("set-aside"),
            (Some(v @ ("none"|"patch-not-prepared"|"awaiting-delivery")),_)=>Some(v),
            _=>None
        };
        // REVIEW-11 #2 (A2 D5-D6): the Run's delivery receipt, a closed set. It belongs to the Run; it does not prove this patch landed.
        let receipt=brief["runDelivery"]["state"].as_str().filter(|s| matches!(*s,"integrating"|"integrated"|"delivering"|"delivered"
            |"adopting"|"adopted"|"rolling-back"|"rolled-back"));
        let claimed=(brief["report"]["status"]=="reported").then(||brief["report"]["report"]["changedFiles"].as_array()).flatten()
            .map(|files| files.iter().filter_map(Value::as_str).take(100).map(|file| file.chars().take(256).collect::<String>()).collect::<Vec<_>>());
        Some(json!({"id":identity(&task["id"])?,"title":task["taskBrief"]["title"].as_str(),
            "kind":identity(&task["kind"])?,"phase":phase,"unknown":task["unresolvedEffects"].as_bool()?,"cancelled":cancelled,
            "delivery":delivery,"receipt":receipt,"claimedFiles":claimed}))
    }).collect::<Option<Vec<_>>>()?;
    Some(
        json!({"id":id,"phase":phase,"revision":count(&run["revision"])?,"tasks":tasks,"deliveryStatus":delivery_status,
        "commands":operation::commands(run)?,"cancelling":run["cancellationRequested"].as_bool()?,"reason":state["reason"].as_str(),"failureCode":failure}),
    )
}

/// D8 F6 (C3-C9): the person's cancel of one Run at the revision they reviewed. Only the intent is recorded here; the
/// service delivers it to the workers. The answer must name this command and the same Run.
fn cancelled(result: &Value, scope: &str, id: &str, command: &str) -> Option<Value> {
    let cancellation = &result["cancellation"];
    if result["schemaVersion"] != 1 || cancellation["schemaVersion"] != 1 || cancellation["commandId"] != command {
        return None;
    }
    let view = project(&cancellation["run"], scope, id)?;
    (view["cancelling"] == true).then_some(view)
}

/// The renderer names one command per reviewed step and repeats it on a retry, so the store replays the same receipt
/// instead of recording a second cancel. An uncertain outcome is an answer (`unknown`), never a refusal.
#[tauri::command(async)]
pub(crate) fn cancel_run(
    app: AppHandle,
    cache: State<'_, Cache>,
    binding: String,
    scope_id: String,
    run_id: String,
    command_id: String,
    expected_revision: u64,
) -> Result<Value, String> {
    if !command_id.starts_with("desktop-cancel-") || identity(&json!(command_id)).is_none() {
        return Err(invalid());
    }
    let location = cache.scoped(&app, &binding, &scope_id)?;
    let asked = location.ask("requestRunCancellation", json!({"schemaVersion":1,"scopeId":scope_id,"runId":run_id,
        "commandId":command_id,"action":"cancel","expectedRevision":expected_revision}));
    let unknown = matches!(&asked, Err(error) if error.uncertain());
    match cache.check(&app, &location, asked) {
        Ok(Answer::Done(result)) => Ok(cancelled(&result, &scope_id, &run_id, &command_id).unwrap_or_else(|| json!({"unknown":invalid()}))),
        Ok(Answer::Refused(reason)) => Err(reason),
        Err(reason) if unknown => Ok(json!({"unknown":reason})),
        Err(reason) => Err(reason),
    }
}

fn cancellation_status(result: &Value, scope: &str, id: &str) -> Option<Value> {
    super::service::strict(result, &["schemaVersion", "scopeId", "runId", "revision", "cancellationRequested"])?;
    if result["schemaVersion"] != 1 || result["scopeId"] != scope || result["runId"] != id { return None; }
    Some(json!({"id":id,"revision":count(&result["revision"])?,"cancelling":result["cancellationRequested"].as_bool()?}))
}

#[tauri::command(async)]
pub(crate) fn run_view(
    app: AppHandle,
    cache: State<'_, Cache>,
    binding: String,
    scope_id: String,
    run_id: String,
    cancellation_only: Option<bool>,
) -> Result<Value, String> {
    let location = cache.scoped(&app, &binding, &scope_id)?;
    if cancellation_only == Some(true) {
        let result = cache.read(&app, &location, "inspectRun",
            json!({"schemaVersion":1,"scopeId":scope_id,"runId":run_id,"projection":"cancellation"}))?;
        return cancellation_status(&result, &scope_id, &run_id).ok_or_else(invalid);
    }
    let result = cache.read(
        &app,
        &location,
        "inspectRun",
        json!({"schemaVersion":1,"scopeId":scope_id,"runId":run_id}),
    )?;
    if result["schemaVersion"] != 1 { return Err(invalid()); }
    let mut view = project(&result["run"], &scope_id, &run_id).ok_or_else(invalid)?;
    // An absent or uncorrelated annex never destroys the independently verified run.
    view["observation"] = json!(observation(&result["observation"], &result["run"]));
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
    binding: String,
    scope_id: String,
) -> Result<Value, String> {
    let location = cache.scoped(&app, &binding, &scope_id)?;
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
        let mut row = attempt(key, &scope_id).ok_or_else(invalid)?;
        row["process"] = json!(process);
        row["age"] = json!(count(&w["files"]["heartbeat"]["ageMs"]));
        row["stopReason"] = match w.get("stopReason") {
            None => Value::Null,
            Some(value) => json!(stop(value).ok_or_else(invalid)?),
        };
        row["activity"] = activity(&w["files"]["activity"]);
        row["model"] = model(&w["model"]);
        row["usage"] = usage(w);
        rows.push(row);
    }
    let next = cursor(source, previous, rows.is_empty())?;
    if source["truncated"] != next.is_some() {
        return Err(invalid());
    }
    Ok(
        json!({"rows":rows,"partial":next.is_some(),"after":next,"at":count(&result["observedAt"]).ok_or_else(invalid)?}),
    )
}

// Worker-reported, so optional: a missing or unknown report reads as none and never hides the worker's row.
fn reported(value: &Value) -> Option<String> {
    let text: String = value.as_str()?.chars().filter(|c| !c.is_control()).take(256).collect();
    (!text.trim().is_empty()).then_some(text)
}
fn activity(value: &Value) -> Value {
    // `atMs` counts from the worker's own start; only `receivedAt`, the host's clock, names a time of day.
    match value["phase"].as_str() {
        Some(phase @ ("starting" | "thinking" | "reading" | "editing" | "running" | "searching" | "fetching" | "delegating" | "finished" | "failed")) =>
            json!({"phase":phase,"target":reported(&value["target"]).or_else(|| reported(&value["detail"])),"at":count(&value["receivedAt"])}),
        _ => Value::Null,
    }
}
/// The exact model the worker was given, and whether the host found another one in the sealed log.
fn model(value: &Value) -> Value {
    match reported(&value["requested"]["modelId"]) {
        Some(name) => json!({"name":name,"mismatch":value["unexpected"].as_array().is_some_and(|rows| !rows.is_empty())}),
        None => Value::Null,
    }
}
/// `resolveWorkerUsage`: rejected evidence never falls back to the live file, and unreported tokens are not zero.
fn usage(worker: &Value) -> Value {
    let evidence = worker["usageEvidence"].as_str();
    let summary = match evidence {
        Some("invalid" | "unavailable") => return Value::Null,
        Some("sealed") => &worker["usage"],
        _ if worker["usage"].is_object() => &worker["usage"],
        _ => &worker["files"]["usage"],
    };
    let tokens = &summary["tokens"];
    if summary["tokenUsageRecorded"] != true { return Value::Null; }
    match (count(&tokens["input"]), count(&tokens["output"])) {
        (Some(input), Some(output)) => json!({"input":input,"output":output,"final":evidence == Some("sealed")}),
        _ => Value::Null,
    }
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
    binding: String,
    scope_id: String,
    after: Option<String>,
) -> Result<Value, String> {
    let location = cache.scoped(&app, &binding, &scope_id)?;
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
        let mut item = attempt(key, &scope_id).ok_or_else(invalid)?;
        item["ended"] = json!(ended);
        item["launch"] = row["launch"].clone();
        rows.push(item);
    }
    Ok(json!({"rows":rows,"after":cursor(page,previous,rows.is_empty())?}))
}

#[test]
fn a_worker_report_is_bounded_and_rejected_usage_never_falls_back() {
    let shown = activity(&json!({"phase":"reading","detail":"a\u{1b}b","target":null,"atMs":5,"receivedAt":1700000000000_i64}));
    assert_eq!((&shown["target"], &shown["at"]), (&json!("ab"), &json!(1700000000000_i64)));
    assert!(activity(&json!({"phase":"reading","atMs":5}))["at"].is_null());
    assert_eq!(activity(&json!({"phase":"reading","target":"x".repeat(400)}))["target"].as_str().map(str::len), Some(256));
    for bad in [Value::Null, json!({"phase":"other","receivedAt":1})] { assert!(activity(&bad).is_null()); }
    assert_eq!(model(&json!({"requested":{"modelId":"m"},"unexpected":["n"]})), json!({"name":"m","mismatch":true}));
    assert!(model(&Value::Null).is_null());
    let live = json!({"tokenUsageRecorded":true,"tokens":{"input":3,"output":2}});
    let mut worker = json!({"files":{"usage":live},"usageEvidence":"live"});
    assert_eq!(usage(&worker), json!({"input":3,"output":2,"final":false}));
    for refused in ["invalid", "unavailable", "sealed"] {
        worker["usageEvidence"] = json!(refused);
        assert!(usage(&worker).is_null(), "{refused}");
    }
    worker["usage"] = live;
    assert_eq!(usage(&worker)["final"], true);
    worker["usage"]["tokenUsageRecorded"] = json!(false);
    assert!(usage(&worker).is_null());
}

#[test]
fn check_run_projection() {
    operation::check_projection();
    let bound = json!({"scopeId":"s","runId":"r","revision":0,"layoutRevision":"l","cancellationRequested":true,
        "tasks":[{"id":"t","resultBrief":{"attemptId":"new"}}]});
    let row = json!({"identity":{"scopeId":"s","runId":"r","layoutRevision":"l","taskId":"t","attemptId":"new","generation":2},
        "current":true,"reservedAtMs":0,"slot":"held","terminalRecorded":false,"prevented":false,"stopReason":"unknown",
        "grantedAtMs":1,"warnAfterMs":100,"receivedAt":null,"freshness":"fresh","silent":true,
        "delivery":{"state":"queued","attempts":1,"claimUntil":null,"nextEligibleAt":102,"lastOutcome":"unresolved"}});
    let mut old = row.clone();
    old["identity"]["attemptId"] = json!("old");
    old["identity"]["generation"] = json!(1);
    old["current"] = json!(false);
    old["stopReason"] = json!("deadline");
    old["terminalRecorded"] = json!(true);
    old["delivery"] = Value::Null;
    let annex = json!({"schemaVersion":1,"scopeId":"s","runId":"r","revision":0,"observedAt":101,
        "stopReason":"seal-refused","attempts":[row,old]});
    let observed = observation(&annex, &bound).unwrap();
    assert_eq!(observed["rows"][0]["delivery"]["state"], "queued");
    assert_eq!(observed["rows"][0]["ended"], false);
    assert_eq!(observed["rows"][1]["stopReason"], "deadline");
    assert!(observed["rows"][1]["delivery"].is_null());
    for (path,value) in [("/revision",json!(1)),("/scopeId",json!("x")),("/attempts/0/identity/runId",json!("x")),
        ("/attempts/0/identity/taskId",json!("x")),("/attempts/0/identity/attemptId",json!("old")),
        ("/attempts/0/identity/layoutRevision",json!("x")),("/attempts/0/identity/generation",json!(0)),
        ("/attempts/0/delivery/claimUntil",json!(3)),("/attempts/0/stopReason",json!(123))] {
        let mut bad = annex.clone();
        *bad.pointer_mut(path).unwrap() = value;
        assert!(observation(&bad,&bound).is_none(), "{path}");
    }
    let mut future = annex.clone();
    future["attempts"][0]["stopReason"] = json!("private");
    let view = observation(&future, &bound).unwrap();
    assert_eq!(view["rows"][0]["stopReason"], "unknown");
    assert!(!view.to_string().contains("private"));
    let mut run = json!({"schemaVersion":3,"scopeId":"s","runId":"r","revision":0,
        "state":{"kind":"parked","reason":"progression-failed","failureCode":"WORKER_MODEL_NOT_ACTIVE","note":"private"},
        "cancellationRequested":false,"tasks":[]});
    let view = project(&run, "s", "r").unwrap();
    assert_eq!(view["failureCode"], "WORKER_MODEL_NOT_ACTIVE");
    let mut status = json!({"schemaVersion":1,"scopeId":"s","runId":"r","revision":8,"cancellationRequested":false});
    assert_eq!(cancellation_status(&status, "s", "r"), Some(json!({"id":"r","revision":8,"cancelling":false})));
    assert!(cancellation_status(&status, "other", "r").is_none() && cancellation_status(&status, "s", "other").is_none());
    status["cancellationRequested"] = json!("false");
    assert!(cancellation_status(&status, "s", "r").is_none());
    // D8 F6: a cancel answer is accepted only for this command and Run; a task's cancel reason is a closed set.
    let mut done = run.clone();
    done["cancellationRequested"] = json!(true);
    done["tasks"] = json!([{"id":"t","kind":"k","phase":"cancelled","unresolvedEffects":false,"cancellation":{"reason":"exited-under-cancellation"}},
        {"id":"u","kind":"k","phase":"cancelled","unresolvedEffects":false,"cancellation":{"reason":"private"}}]);
    let answer = json!({"schemaVersion":1,"layout":{},"cancellation":{"schemaVersion":1,"commandId":"c","run":done}});
    let view = cancelled(&answer, "s", "r", "c").unwrap();
    assert_eq!(view["tasks"][0]["cancelled"], "exited-under-cancellation");
    assert!(view["tasks"][1]["cancelled"].is_null());
    assert!(cancelled(&answer, "s", "r", "other").is_none() && cancelled(&answer, "s", "x", "c").is_none());
    assert!(ServiceError::Transport.uncertain() && ServiceError::InvalidAnswer.uncertain() && ServiceError::ResponseLimit.uncertain());
    assert!(!ServiceError::Absent.uncertain() && !ServiceError::ProjectChanged.uncertain() && !ServiceError::VersionMismatch.uncertain());
    // D8 F7: the delivery outlook is a closed set; a set-aside wait reads as set aside; only a reported claim lists files.
    done["deliveryStatus"] = json!("partial");
    assert_eq!(
        project(&done, "s", "r").unwrap()["deliveryStatus"],
        "partial"
    );
    done["deliveryStatus"] = json!("private");
    assert!(project(&done, "s", "r").unwrap()["deliveryStatus"].is_null());
    done["tasks"][0]["resultBrief"] = json!({"deliveryOutlook":"awaiting-delivery","report":{"status":"reported","report":{"changedFiles":["notes.txt",7]}}});
    done["tasks"][1]["resultBrief"] = json!({"deliveryOutlook":"awaiting-delivery","setAside":true,"report":{"status":"unavailable","reason":"missing"}});
    let view = project(&done, "s", "r").unwrap();
    assert_eq!((view["tasks"][0]["delivery"].clone(), view["tasks"][0]["claimedFiles"].clone()), (json!("awaiting-delivery"), json!(["notes.txt"])));
    assert_eq!((view["tasks"][1]["delivery"].clone(), view["tasks"][1]["claimedFiles"].clone()), (json!("set-aside"), Value::Null));
    done["tasks"][1]["resultBrief"] = json!({"deliveryOutlook":"private","runDelivery":{"state":"delivered","commit":null}});
    let view = project(&done, "s", "r").unwrap();
    assert!(view["tasks"][1]["delivery"].is_null());
    assert_eq!(view["tasks"][1]["receipt"], "delivered");
    done["tasks"][1]["resultBrief"]["runDelivery"]["state"] = json!("verified");
    assert!(project(&done, "s", "r").unwrap()["tasks"][1]["receipt"].is_null());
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
