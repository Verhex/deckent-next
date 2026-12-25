//! v34 framing. Keep provider continuations and tool arguments in the native history.
use crate::service::{self, count, identity, strict, Answer, Limits, ServiceError, PROTOCOL_VERSION};
use serde_json::{json, Value};
use std::{
    io::{ErrorKind, Read},
    os::unix::net::UnixStream,
    time::Duration,
};
use ServiceError::{InvalidAnswer, Transport};
const HEARTBEAT_MS: u64 = 60_000;

fn message(value: &Value) -> Option<Value> {
    let role = value["role"].as_str()?;
    let content = value["content"].as_str()?;
    match role {
        "system" | "user" if !content.is_empty() => {
            strict(value, &["role", "content"])?;
        }
        "tool" => {
            strict(value, &["role", "content", "toolCallId", "name"])?;
            identity(&value["toolCallId"])?;
            identity(&value["name"])?;
        }
        "assistant" => {
            let mut keys = vec!["role", "content", "toolCalls"];
            if let Some(extra) = value.get("continuation") {
                extra.as_object()?;
                keys.push("continuation");
            }
            strict(value, &keys)?;
            for call in value["toolCalls"].as_array()? {
                strict(call, &["id", "name", "argumentsJson"])?;
                identity(&call["id"])?;
                identity(&call["name"])?;
                call["argumentsJson"].as_str()?;
            }
        }
        _ => return None,
    }
    Some(json!({"role":role,"content":content}))
}

fn chat_event(value: &Value) -> Option<Value> {
    let kind = value["kind"].as_str()?;
    let mut out = json!({"kind":kind});
    let fields = match kind {
        "text" | "reasoning" => "text",
        "tool.started" => "callId name target",
        "tool.finished" => "callId name status ms bytes cleanup?",
        "tool.output" => "callId stream text",
        "usage" => "round promptTokens completionTokens",
        "context" => "round promptTokens windowTokens quality",
        "approval.requested" => "callId approvalId revision summary preview expiresAt requiredAssurance?",
        "approval.settled" => "callId approvalId outcome",
        "work" => match value["phase"].as_str()? {
            "planning" => "callId phase attempt",
            "quota-wait" => "callId phase attempt maxAttempts untilMs",
            "admitted" => "callId phase runId",
            _ => return None,
        },
        "message" => {
            out["message"] = message(&value["message"])?;
            "steerId?"
        }
        "compacted" => {
            let messages = value["messages"].as_array()?;
            if messages.is_empty() {
                return None;
            }
            out["messages"] = Value::Array(messages.iter().map(message).collect::<Option<_>>()?);
            "replacedMessages"
        }
        _ => return None,
    };
    for field in fields.split_whitespace() {
        let key = field.trim_end_matches('?');
        if field.ends_with('?') && value.get(key).is_none() {
            continue;
        }
        let v = value.get(key)?;
        let valid = match key {
            "ms" | "bytes" | "promptTokens" | "completionTokens" | "revision" | "expiresAt" | "untilMs"
            | "replacedMessages" => count(v).is_some(),
            "attempt" | "round" | "maxAttempts" => count(v)? > 0,
            "windowTokens" => v.is_null() || count(v)? > 0,
            "target" => v.is_null() || v.is_string(),
            "preview" => v.is_string(),
            "requiredAssurance" => {
                let name = v.as_str()?;
                (2..=64).contains(&name.len()) && name.as_bytes()[0].is_ascii_lowercase()
                    && name.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            }
            "quality" => matches!(v.as_str()?, "provider-count" | "upper-bound"),
            "stream" => matches!(v.as_str()?, "stdout" | "stderr"),
            "outcome" => matches!(v.as_str()?, "allow" | "deny" | "expired" | "cancelled" | "unsettled"),
            "cleanup" => matches!(v.as_str()?, "clean" | "group-ended" | "unverified"),
            "status" => matches!(
                v.as_str()?,
                "ok" | "error"
                    | "denied"
                    | "approval-required"
                    | "approval-expired"
                    | "invalid-arguments"
                    | "duplicate"
                    | "cancelled"
            ),
            _ => !v.as_str()?.is_empty(),
        };
        if !valid {
            return None;
        }
        if !matches!(key, "summary" | "preview") {
            out[key] = v.clone();
        }
    }
    Some(out)
}

