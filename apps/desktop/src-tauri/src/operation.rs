//! Only typed operation references can open an inspection. No plan, queue ticket or task id substitution.
use crate::{
    code,
    service::{count, identity, strict, ServiceError},
    Cache,
};
use serde_json::{json, Value};
use tauri::{AppHandle, State};

pub(super) fn commands(run: &Value) -> Option<Vec<&str>> {
    let mut commands = std::collections::BTreeSet::new();
    for task in run["tasks"].as_array()? {
        if let Some(results) = task["acceptance"].get("results") {
            for row in results.as_array()? {
                if let Some(evidence) = row.get("effectEvidence") {
                    commands.insert(identity(&evidence["commandId"])?);
                    if !evidence["compensation"].is_null() {
                        commands.insert(identity(&evidence["compensation"]["commandId"])?);
                    }
                }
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
        "refused" | "unknown" | "claimed" if evidence.is_null() => {}
        _ => return None,
    }
    Some(r.clone())
}

#[tauri::command(async)]
pub(crate) fn operation_detail(
    app: AppHandle,
    cache: State<'_, Cache>,
    scope_id: String,
    command_id: String,
) -> Result<Value, String> {
    let query = json!({"schemaVersion":1,"scopeId":scope_id,"commandId":command_id});
    if identity(&query["scopeId"]).is_none() || identity(&query["commandId"]).is_none() {
        return Err(code(ServiceError::OperationRefused));
    }
    let location = cache.get(&app, false)?;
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
    for state in ["unknown", "claimed", "refused"] {
        let mut item = result.clone();
        item["record"]["state"] = json!(state);
        assert!(masked(&item, "s", "c").is_none());
        item["record"]["evidence"] = Value::Null;
        assert!(masked(&item, "s", "c").is_some());
        item["record"]["state"] = json!("settled");
        assert!(masked(&item, "s", "c").is_none());
    }
    let run = json!({"tasks":[{"resultBrief":{"runDelivery":{"commandId":"other"}},
        "acceptance":{"results":[{"effectEvidence":{"commandId":"c","compensation":{"commandId":"d"}}}]}}]});
    assert_eq!(commands(&run).unwrap(), ["c", "d"]);
}
