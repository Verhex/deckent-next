//! The UI links operation evidence and approved cards. Renderer input is untrusted:
//! the service authorizes each inspection, and the bridge checks the masked reply.
use crate::{
    code,
    service::{count, hex, identity, strict, ServiceError},
    Cache,
};
use serde_json::{json, Value};
use tauri::{AppHandle, State};

// A rejected binding can still carry a record digest. Only link outcomes
// reached after binding, including an unsettled or refused operation.
fn bound_record(row: &Value) -> Option<&Value> {
    match row.get("reason") {
        None if row["verdict"] == "pass" => {}
        Some(reason) if matches!(
            reason.as_str()?,
            "EFFECT_PRECONDITION_CHANGED" | "EFFECT_REJECTED"
                | "OPERATION_EVIDENCE_UNSETTLED" | "OPERATION_EVIDENCE_COMPENSATED"
                | "OPERATION_COMPENSATION_UNAVAILABLE" | "OPERATION_COMPENSATION_INVALID"
                | "OPERATION_COMPENSATION_BINDING" | "OPERATION_COMPENSATION_UNSETTLED"
        ) => {}
        _ => return None,
    }
    let evidence = row.get("effectEvidence")?;
    hex(&evidence["digest"], 64, 64)?;
    Some(evidence)
}

pub(super) fn commands(run: &Value) -> Option<Vec<&str>> {
    let mut commands = std::collections::BTreeSet::new();
    for task in run["tasks"].as_array()? {
        // The service binds the evaluation to this task's current attempt.
        if identity(&task["resultBrief"]["attemptId"]).is_none()
            || identity(&task["acceptance"]["evaluationId"]).is_none()
        {
            continue;
        }
        let Some(results) = task["acceptance"].get("results") else { continue };
        for evidence in results.as_array()?.iter().filter_map(bound_record) {
            commands.insert(identity(&evidence["commandId"])?);
            let compensation = &evidence["compensation"];
            if hex(&compensation["digest"], 64, 64).is_some() {
                commands.insert(identity(&compensation["commandId"])?);
            }
        }
    }
    Some(commands.into_iter().collect())
}

fn masked(result: &Value, scope: &str, command: &str) -> Option<Value> {
    strict(result, &["schemaVersion", "record"])?;
    let r = &result["record"];
    strict(
        r,
        &["scopeId", "commandId", "operation", "state", "evidence"],
    )?;
    let op = &r["operation"];
    strict(op, &["id", "version"])?;
    if result["schemaVersion"] != 1
        || identity(&r["scopeId"])? != scope
        || identity(&r["commandId"])? != command
        || count(&op["version"])? == 0
    {
        return None;
    }
    identity(&op["id"])?;
    let evidence = &r["evidence"];
    match r["state"].as_str()? {
        "settled" => {
            strict(evidence, &["kind", "observedAt"])?;
            if !matches!(evidence["kind"].as_str()?, "idempotency-record" | "fence") {
                return None;
            }
            count(&evidence["observedAt"])?;
        }
        "refused" | "unknown" | "claimed" | "declared" if evidence.is_null() => {}
        _ => return None,
    }
    Some(r.clone())
}

#[tauri::command(async)]
pub(crate) fn operation_detail(
    app: AppHandle,
    cache: State<'_, Cache>,
    binding: String,
    scope_id: String,
    command_id: String,
) -> Result<Value, String> {
    let query = json!({"schemaVersion":1,"scopeId":scope_id,"commandId":command_id});
    if identity(&query["scopeId"]).is_none() || identity(&query["commandId"]).is_none() {
        return Err(code(ServiceError::OperationRefused));
    }
    let location = cache.scoped(&app, &binding, &scope_id)?;
    let result = cache.read(&app, &location, "inspectOperation", query)?;
    masked(&result, &scope_id, &command_id).ok_or_else(|| code(ServiceError::InvalidAnswer))
}

#[cfg(test)]
pub(super) fn check_projection() {
    let result = json!({"schemaVersion":1,"record":{"scopeId":"s","commandId":"c","operation":{"id":"op","version":1},
        "state":"settled","evidence":{"kind":"fence","observedAt":0}}});
    assert_eq!(masked(&result, "s", "c").unwrap(), result["record"]);
    assert!(masked(&result, "other", "c").is_none());
    assert!(masked(&result, "s", "other").is_none());
    for pointer in ["", "/record", "/record/operation", "/record/evidence"] {
        let mut bad = result.clone();
        bad.pointer_mut(pointer).unwrap()["input"] = json!("private");
        assert!(masked(&bad, "s", "c").is_none());
    }
    for state in ["unknown", "claimed", "refused", "declared"] {
        let mut item = result.clone();
        item["record"]["state"] = json!(state);
        assert!(masked(&item, "s", "c").is_none());
        item["record"]["evidence"] = Value::Null;
        assert!(masked(&item, "s", "c").is_some());
        item["record"]["state"] = json!("settled");
        assert!(masked(&item, "s", "c").is_none());
    }
    let run = json!({"tasks":[{"resultBrief":{"attemptId":"a","runDelivery":{"commandId":"other"}},
        "acceptance":{"evaluationId":"e","results":[{"reason":"OPERATION_EVIDENCE_COMPENSATED","effectEvidence":{"commandId":"c","digest":"a".repeat(64),
            "compensation":{"commandId":"d","digest":"b".repeat(64)}}},
            {"verdict":"pass","effectEvidence":{"commandId":"ok","digest":"d".repeat(64)}},
            {"verdict":"pass","effectEvidence":{"commandId":"bad","digest":"broken"}},
            {"reason":"OPERATION_EVIDENCE_MISSING","effectEvidence":{"commandId":"absent","digest":null}},
            {"reason":"OPERATION_EVIDENCE_OTHER_RUN","effectEvidence":{"commandId":"foreign","digest":"c".repeat(64)}}]}}]});
    assert_eq!(commands(&run).unwrap(), ["c", "d", "ok"]);
    let mut unbound = run;
    unbound["tasks"][0]["resultBrief"]["attemptId"] = Value::Null;
    assert!(commands(&unbound).unwrap().is_empty());
}