const KINDS: [&str; 5] = ["run", "worker", "approval", "delivery", "operation"];
fn surface_event(value: &Value) -> Option<Value> {
    let position = value["position"].as_str()?;
    let mut parts = position.split('.');
    let (epoch, index, tag) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some()
        || epoch.len() != 32
        || tag.len() != 16
        || !(1..=15).contains(&index.len())
        || !index.bytes().all(|c| c.is_ascii_digit())
        || !epoch
            .bytes()
            .chain(tag.bytes())
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return None;
    }
    match value["type"].as_str()? {
        "heartbeat" | "resumed" => {
            strict(value, &["type", "position"])?;
        }
        "change" => {
            strict(value, &["type", "position", "kind", "id"])?;
            if !KINDS.contains(&value["kind"].as_str()?) {
                return None;
            }
            identity(&value["id"])?;
        }
        "snapshot" => {
            strict(value, &["type", "position", "items", "reason", "truncated"])?;
            value["truncated"].as_bool()?;
            if !matches!(value["reason"].as_str()?, "start" | "gap" | "overflow") {
                return None;
            }
            for ids in strict(&value["items"], &KINDS)?.values() {
                for id in ids.as_array()? {
                    identity(id)?;
                }
            }
        }
        _ => return None,
    }
    Some(value.clone())
}

/// A quiet turn can be waiting for a person. A timer only schedules a separate health check.
fn read_stream(
    socket: &mut UnixStream,
    id: &str,
    follow: bool,
    limits: Limits,
    mut probe: impl FnMut() -> bool,
    mut deliver: impl FnMut(Vec<Value>) -> Result<(), ServiceError>,
) -> Result<Answer, ServiceError> {
    let timeout = idle_limit(follow, limits);
    socket.set_read_timeout(Some(timeout)).map_err(|_| Transport)?;
    let mut failures = 0;
    let mut read = |mut bytes: &mut [u8]| {
        while !bytes.is_empty() {
            match socket.read(bytes) {
                Ok(0) => return Err(InvalidAnswer),
                Ok(n) => {
                    bytes = &mut bytes[n..];
                    failures = 0;
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) if !follow && matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) => {
                    if probe() {
                        failures = 0;
                    } else {
                        failures += 1;
                    }
                    if failures >= 2 {
                        return Err(ServiceError::TurnUnknown);
                    }
                }
                Err(_) => return Err(Transport),
            }
        }
        Ok(())
    };
    for sequence in 0u64.. {
        let mut header = [0; 4];
        read(&mut header)?;
        let size = u32::from_be_bytes(header);
        if size == 0 { return Err(InvalidAnswer); }
        if size > limits.response_max_bytes { return Err(ServiceError::ResponseLimit); }
        let mut bytes = vec![0; size as usize];
        read(&mut bytes)?;
        let frame: Value = serde_json::from_slice(&bytes).map_err(|_| InvalidAnswer)?;
        if frame.get("ok").is_some() {
            let key = if frame["ok"] == true { "result" } else { "error" };
            strict(&frame, &["schemaVersion", "requestId", "ok", key]).ok_or(InvalidAnswer)?;
            let answer = service::answer(std::str::from_utf8(&bytes).map_err(|_| InvalidAnswer)?, id)?;
            socket
                .set_read_timeout(Some(limits.response_timeout))
                .map_err(|_| Transport)?;
            return match socket.read(&mut header) {
                Ok(0) => Ok(answer),
                _ => Err(InvalidAnswer),
            };
        }
        strict(&frame, &["schemaVersion", "requestId", "kind", "sequence", "events"]).ok_or(InvalidAnswer)?;
        let events = frame["events"].as_array().ok_or(InvalidAnswer)?;
        if frame["schemaVersion"] != PROTOCOL_VERSION
            || frame["requestId"] != id
            || frame["sequence"] != sequence
            || frame["kind"] != if follow { "surface" } else { "event" }
            || !(1..=256).contains(&events.len())
        {
            return Err(InvalidAnswer);
        }
        for event in events {
            if (if follow {
                surface_event(event)
            } else {
                chat_event(event)
            })
            .is_none()
            {
                return Err(InvalidAnswer);
            }
        }
        deliver(events.clone())?;
    }
    unreachable!()
}
use crate::{code, Cache, Installation};
use std::sync::{mpsc, Arc, Mutex};
use tauri::{ipc::Channel, AppHandle, Manager, State};

