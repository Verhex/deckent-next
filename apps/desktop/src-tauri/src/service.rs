//! Client of the installed deckent runtime service over its existing Unix socket (protocol v33, `desktop` label).
//! The socket path and every answer stay in Rust: an answer is parsed and checked here, and the renderer only receives checked values.

use std::io::{Read, Write};
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use crate::json::{self, Json};

pub const PROTOCOL_VERSION: u32 = 33;
/// The service's closed `desktop` allow list (`RUNTIME_SERVICE_DESKTOP_OPERATIONS`); the service enforces it again.
pub const DESKTOP_OPERATIONS: [&str; 17] = [
    "describeService", "listProjects", "chatTurn", "cancelChatTurn", "steerChatTurn", "listApprovals", "inspectApproval", "inspectRun",
    "inspectInventory", "inspectRunProposal", "inspectWorkers", "followSurfaceEvents", "inspectTargetQueue", "listTargetQueue",
    "findWorkspaceFiles", "attachWorkspaceFile", "requestRunCancellation",
];
/// The socket limits a request is read with: the service's configured `service.responseMaxBytes`, `headerTimeoutMs` (connect and send)
/// and `responseTimeoutMs` (each read), as `describeService` reports them in `limits`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits { pub response_max_bytes: u32, pub header_timeout: Duration, pub response_timeout: Duration }
impl Limits {
    /// Only the first `describeService` (which reports the real limits) is read with this bound: 64 KiB covers a descriptor many times
    /// over, and 10 s is the service's own default header and response timeout; every other request uses the described limits.
    pub const BOOTSTRAP: Limits = Limits { response_max_bytes: 65_536, header_timeout: Duration::from_millis(10_000), response_timeout: Duration::from_millis(10_000) };
    /// The `limits` member of a `describeService` result; None when the service does not report them (it is then not a v33 service).
    pub fn described(result: &Json) -> Option<Limits> {
        let limits = result.get("limits")?;
        let number = |name: &str| limits.get(name).and_then(Json::count).filter(|value| *value > 0);
        Some(Limits { response_max_bytes: u32::try_from(number("responseMaxBytes")?).ok()?,
            header_timeout: Duration::from_millis(number("headerTimeoutMs")?), response_timeout: Duration::from_millis(number("responseTimeoutMs")?) })
    }
}

/// Typed failures; the renderer maps each code to a catalog line.
#[derive(Debug, PartialEq, Eq)]
pub enum ServiceError {
    Unconfigured,
    UnsafeEndpoint,
    OperationRefused,
    Transport,
    /// The answer is not a well-formed v33 response to this request (or not a usable result): never shown as status.
    InvalidAnswer,
}
impl ServiceError {
    pub fn code(&self) -> &'static str {
        match self {
            ServiceError::Unconfigured => "DESKTOP_SERVICE_UNCONFIGURED",
            ServiceError::UnsafeEndpoint => "LOCAL_RUNTIME_ENDPOINT_UNSAFE",
            ServiceError::OperationRefused => "RUNTIME_SERVICE_CHANNEL_REFUSED",
            ServiceError::Transport => "LOCAL_RUNTIME_TRANSPORT",
            ServiceError::InvalidAnswer => "DESKTOP_SERVICE_ANSWER_INVALID",
        }
    }
}

/// The endpoint the launcher names (`DECKENT_RUNTIME_ENDPOINT`) must have the service's shape `/tmp/dk-<uid>-<64 hex>/s`, a 0700
/// parent and a socket, both owned by this user; anything else is refused before connecting.
pub fn endpoint_from(value: Option<String>) -> Result<String, ServiceError> {
    let value = value.filter(|text| !text.is_empty()).ok_or(ServiceError::Unconfigured)?;
    let uid = std::fs::metadata("/proc/self").map_err(|_| ServiceError::UnsafeEndpoint)?.uid();
    let parent = value.strip_suffix("/s").ok_or(ServiceError::UnsafeEndpoint)?;
    let hash = parent.strip_prefix(&format!("/tmp/dk-{uid}-")).ok_or(ServiceError::UnsafeEndpoint)?;
    if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) {
        return Err(ServiceError::UnsafeEndpoint);
    }
    let directory = std::fs::symlink_metadata(parent).map_err(|_| ServiceError::UnsafeEndpoint)?;
    let socket = std::fs::symlink_metadata(&value).map_err(|_| ServiceError::UnsafeEndpoint)?;
    let safe = directory.is_dir() && directory.uid() == uid && directory.permissions().mode() & 0o777 == 0o700
        && socket.file_type().is_socket() && socket.uid() == uid;
    if safe { Ok(value) } else { Err(ServiceError::UnsafeEndpoint) }
}

static NEXT: AtomicU64 = AtomicU64::new(0);
fn request_id() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0);
    format!("desktop-{}-{nanos}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))
}

