use super::{code, service, Answer, Cache, Installation, ServiceError};
use serde_json::{json, Value};
use tauri::{AppHandle, State};

fn invalid() -> String {
    code(ServiceError::InvalidAnswer)
}

impl Cache {
    pub(crate) fn read(
        &self,
        app: &AppHandle,
        location: &std::sync::Arc<Installation>,
        op: &str,
        input: Value,
    ) -> Result<Value, String> {
        match self.check(app, location, location.ask(op, input))? {
            Answer::Done(result) => Ok(result),
            Answer::Refused(reason) => Err(reason),
        }
    }
}

fn plan(result: &Value, scope: &str, subject: &Value, approval: &str) -> Option<Value> {
    let record = &result["proposal"];
    let proposal = &record["proposal"];
    if result["schemaVersion"] != 1
        || record["status"] != "pending"
        || service::count(&record["revision"])? == 0
        || service::identity(&record["approval"]["decisionRecordId"])?
            != subject["decisionRecordId"].as_str()?
        || proposal["scopeId"] != scope
        || proposal["runId"] != subject["runId"]
        || proposal["commandId"] != subject["commandId"]
        || record["approval"]["approvalId"] != approval
    {
        return None;
    }
    let agents = record["binding"]["admission"]["agents"].as_array();
    let tasks = proposal["graph"]["tasks"]
        .as_array()?
        .iter()
        .map(|task| {
            let id = service::identity(&task["id"])?;
            let worker = agents
                .and_then(|rows| rows.iter().find(|a| a["taskId"] == id))
                .and_then(|a| service::identity(&a["agentId"]));
            let criteria = task["acceptanceCriteria"]
                .as_array()?
                .iter()
                .map(service::identity)
                .collect::<Option<Vec<_>>>()?;
            Some(
                json!({"id":id,"title":task["workInput"]["title"].as_str().unwrap_or(id),
            "acceptance":task["workInput"]["acceptance"].as_str(),"criteria":criteria,
            "worker":worker,"kind":service::identity(&task["kind"])?}),
            )
        })
        .collect::<Option<Vec<_>>>()?;
    if tasks.is_empty() {
        return None;
    }
    Some(json!(tasks))
}

#[tauri::command(async)]
pub(crate) fn approval_card(
    app: AppHandle,
    cache: State<'_, Cache>,
    binding: String,
    scope_id: String,
    approval_id: String,
    revision: Option<u64>,
) -> Result<Value, String> {
    let location = cache.scoped(&app, &binding, &scope_id)?;
    inspect(&app, &cache, &location, &scope_id, &approval_id, revision, None)
}

// A stream event does not identify its subject. Only a matching, inspected
// tool or plan may carry the preview. Operations always use the masked card.
pub(super) fn inspect(
    app: &AppHandle,
    cache: &Cache,
    location: &std::sync::Arc<Installation>,
    scope_id: &str,
    approval_id: &str,
    revision: Option<u64>,
    preview: Option<&Value>,
) -> Result<Value, String> {
    let read = |op, input| cache.read(app, location, op, input);
    let card = read(
        "inspectApproval",
        json!({"schemaVersion":1,"scopeId":scope_id,"approvalId":approval_id}),
    )?;
    let mut view = checked_card(&card, scope_id, approval_id, revision, preview)?;
    let subject = &card["request"]["subject"];
    if revision.is_some() && subject["kind"] == "run-create" {
        let query = json!({"schemaVersion":1,"scopeId":scope_id,"runId":service::identity(&subject["runId"]).ok_or_else(invalid)?,
            "commandId":service::identity(&subject["commandId"]).ok_or_else(invalid)?});
        let result = read("inspectRunProposal", query)?;
        if result["proposal"]["approval"]["expiresAt"] != view["expiresAt"] {
            return Err(invalid());
        }
        view["tasks"] = plan(&result, scope_id, subject, approval_id).ok_or_else(invalid)?;
        view["proposalRevision"] = result["proposal"]["revision"].clone();
        let current = read(
            "inspectApproval",
            json!({"schemaVersion":1,"scopeId":scope_id,"approvalId":approval_id}),
        )?;
        checked_card(&current, scope_id, approval_id, revision, None)?;
        if current != card {
            return Err(invalid());
        }
    }
    Ok(view)
}