#[derive(Default)]
struct Conversation {
    origin: Option<(std::path::PathBuf, String, String)>,
    messages: Vec<Value>,
}
#[derive(Default)]
pub(crate) struct Streams {
    conversation: Mutex<Conversation>,
    current: Mutex<Option<(Arc<Installation>, Value, String)>>,
    following: Mutex<()>,
    receipts: Mutex<std::collections::HashMap<String, mpsc::Sender<()>>>,
}

#[tauri::command]
pub(crate) fn acknowledge(streams: State<'_, Streams>, receipt: String) {
    if let Ok(mut pending) = streams.receipts.lock() {
        if let Some(tx) = pending.remove(&receipt) {
            let _ = tx.send(());
        }
    }
}

// One unacknowledged batch per stream, including the webview queue.
impl Streams {
    fn push(&self, channel: &Channel<Value>, events: Vec<Value>, limit: Option<Duration>) -> Result<(), ServiceError> {
        static RECEIPT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let receipt = RECEIPT.fetch_add(1, std::sync::atomic::Ordering::Relaxed).to_string();
        let (tx, rx) = mpsc::channel();
        self.receipts.lock().map_err(|_| Transport)?.insert(receipt.clone(), tx);
        let result = channel
            .send(json!({"receipt":receipt,"events":events}))
            .map_err(|_| Transport)
            .and_then(|_| {
                if let Some(timeout) = limit {
                    rx.recv_timeout(timeout).map_err(|_| Transport)
                } else {
                    rx.recv().map_err(|_| Transport)
                }
            });
        self.receipts.lock().map_err(|_| Transport)?.remove(&receipt);
        result
    }
}

fn exchange(
    location: &Installation,
    input: &Value,
    follow: bool,
    deliver: impl FnMut(Vec<Value>) -> Result<(), ServiceError>,
) -> Result<Answer, ServiceError> {
    let id = service::request_id();
    let limits = location.limits;
    let operation = if follow { "followSurfaceEvents" } else { "chatTurn" };
    let input = service::with_global_folder(operation, input.clone(), &location.global_folder);
    let body = service::envelope(operation, &input.to_string(), &id, limits.response_max_bytes)?;
    let mut socket = service::send(&service::endpoint_from(&location.endpoint)?, &body, limits, Some(location.socket))?;
    read_stream(
        &mut socket,
        &id,
        follow,
        limits,
        || matches!(location.ask("describeService",json!({})),Ok(Answer::Done(ref result)) if service::describe(result).is_ok_and(|d| d.instance_id==location.status["instanceId"])),
        deliver,
    )
}

/// What the person sends: their text, the project files they chose, and the model and thinking for this turn.
struct Message {
    text: String,
    files: Vec<String>,
    model: Option<Value>,
    /// Only the model's own thinking switch, and only to turn it off; the default stays the model's.
    thinking_off: bool,
}
fn sent(value: &Value) -> Option<Message> {
    strict(value, &["text", "files", "model", "thinkingOff"])?;
    Some(Message {
        text: value["text"].as_str().filter(|text| !text.is_empty())?.into(),
        files: value["files"].as_array()?.iter().map(|file| file.as_str().map(String::from)).collect::<Option<_>>()?,
        model: match &value["model"] { Value::Null => None, model => Some(crate::files::reference(model)?) },
        thinking_off: value["thinkingOff"].as_bool()?,
    })
}