/// The envelope of one allow-listed operation; `input` is already JSON. Bounded results are not sent from here yet (no caller).
pub fn envelope(operation: &str, input: &str, request_id: &str) -> Result<String, ServiceError> {
    if !DESKTOP_OPERATIONS.contains(&operation) || operation == "followSurfaceEvents" || operation == "chatTurn" {
        return Err(ServiceError::OperationRefused);
    }
    Ok(format!(r#"{{"schemaVersion":{PROTOCOL_VERSION},"requestId":"{request_id}","operation":"{operation}","channel":"desktop","input":{input}}}"#))
}

/// A checked answer: the result of a successful request, or the service's typed refusal code.
#[derive(Debug, PartialEq)]
pub enum Answer { Done(Json), Refused(String) }

/// The answer frame must be one v33 response object naming this request: `ok: true` with a `result`, or `ok: false` with a code.
pub fn answer(text: &str, request_id: &str) -> Result<Answer, ServiceError> {
    let invalid = ServiceError::InvalidAnswer;
    let frame = json::parse(text).ok_or(ServiceError::InvalidAnswer)?;
    if frame.get("schemaVersion").and_then(Json::count) != Some(u64::from(PROTOCOL_VERSION)) || frame.get("requestId").and_then(Json::text) != Some(request_id) {
        return Err(invalid);
    }
    match frame.get("ok") {
        Some(Json::Bool(true)) => match frame.get("result") { Some(result @ Json::Object(_)) => Ok(Answer::Done(result.clone())), _ => Err(invalid) },
        Some(Json::Bool(false)) => {
            let code = frame.get("error").and_then(|error| error.get("code")).and_then(Json::text).ok_or(ServiceError::InvalidAnswer)?;
            let typed = !code.is_empty() && code.len() <= 128 && code.bytes().all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_');
            if typed { Ok(Answer::Refused(code.to_string())) } else { Err(invalid) }
        }
        _ => Err(invalid),
    }
}

/// The status the window shows from a `describeService` result: instance and start time are required, the build commit is optional.
/// Returned as JSON text built here from checked values.
pub fn describe_status(result: &Json) -> Result<String, ServiceError> {
    let instance = result.get("instanceId").and_then(Json::text).filter(|text| !text.is_empty()).ok_or(ServiceError::InvalidAnswer)?;
    let started = result.get("startedAt").and_then(Json::count).ok_or(ServiceError::InvalidAnswer)?;
    let commit = match result.get("build").and_then(|build| build.get("sourceCommit")) {
        None => None,
        Some(value) => Some(value.text().filter(|text| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_hexdigit())).ok_or(ServiceError::InvalidAnswer)?),
    };
    Ok(format!(r#"{{"instanceId":{},"startedAt":{started},"sourceCommit":{}}}"#, json::quote(instance), commit.map_or("null".to_string(), json::quote)))
}

/// Connect within the header timeout: a blocking Unix connect can wait on a full backlog, so it runs on a helper thread whose late
/// result is dropped.
fn connect(endpoint: &str, timeout: Duration) -> Result<UnixStream, ServiceError> {
    let (sender, receiver) = mpsc::channel();
    let path = endpoint.to_string();
    std::thread::spawn(move || { let _ = sender.send(UnixStream::connect(Path::new(&path))); });
    receiver.recv_timeout(timeout).map_err(|_| ServiceError::Transport)?.map_err(|_| ServiceError::Transport)
}

/// One request per connection (the service's rule): one length-prefixed frame out, half-close, one frame back, then EOF.
pub fn request(endpoint: &str, operation: &str, input: &str, limits: Limits) -> Result<Answer, ServiceError> {
    let id = request_id();
    let body = envelope(operation, input, &id)?;
    let transport = |_| ServiceError::Transport;
    let mut stream = connect(endpoint, limits.header_timeout)?;
    stream.set_read_timeout(Some(limits.response_timeout)).map_err(transport)?;
    stream.set_write_timeout(Some(limits.header_timeout)).map_err(transport)?;
    let length = u32::try_from(body.len()).map_err(|_| ServiceError::Transport)?;
    stream.write_all(&length.to_be_bytes()).and_then(|()| stream.write_all(body.as_bytes())).map_err(transport)?;
    stream.shutdown(std::net::Shutdown::Write).map_err(transport)?;
    let mut prefix = [0u8; 4];
    stream.read_exact(&mut prefix).map_err(transport)?;
    let size = u32::from_be_bytes(prefix);
    if size == 0 || size > limits.response_max_bytes { return Err(ServiceError::Transport); }
    let mut frame = vec![0u8; size as usize];
    stream.read_exact(&mut frame).map_err(transport)?;
    // Exactly one frame: anything after it is a protocol fault, never a second answer.
    if stream.read(&mut prefix).map_err(transport)? != 0 { return Err(ServiceError::Transport); }
    answer(&String::from_utf8(frame).map_err(|_| ServiceError::InvalidAnswer)?, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allow_list_matches_the_service_list() {
        let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../src/engine/core/runtime/internal/service-protocol.ts")).unwrap();
        let start = source.find("RUNTIME_SERVICE_DESKTOP_OPERATIONS: readonly RuntimeServiceOperation[] = Object.freeze([").unwrap();
        let list = &source[start..start + source[start..].find("]);").unwrap()];
        let names: Vec<&str> = list.split('\'').skip(1).step_by(2).collect();
        assert_eq!(names, DESKTOP_OPERATIONS.to_vec());
    }

    #[test]
    fn refuses_what_the_desktop_may_not_send_endpoints_of_another_shape_and_unchecked_answers() {
        assert_eq!(envelope("setSecret", "{}", "r"), Err(ServiceError::OperationRefused));
        assert_eq!(envelope("decideApproval", "{}", "r"), Err(ServiceError::OperationRefused));
        assert_eq!(envelope("describeService", "{}", "r").unwrap(),
            r#"{"schemaVersion":33,"requestId":"r","operation":"describeService","channel":"desktop","input":{}}"#);
        assert_eq!(endpoint_from(None), Err(ServiceError::Unconfigured));
        for path in ["/home/user/runtime.sock", "/tmp/dk-0-abc/s", "/tmp/dk-1000-../s"] {
            assert_eq!(endpoint_from(Some(path.into())), Err(ServiceError::UnsafeEndpoint));
        }
        let described = |text: &str| Limits::described(&json::parse(text).unwrap());
        assert_eq!(described(r#"{"startedAt":1,"limits":{"responseMaxBytes":2048,"headerTimeoutMs":500,"responseTimeoutMs":700},"processId":9}"#),
            Some(Limits { response_max_bytes: 2048, header_timeout: Duration::from_millis(500), response_timeout: Duration::from_millis(700) }));
        assert_eq!(described(r#"{"startedAt":1}"#), None);
        assert_eq!(described(r#"{"limits":{"responseMaxBytes":0,"headerTimeoutMs":1,"responseTimeoutMs":1}}"#), None);
        // The frame: version, this request's id and a result object, or a typed refusal; anything else is never status.
        let ok = r#"{"schemaVersion":33,"requestId":"r1","ok":true,"result":{"instanceId":"i-1","startedAt":1700000000000,"build":{"sourceCommit":"ab12"}}}"#;
        let Ok(Answer::Done(result)) = answer(ok, "r1") else { panic!("valid answer refused") };
        assert_eq!(describe_status(&result).unwrap(), r#"{"instanceId":"i-1","startedAt":1700000000000,"sourceCommit":"ab12"}"#);
        assert_eq!(answer(r#"{"schemaVersion":33,"requestId":"r1","ok":false,"error":{"code":"RUNTIME_SERVICE_BUSY"}}"#, "r1"), Ok(Answer::Refused("RUNTIME_SERVICE_BUSY".into())));
        for bad in [ok.replace("\"r1\"", "\"r2\""), ok.replace(":33,", ":32,"), ok.replace("\"ok\":true", "\"ok\":1"), r#"{"schemaVersion":33,"requestId":"r1","ok":true}"#.into(),
            r#"{"schemaVersion":33,"requestId":"r1","ok":false,"error":{"code":"bad code"}}"#.into(), format!("{ok}{ok}"), "not json".into(), format!(r#"{{"x":"{ok}"}}"#)] {
            assert_eq!(answer(&bad, "r1"), Err(ServiceError::InvalidAnswer), "{bad}");
        }
        for result in [r#"{"startedAt":1}"#, r#"{"instanceId":"","startedAt":1}"#, r#"{"instanceId":"i","startedAt":-1}"#, r#"{"instanceId":"i"}"#,
            r#"{"instanceId":"i","startedAt":1,"build":{"sourceCommit":"zz"}}"#] {
            assert_eq!(describe_status(&json::parse(result).unwrap()), Err(ServiceError::InvalidAnswer), "{result}");
        }
        assert_eq!(describe_status(&json::parse(r#"{"instanceId":"i\"x","startedAt":2}"#).unwrap()).unwrap(), r#"{"instanceId":"i\"x","startedAt":2,"sourceCommit":null}"#);
        // The reader itself: exactly one well-formed value, bounded nesting, strict strings and numbers.
        assert_eq!(json::parse(r#" {"a":[1,-2.5e1,true,null],"b":"x\u00e9\ud83d\ude00\n"} "#).unwrap().get("b").and_then(Json::text), Some("xé😀\n"));
        for bad in ["", "{", r#"{"a":1}x"#, r#"{"a":01}"#, r#"{"a":"\x"}"#, r#"{"a":"\ud800"}"#, "[1,]", "{\"a\":\"\u{1}\"}", "nul", r#"{"a" 1}"#] {
            assert_eq!(json::parse(bad), None, "{bad}");
        }
        assert_eq!(json::parse(&format!("{}1{}", "[".repeat(json::MAX_DEPTH + 2), "]".repeat(json::MAX_DEPTH + 2))), None);
        assert_eq!(json::quote("a\"b\\\n\u{1}"), r#""a\"b\\\n\u0001""#);
        // Connecting is bounded too: nothing listens here, so it fails as transport, quickly.
        assert_eq!(request("/nonexistent/s", "describeService", "{}", Limits::BOOTSTRAP).err(), Some(ServiceError::Transport));
    }
}