/// Approval request v5: a card about a finished result or an uncertain operation, not about running something. This window has no words
/// for it yet, so it never offers an answer that reads like permission to run.
fn other_purpose(card: &Value) -> bool {
    !card["request"]["subject"]["purpose"].is_null()
}

fn checked_card(card: &Value, scope: &str, id: &str, revision: Option<u64>, preview: Option<&Value>) -> Result<Value, String> {
    let mut view = project_card(card, scope).ok_or_else(invalid)?;
    if view["id"] != id {
        return Err(invalid());
    }
    if other_purpose(card) {
        return Err("DESKTOP_APPROVAL_TERMINAL".into());
    }
    if revision.is_some_and(|v| view["revision"] != v) {
        return Err("DESKTOP_APPROVAL_CHANGED".into());
    }
    if matches!(card["request"]["subject"]["kind"].as_str(), Some("agent-tool-call" | "run-create")) {
        if let (Some(_), Some(text)) = (revision, preview) {
            view["preview"] = text.clone();
        }
    }
    Ok(view)
}

// The service owns expiry and decision state. Never forward subjects, proofs or capability material.
fn project_card(card: &Value, scope: &str) -> Option<Value> {
    let req = &card["request"];
    if req["scopeId"] != scope {
        return None;
    }
    let revision = service::count(&card["revision"])?;
    let pending = match (card["status"].as_str()?, revision) {
        ("pending", 0) => true,
        ("decided" | "expired", 1) => false,
        _ => return None,
    };
    let assurance = match req["facts"].get("requiredAssurance") {
        Some(v) => Some(service::identity(v)?),
        None => None,
    };
    let subject = &req["subject"];
    // Approval precedes intent. Even an allow only permits a later submission.
    let operation = subject["kind"] == "operation";
    // An approval summary can contain the target and input values. Use only
    // the typed operation reference, including on a card that has been decided.
    let summary = if operation {
        let reference = &subject["operation"];
        let id = service::identity(&reference["id"])?;
        let version = service::count(&reference["version"]).filter(|n| *n > 0)?;
        format!("{id}@{version}")
    } else {
        req["summary"].as_str()?.to_owned()
    };
    let command = if operation && card["status"] == "decided" && card["decision"]["decision"] == "allow" {
        Some(service::identity(&subject["commandId"])?)
    } else { None };
    Some(
        json!({"operationPending":operation && pending,"command":command,"id":service::identity(&req["approvalId"])?,"revision":revision,"pending":pending,
        "summary":summary,"expiresAt":service::count(&req["expiresAt"])?,"assurance":assurance}),
    )
}

fn card_page(result: &Value, scope: &str, after: Option<&str>, limit: usize) -> Option<Value> {
    let rows = result.as_array()?;
    if rows.len() > limit || limit == 0 {
        return None;
    }
    let mut cursor = after;
    let mut cards = vec![];
    for row in rows {
        let id = service::identity(&row["request"]["approvalId"])?;
        if cursor.is_some_and(|prev| prev >= id) {
            return None;
        }
        cursor = Some(id);
        let view = project_card(row, scope)?;
        if other_purpose(row) {
            continue;
        }
        if view["pending"] == true || !view["command"].is_null() {
            cards.push(view);
        }
    }
    Some(json!({"rows":cards,"after":if rows.len()==limit{cursor}else{None}}))
}