#[tauri::command]
pub(crate) async fn chat_turn(
    app: AppHandle,
    binding: String,
    scope_id: String,
    message: Value,
    turn: String,
    channel: Channel<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app.state::<Cache>();
        let streams = app.state::<Streams>();
        run_chat_turn(&app, &cache, &streams, binding, scope_id, (message, turn), channel)
    })
    .await
    .map_err(|_| code(Transport))?
}

fn run_chat_turn(
    app: &AppHandle,
    cache: &Cache,
    streams: &Streams,
    binding: String,
    scope_id: String,
    (message, key): (Value, String),
    channel: Channel<Value>,
) -> Result<Value, String> {
    let message = sent(&message).ok_or_else(|| code(InvalidAnswer))?;
    let mut chat = streams
        .conversation
        .try_lock()
        .map_err(|_| code(ServiceError::OperationRefused))?;
    let location = cache.scoped(app, &binding, &scope_id)?;
    let origin = (location.folder.clone(), location.endpoint.clone(), scope_id.clone());
    if chat.origin.as_ref().is_some_and(|previous| previous != &origin) {
        return Err(crate::changed());
    }
    let files = crate::files::message(app, cache, &location, &scope_id, &message.files)?;
    chat.origin = Some(origin);
    let turn = service::request_id();
    let cancel = json!({"schemaVersion":1,"scopeId":scope_id,"turnId":turn});
    let mut input = cancel.clone();
    let mut history = chat.messages.clone();
    history.extend(files);
    history.push(json!({"role":"user","content":message.text}));
    input["messages"] = json!(history);
    if let Some(reference) = message.model {
        input["reference"] = reference;
    }
    if message.thinking_off {
        input["reasoning"] = json!("off");
    }
    if let Some(lang) = &location.language {
        input["language"] = json!(lang);
    }
    *streams.current.lock().map_err(|_| code(Transport))? = Some((location.clone(), cancel, key));
    let answer = exchange(&location, &input, false, |batch| {
        let mut output = Vec::new();
        for event in batch {
            let mut checked = chat_event(&event).ok_or(InvalidAnswer)?;
            if checked["kind"] == "approval.requested" {
                let id = identity(&checked["approvalId"]).ok_or(InvalidAnswer)?;
                let revision = count(&checked["revision"]).ok_or(InvalidAnswer)?;
                match crate::cards::inspect(app, cache, &location, &scope_id, id, Some(revision), event.get("preview")) {
                    Ok(view) => {
                        checked["summary"] = view["summary"].clone();
                        checked["view"] = view;
                    }
                    Err(reason) => checked["cardError"] = json!(reason),
                }
            }
            // The renderer needs the original turn id even if the final frame never arrives.
            if checked["kind"] == "work" {
                checked["turnId"] = json!(turn);
            }
            output.push(checked);
            match event["kind"].as_str() {
                Some("compacted") => history = event["messages"].as_array().ok_or(InvalidAnswer)?.clone(),
                Some("message") => history.push(event["message"].clone()),
                _ => {}
            }
        }
        streams.push(&channel, output, None)
    });
    *streams.current.lock().map_err(|_| code(Transport))? = None;
    match cache.check(&app, &location, answer)? {
        Answer::Refused(reason) => Err(reason),
        Answer::Done(result) => {
            let done = turn_result(&result, &turn).ok_or_else(|| code(InvalidAnswer))?;
            chat.messages = history;
            Ok(done)
        }
    }
}

fn steer_id(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| (1..=64).contains(&text.len())
        && text.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')))
}

