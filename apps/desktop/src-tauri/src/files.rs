//! Project files a person attaches to a message. The service reads and bounds them under this person's authority; the content
//! stays in Rust and goes back only inside the turn, as the terminal sends it (`mentions.ts`).
use super::{code, service, service::count, Cache, Installation, ServiceError};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, State};

const MAX_FILES: usize = 8;
const FILE_BYTES: u64 = 32_768;
const TOTAL_BYTES: u64 = 131_072;

fn invalid() -> String {
    code(ServiceError::InvalidAnswer)
}

fn path(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| !text.is_empty() && text.len() <= 4096 && !text.chars().any(char::is_control))
}

struct Attached<'a> { path: &'a str, content: &'a str, bytes: u64, total: u64 }

/// The service's answer about `name`: the file, or the reason it did not give it. A name that now leads to another file is refused.
fn attached<'a>(result: &'a Value, name: &str) -> Option<Result<Attached<'a>, &'a str>> {
    match result["status"].as_str()? {
        "refused" => Some(Err(result["reason"].as_str().filter(|reason| (1..=64).contains(&reason.len())
            && reason.bytes().all(|byte| byte.is_ascii_lowercase() || byte == b'-'))?)),
        "attached" => {
            let file = Attached { path: path(&result["path"])?, content: result["content"].as_str()?,
                bytes: count(&result["bytes"])?, total: count(&result["totalBytes"])? };
            let cut = result["truncated"].as_bool()?;
            (file.bytes <= FILE_BYTES && file.bytes <= file.total && cut == (file.bytes < file.total)).then_some(if file.path == name { Ok(file) } else { Err("path-changed") })
        }
        _ => None,
    }
}

fn block(file: &Attached) -> String {
    let size = if file.bytes < file.total {
        format!("first {} of {} bytes; the rest was not attached", file.bytes, file.total)
    } else {
        format!("{} bytes", file.total)
    };
    let end = if file.content.ends_with('\n') { "" } else { "\n" };
    format!("--- attached file {} ({size}) ---\n{}{end}--- end of {} ---", file.path, file.content, file.path)
}

fn read(app: &AppHandle, cache: &Cache, location: &Arc<Installation>, scope: &str, name: &str, max: u64) -> Result<Value, String> {
    cache.read(app, location, "attachWorkspaceFile", json!({"schemaVersion":1,"scopeId":scope,"path":name,"maxBytes":max}))
}

/// One user message with every chosen file. A file that can no longer be read stops the turn before anything is sent.
pub(crate) fn message(app: &AppHandle, cache: &Cache, location: &Arc<Installation>, scope: &str, names: &[String]) -> Result<Option<Value>, String> {
    if names.is_empty() { return Ok(None); }
    let refused = || "DESKTOP_ATTACHMENT_REFUSED".to_owned();
    if names.len() > MAX_FILES { return Err(refused()); }
    let mut left = TOTAL_BYTES;
    let mut blocks = vec![];
    for name in names {
        if left == 0 { return Err(refused()); }
        let answer = read(app, cache, location, scope, name, left.min(FILE_BYTES))?;
        let file = attached(&answer, name).ok_or_else(invalid)?.map_err(|_| refused())?;
        left = left.checked_sub(file.bytes).ok_or_else(invalid)?;
        blocks.push(block(&file));
    }
    Ok(Some(json!({"role":"user","content":blocks.join("\n\n")})))
}

#[tauri::command(async)]
pub(crate) fn find_files(app: AppHandle, cache: State<'_, Cache>, binding: String, scope_id: String, query: String) -> Result<Value, String> {
    let location = cache.scoped(&app, &binding, &scope_id)?;
    let query: String = query.chars().take(200).collect();
    let result = cache.read(&app, &location, "findWorkspaceFiles",
        json!({"schemaVersion":1,"scopeId":scope_id,"query":query,"limit":20}))?;
    found(&result).ok_or_else(invalid)
}