#[tauri::command(async)]
pub(crate) fn approvals(
    app: AppHandle,
    cache: State<'_, Cache>,
    binding: String,
    scope_id: String,
    after: Option<String>,
    limit: u32,
) -> Result<Value, String> {
    let location = cache.scoped(&app, &binding, &scope_id)?;
    let result = cache.read(
        &app,
        &location,
        "listApprovals",
        json!({"schemaVersion":1,"scopeId":scope_id,"afterId":after,"limit":limit}),
    )?;
    card_page(&result, &scope_id, after.as_deref(), limit as usize).ok_or_else(invalid)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_matching_plans_and_complete_counts_are_shown() {
        let subject = json!({"commandId":"c","runId":"r","decisionRecordId":"d"});
        let result = json!({"schemaVersion":1,"proposal":{"status":"pending","revision":1,"approval":{"approvalId":"a","decisionRecordId":"d"},
            "proposal":{"commandId":"c","runId":"r","scopeId":"s","graph":{"tasks":[
                {"id":"t","kind":"review","acceptanceCriteria":["check"]}]}}}});
        assert!(plan(&result, "s", &subject, "a").is_some());
        assert!(plan(&result, "other", &subject, "a").is_none());
        assert!(plan(&result, "s", &subject, "old").is_none());
        let mut stale = result.clone();
        stale["proposal"]["revision"] = json!(0);
        assert!(plan(&stale, "s", &subject, "a").is_none());
        let card = json!({"request":{"scopeId":"s","approvalId":"a","expiresAt":0,"summary":"read"},"status":"pending","revision":0,"decisionCapability":"private"});
        let rows = json!([card]);
        let view = card_page(&rows, "s", None, 2).unwrap();
        assert_eq!(view["rows"].as_array().unwrap().len(), 1);
        assert!(!view.to_string().contains("private"));
        assert!(view["after"].is_null());
        assert_eq!(card_page(&rows, "s", None, 1).unwrap()["after"], "a");
        assert!(card_page(&rows, "s", Some("a"), 1).is_none());
        assert!(card_page(&json!([card, card]), "s", None, 2).is_none());
        assert!(card_page(&rows, "other", None, 2).is_none());
        let mut operation = card.clone();
        operation["request"]["summary"] = json!("private");
        operation["request"]["subject"] = json!({"kind":"operation","operation":{"id":"op","version":1},"commandId":"c","target":"private"});
        let projected = project_card(&operation, "s").unwrap();
        assert_eq!(projected["summary"], "op@1");
        let preview = json!("private preview");
        let chat = |card: &Value| checked_card(card, "s", "a", Some(0), Some(&preview));
        assert_eq!(chat(&operation).unwrap(), projected);
        let mut tool = card.clone();
        tool["request"]["subject"] = json!({"kind":"agent-tool-call"});
        assert_eq!(chat(&tool).unwrap()["preview"], preview);
        for kind in ["agent-tool-call", "operation"] {
            let mut other = operation.clone();
            other["request"]["subject"]["kind"] = json!(kind);
            other["request"]["subject"]["purpose"] = json!("any");
            assert_eq!(chat(&other), Err("DESKTOP_APPROVAL_TERMINAL".into()));
            let page = card_page(&json!([other]), "s", None, 1).unwrap();
            assert_eq!(page, json!({"rows":[],"after":"a"}));
        }
        assert_eq!(checked_card(&tool, "other", "a", Some(0), Some(&preview)), Err(invalid()));
        assert_eq!(checked_card(&tool, "s", "other", Some(0), Some(&preview)), Err(invalid()));
        assert_eq!(checked_card(&tool, "s", "a", Some(1), Some(&preview)), Err("DESKTOP_APPROVAL_CHANGED".into()));
        assert!(projected["command"].is_null());
        assert_eq!(projected["operationPending"], true);
        operation["revision"] = json!(1);
        operation["status"] = json!("decided");
        operation["decision"] = json!({"decision":"allow","reason":"private"});
        let allowed = card_page(&json!([operation]), "s", None, 2).unwrap();
        assert_eq!(allowed["rows"][0]["command"], "c");
        assert_eq!(allowed["rows"][0]["pending"], false);
        assert_eq!(allowed["rows"][0]["operationPending"], false);
        assert!(!allowed.to_string().contains("private"));
        operation["decision"]["decision"] = json!("deny");
        assert_eq!(card_page(&json!([operation]), "s", None, 2).unwrap()["rows"], json!([]));
        operation["status"] = json!("expired");
        operation["decision"] = Value::Null;
        assert!(project_card(&operation, "s").unwrap()["command"].is_null());
        assert!(!projected.to_string().contains("private"));
        operation["request"]["subject"]["kind"] = json!("run-create");
        assert!(project_card(&operation, "s").unwrap()["command"].is_null());
        let mut stale = card;
        stale["revision"] = json!(1);
        assert!(project_card(&stale, "s").is_none());
        assert_eq!(chat(&stale), Err(invalid()));
        stale["status"] = json!("expired");
        assert_eq!(chat(&stale), Err("DESKTOP_APPROVAL_CHANGED".into()));
    }
}