fn steer_state(result: &Value, turn: &Value, id: &str) -> Option<String> {
    strict(result, &["schemaVersion", "turnId", "steerId", "state"])?;
    if result["schemaVersion"] != 1 || result["turnId"] != *turn || result["steerId"] != id { return None; }
    match result["state"].as_str()? {
        state @ ("queued" | "not-running" | "full") => Some(state.into()),
        _ => None,
    }
}

/// The open turn a message was written for: `turn` is the window's own key of it, so a late message never joins the next turn.
fn steer_target<T: Clone>(open: &Option<(T, Value, String)>, turn: &str) -> Option<(T, Value)> {
    open.as_ref().filter(|(_, _, key)| key == turn).map(|(location, input, _)| (location.clone(), input.clone()))
}

/// Adds the person's message to the open turn. The turn itself says whether it joined (`message` with this id) or came back (`steer.returned`).
#[tauri::command(async)]
pub(crate) fn steer_turn(
    app: AppHandle,
    cache: State<'_, Cache>,
    streams: State<'_, Streams>,
    binding: String,
    scope_id: String,
    turn: String,
    id: String,
    text: String,
) -> Result<String, String> {
    let selected = cache.scoped(&app, &binding, &scope_id)?;
    if steer_id(&json!(id)).is_none() || text.is_empty() { return Err(code(InvalidAnswer)); }
    let Some((location, mut input)) = steer_target(&*streams.current.lock().map_err(|_| code(Transport))?, &turn) else {
        return Ok("not-running".into());
    };
    if !location.same_service(&selected) || input["scopeId"] != scope_id {
        return Err(crate::changed());
    }
    input["steerId"] = json!(id);
    input["content"] = json!(text);
    let result = cache.read(&app, &location, "steerChatTurn", input.clone())?;
    steer_state(&result, &input["turnId"], &id).ok_or_else(|| code(InvalidAnswer))
}

// Neither MCP notice diagnoses nor the provider's free text classify a turn.
fn turn_result(result: &Value, turn: &str) -> Option<Value> {
    let mut fields = vec!["schemaVersion","turnId","finish","note","rounds","toolCalls","answer","answerBytes",
        "replayed","recorded","notices","steer"];
    if result.get("reason").is_some() { fields.push("reason"); }
    strict(result, &fields)?;
    count(&result["rounds"])?;
    count(&result["toolCalls"])?;
    count(&result["answerBytes"])?;
    result["replayed"].as_bool()?;
    result["recorded"].as_bool()?;
    let finish = result["finish"].as_str()?;
    if result["schemaVersion"] != 1 || result["turnId"] != turn
        || !matches!(finish, "stop" | "length" | "cancelled" | "error") { return None; }
    let reason = match result.get("reason") {
        None => None,
        Some(v) if finish == "error" => match v.as_str()? {
            "unknown" => Some("unknown"),
            r @ ("offline" | "provider-quota" | "provider-error" | "login-required") if result["replayed"] == false => Some(r),
            _ => return None,
        },
        _ => return None,
    };
    let note = result.get("note")?;
    let answer = result.get("answer")?;
    if !note.is_null() && note.as_str()?.encode_utf16().count() > 4096
        || !answer.is_null() && answer.as_str()?.len() > 262_144
        || result["notices"].as_array()?.len() > 32 { return None; }
    let steer = &result["steer"];
    strict(steer, &["joined","returned"])?;
    for key in ["joined","returned"] {
        let ids = steer[key].as_array()?;
        if ids.len() > 16 { return None; }
        for id in ids { steer_id(id)?; }
    }
    Some(json!({"kind":"done","finish":finish,"note":note,"reason":reason,"steer":steer}))
}