fn found(result: &Value) -> Option<Value> {
    let paths = result["paths"].as_array().filter(|rows| rows.len() <= 20)?;
    // A name this window could not send back unchanged is left out, and the list says it is partial.
    let shown: Vec<&str> = paths.iter().filter_map(path).collect();
    let partial = result["truncated"].as_bool()? || result["incomplete"].as_bool()? || shown.len() < paths.len();
    Some(json!({"paths":shown,"partial":partial}))
}

/// Checks a chosen file before it is shown as attached: its size as sent, or why it cannot be attached.
#[tauri::command(async)]
pub(crate) fn check_file(app: AppHandle, cache: State<'_, Cache>, binding: String, scope_id: String, path: String) -> Result<Value, String> {
    let location = cache.scoped(&app, &binding, &scope_id)?;
    let answer = read(&app, &cache, &location, &scope_id, &path, FILE_BYTES)?;
    Ok(match attached(&answer, &path).ok_or_else(invalid)? {
        Ok(file) => json!({"path":file.path,"bytes":file.bytes,"total":file.total}),
        Err(reason) => json!({"refused":reason}),
    })
}

/// A model reference as the service declares it; the service decides whether it may answer here.
pub(crate) fn reference(value: &Value) -> Option<Value> {
    service::strict(value, &["providerId", "providerVersion", "modelId", "modelVersion"])?;
    for key in ["providerId", "modelId"] { service::identity(&value[key])?; }
    for key in ["providerVersion", "modelVersion"] { count(&value[key]).filter(|version| *version > 0)?; }
    Some(value.clone())
}

#[test]
fn files_keep_the_terminal_format_and_malformed_answers_are_refused() {
    let whole = json!({"status":"attached","path":"a.txt","content":"one\n","bytes":4,"totalBytes":4,"truncated":false});
    let cut = json!({"status":"attached","path":"b.txt","content":"two","bytes":3,"totalBytes":9,"truncated":true});
    let text = |value: &Value| block(&attached(value, value["path"].as_str().unwrap()).unwrap().ok().unwrap());
    assert_eq!(text(&whole), "--- attached file a.txt (4 bytes) ---\none\n--- end of a.txt ---");
    assert_eq!(text(&cut), "--- attached file b.txt (first 3 of 9 bytes; the rest was not attached) ---\ntwo\n--- end of b.txt ---");
    // The label is the terminal's own; a change there must reach this copy.
    let terminal = include_str!("../../../../src/surfaces/core/terminal-turn/internal/mentions.ts");
    for part in ["`--- attached file ${attached.path} (${size}) ---\\n${attached.content}${attached.content.endsWith('\\n') ? '' : '\\n'}--- end of ${attached.path} ---`",
        "`first ${attached.bytes} of ${attached.totalBytes} bytes; the rest was not attached` : `${attached.totalBytes} bytes`",
        "TERMINAL_MENTION_MAX_FILES = 8", "TERMINAL_MENTION_TOTAL_BYTES = 131_072"] {
        assert!(terminal.contains(part), "{part}");
    }
    assert_eq!(attached(&json!({"status":"refused","path":".env","reason":"path-denied"}), ".env").unwrap().err(), Some("path-denied"));
    assert_eq!(attached(&whole, "chosen.txt").unwrap().err(), Some("path-changed"));
    for (key, value) in [("bytes", json!(5)), ("truncated", json!(true)), ("path", json!("a\nb")), ("status", json!("other")), ("content", Value::Null)] {
        let mut bad = whole.clone();
        bad[key] = value;
        assert!(attached(&bad, "a.txt").is_none(), "{key}");
    }
    assert_eq!(found(&json!({"paths":["a","b\n"],"truncated":false,"incomplete":false})), Some(json!({"paths":["a"],"partial":true})));
    let model = json!({"providerId":"p","providerVersion":1,"modelId":"m","modelVersion":2});
    assert_eq!(reference(&model), Some(model.clone()));
    for (key, value) in [("modelVersion", json!(0)), ("modelId", json!("")), ("extra", json!(1))] {
        let mut bad = model.clone();
        bad[key] = value;
        assert!(reference(&bad).is_none(), "{key}");
    }
}