#[tauri::command(async)]
pub(crate) fn cancel_turn(
    app: AppHandle,
    cache: State<'_, Cache>,
    streams: State<'_, Streams>,
    binding: String,
    scope_id: String,
) -> Result<String, String> {
    let selected = cache.scoped(&app, &binding, &scope_id)?;
    let Some((location, input, _)) = streams.current.lock().map_err(|_| code(Transport))?.clone() else {
        return Ok("not-running".into());
    };
    if !location.same_service(&selected) || input["scopeId"] != scope_id {
        return Err(crate::changed());
    }
    match cache.check(&app, &location, location.ask("cancelChatTurn", input.clone()))? {
        Answer::Refused(reason) => Err(reason),
        Answer::Done(value)
            if value["turnId"] == input["turnId"]
                && matches!(value["state"].as_str(), Some("cancelling" | "not-running")) =>
        {
            Ok(value["state"].as_str().unwrap().into())
        }
        _ => Err(code(InvalidAnswer)),
    }
}

#[tauri::command]
pub(crate) async fn follow(
    app: AppHandle,
    binding: String,
    scope_id: String,
    position: Option<String>,
    channel: Channel<Value>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app.state::<Cache>();
        let streams = app.state::<Streams>();
        run_follow(&app, &cache, &streams, binding, scope_id, position, channel)
    })
    .await
    .map_err(|_| code(Transport))?
}

struct Subscription {
    input: Value,
    can_resume: bool,
}
impl Subscription {
    fn new(scope: String, position: Option<String>) -> Self {
        Self {
            input: json!({"schemaVersion":1,"scopeId":scope,"position":position}),
            can_resume: true,
        }
    }

    fn delivered(&mut self, position: &Value) {
        self.input["position"] = position.clone();
        self.can_resume = true;
    }

    fn reconnect(&mut self, error: &ServiceError) -> bool {
        *error == Transport && std::mem::take(&mut self.can_resume)
    }
}

fn idle_limit(follow: bool, limits: Limits) -> Duration {
    limits.response_timeout + Duration::from_millis(if follow { HEARTBEAT_MS } else { 0 })
}

fn run_follow(
    app: &AppHandle,
    cache: &Cache,
    streams: &Streams,
    binding: String,
    scope_id: String,
    position: Option<String>,
    channel: Channel<Value>,
) -> Result<String, String> {
    let _active = streams
        .following
        .try_lock()
        .map_err(|_| code(ServiceError::OperationRefused))?;
    let mut cursor = Subscription::new(scope_id.clone(), position);
    loop {
        let location = cache.scoped(app, &binding, &scope_id)?;
        let timeout = location.limits.response_timeout;

        let result = exchange(&location, &cursor.input.clone(), true, |batch| {
            let last = batch.last().ok_or(InvalidAnswer)?["position"].clone();
            streams.push(&channel, batch, Some(timeout))?;
            cursor.delivered(&last);
            Ok(())
        });
        match result {
            Err(ref e) if cursor.reconnect(e) => {
                cache.invalidate(&location);
                streams
                    .push(&channel, vec![json!({"type":"disconnected"})], Some(timeout))
                    .map_err(code)?;
            }
            other => {
                return match cache.check(&app, &location, other)? {
                    Answer::Refused(reason) => Err(reason),
                    Answer::Done(result) => match result["end"].as_str() {
                        Some(end @ ("denied" | "stopping")) => Ok(end.into()),
                        _ => Err(code(InvalidAnswer)),
                    },
                }
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn receive(frames: Vec<Value>, close: bool) -> Result<Answer, ServiceError> {
        let (mut writer, mut reader) = UnixStream::pair().unwrap();
        for frame in frames {
            let bytes = frame.to_string();
            writer.write_all(&(bytes.len() as u32).to_be_bytes()).unwrap();
            writer.write_all(bytes.as_bytes()).unwrap();
        }
        if close {
            writer.shutdown(std::net::Shutdown::Write).unwrap();
        }
        read_stream(
            &mut reader,
            "r",
            false,
            Limits {
                response_timeout: Duration::from_millis(10),
                response_max_bytes: 512,
                ..Limits::BOOTSTRAP
            },
            || false,
            |_| Ok(()),
        )
    }

    #[test]
    fn correlation_bounds_and_single_final_answer() {
        let event = json!({"schemaVersion":35,"requestId":"r","kind":"event","sequence":0,"events":[{"kind":"text","text":"test"}]});
        let end = json!({"schemaVersion":35,"requestId":"r","ok":false,"error":{"code":"TEST","category":"error","params":{}}});
        assert_eq!(
            receive(vec![event.clone(), end.clone()], true),
            Ok(Answer::Refused("TEST".into()))
        );
        for (field, value) in [
            ("sequence", json!(1)),
            ("requestId", json!("wrong")),
            ("events", json!([])),
            ("events", json!([{"kind":"unknown"}])),
            ("extra", json!("unexpected")),
        ] {
            let mut invalid = event.clone();
            invalid[field] = value;
            assert_eq!(
                receive(vec![invalid, end.clone()], true),
                Err(ServiceError::InvalidAnswer)
            );
        }
        let mut oversized = event.clone();
        oversized["events"] = json!([{"kind":"text","text":"a".repeat(512)}]);
        assert_eq!(receive(vec![oversized, end.clone()], true), Err(ServiceError::ResponseLimit));
        for bytes in [&[0u8,0,0,0][..], &[0,0,0,1,255], &[0,0,0,3,123,125], &[0,0], &[0,0,2,1]] {
            let (mut writer,mut reader) = UnixStream::pair().unwrap();
            std::io::Write::write_all(&mut writer,bytes).unwrap();
            writer.shutdown(std::net::Shutdown::Write).unwrap();
            let limits = Limits { response_max_bytes:512, ..Limits::BOOTSTRAP };
            assert!(read_stream(&mut reader,"r",false,limits,||false,|_|Ok(())).is_err());
        }
        assert!(receive(vec![event], true).is_err());
        assert!(receive(vec![end.clone(), end.clone()], true).is_err());
        assert!(receive(vec![end], false).is_err());
    }

    #[test]
    fn strips_decision_authority_and_probes_before_breaking_silence() {
        let tool = json!({"kind":"message","message":{"role":"tool","toolCallId":"c","name":"propose_work","content":"receipt"}});
        assert_eq!(chat_event(&tool).unwrap()["message"], json!({"role":"tool","content":"receipt"}));
        let mut result = json!({"schemaVersion":1,"turnId":"t","finish":"error","note":"401","answer":null,
            "rounds":1,"toolCalls":0,"answerBytes":0,"recorded":false,"replayed":false,"notices":[{"diagnosis":"private"}],"steer":{"joined":["s"],"returned":[]}});
        for reason in ["offline","provider-error","provider-quota","login-required","unknown"] {
            result["reason"] = json!(reason);
            let checked = turn_result(&result,"t").unwrap();
            assert_eq!(checked["reason"], reason);
            assert!(!checked.to_string().contains("private"));
            assert_eq!(checked["steer"]["joined"][0],"s");
        }
        for (field,value) in [("reason",json!("bad")),("finish",json!("stop")),("note",json!("🔷".repeat(2049))),
            ("steer",json!({"joined":["bad id"],"returned":[]})),("answer",json!("x".repeat(262145)))] {
            let mut bad = result.clone();
            bad[field] = value;
            assert!(turn_result(&bad,"t").is_none());
        }
        let queued = json!({"schemaVersion":1,"turnId":"t","steerId":"s","state":"queued"});
        assert_eq!(steer_state(&queued, &json!("t"), "s"), Some("queued".into()));
        for (turn, id, state) in [("x","s","queued"),("t","x","queued"),("t","s","other")] {
            let mut bad = queued.clone();
            bad["state"] = json!(state);
            assert!(steer_state(&bad, &json!(turn), id).is_none());
        }
        let open = Some(((), json!({"turnId":"t"}), "window-b".to_owned()));
        assert_eq!(steer_target(&open, "window-b"), Some(((), json!({"turnId":"t"}))));
        assert_eq!(steer_target(&open, "window-a"), None, "a message written for a finished turn must not reach the next one");
        assert_eq!(steer_target::<()>(&None, "window-a"), None);
        for bad in ["", "a b", "ş"] { assert!(steer_id(&json!(bad)).is_none()); }
        let message = json!({"text":"hi","files":["a"],"model":null,"thinkingOff":false});
        assert!(sent(&message).is_some_and(|m| m.model.is_none() && m.files == ["a"]));
        for (key, value) in [("text", json!("")), ("files", json!([1])), ("model", json!({"modelId":"m"})), ("fullAccess", json!(true))] {
            let mut bad = message.clone();
            bad[key] = value;
            assert!(sent(&bad).is_none(), "{key}");
        }
        result["replayed"] = json!(true);
        result["reason"] = json!("offline");
        assert!(turn_result(&result,"t").is_none());
        let approval = json!({"kind":"approval.requested","callId":"c","approvalId":"a","revision":1,"summary":"check","preview":"","expiresAt":2,
            "requiredAssurance":"turn-bound","decisionCapability":"X".repeat(43)});
        let checked = chat_event(&approval).unwrap();
        assert_eq!(checked["approvalId"], "a");
        assert_eq!(checked["requiredAssurance"], "turn-bound");
        assert!(checked.get("decisionCapability").is_none());
        assert!(checked.get("summary").is_none() && checked.get("preview").is_none());
        let (_peer, mut reader) = UnixStream::pair().unwrap();
        let mut probes = 0;
        let result = read_stream(
            &mut reader,
            "r",
            false,
            Limits {
                response_timeout: Duration::from_millis(5),
                ..Limits::BOOTSTRAP
            },
            || {
                probes += 1;
                probes == 2
            },
            |_| Ok(()),
        );
        assert_eq!(probes, 4);
        assert_eq!(result, Err(ServiceError::TurnUnknown));
        let fields = include_str!("../../../../src/platform/core/config-fields/internal/fields.ts");
        assert!(fields.contains(&format!("heartbeatMs: persistedInteger().min(100).max({HEARTBEAT_MS})")));
    }

    #[test]
    fn slow_renderer_stalls_chat_without_loss_and_releases_a_subscription() {
        let streams = Streams::default();
        let (tx, rx) = mpsc::channel();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                tx.send(serde_json::from_str::<Value>(&text).unwrap()).unwrap();
            }
            Ok(())
        });
        std::thread::scope(|scope| {
            let producer = scope.spawn(|| {
                for n in 0..2 {
                    streams.push(&channel, vec![json!({"n":n})], None).unwrap();
                }
            });
            for n in 0..2 {
                let frame = rx.recv_timeout(Duration::from_secs(2)).unwrap();
                assert_eq!(frame["events"][0]["n"], n);
                assert!(rx.try_recv().is_err());
                streams
                    .receipts
                    .lock()
                    .unwrap()
                    .remove(frame["receipt"].as_str().unwrap())
                    .unwrap()
                    .send(())
                    .unwrap();
            }
            producer.join().unwrap();
        });
        assert_eq!(
            streams.push(&channel, vec![], Some(Duration::from_millis(5))),
            Err(Transport)
        );
        assert!(streams.receipts.lock().unwrap().is_empty());
    }
    #[test]
    fn follow_resumes_only_after_acknowledgement_and_bounds_failed_reconnects() {
        let mut cursor = Subscription::new("scope".into(), None);
        let position = format!("{}.1.{}", "a".repeat(32), "f".repeat(16));
        let event = json!({"type":"heartbeat","position":position});
        assert!(surface_event(&event).is_some());
        cursor.delivered(&event["position"]);
        assert!(cursor.reconnect(&Transport));
        assert_eq!(cursor.input["position"], position);
        assert!(!cursor.reconnect(&Transport));
        cursor.delivered(&event["position"]);
        assert!(!cursor.reconnect(&InvalidAnswer));
        assert!(cursor.reconnect(&Transport));
        assert_eq!(idle_limit(true, Limits::BOOTSTRAP), Duration::from_secs(70));
    }
}
