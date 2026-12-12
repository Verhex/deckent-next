//! Client of the installed deckent runtime service over its existing Unix socket (protocol v33, `desktop` label).
//! The socket path and every answer stay in Rust: the renderer only receives the JSON text of a result.

use std::io::{Read, Write};
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const PROTOCOL_VERSION: u32 = 33;
/// The service's closed `desktop` allow list (`RUNTIME_SERVICE_DESKTOP_OPERATIONS`); the service enforces it again.
pub const DESKTOP_OPERATIONS: [&str; 17] = [
    "describeService", "listProjects", "chatTurn", "cancelChatTurn", "steerChatTurn", "listApprovals", "inspectApproval", "inspectRun",
    "inspectInventory", "inspectRunProposal", "inspectWorkers", "followSurfaceEvents", "inspectTargetQueue", "listTargetQueue",
    "findWorkspaceFiles", "attachWorkspaceFile", "requestRunCancellation",
];
/// The service's own defaults (`service.responseMaxBytes`, `service.responseTimeoutMs`); a larger configured answer is refused here, never cut.
const RESPONSE_MAX_BYTES: u32 = 1_048_576;
const RESPONSE_TIMEOUT: Duration = Duration::from_millis(10_000);

/// Typed failures; the renderer maps each code to a catalog line.
#[derive(Debug, PartialEq, Eq)]
pub enum ServiceError {
    Unconfigured,
    UnsafeEndpoint,
    OperationRefused,
    Transport,
}
impl ServiceError {
    pub fn code(&self) -> &'static str {
        match self {
            ServiceError::Unconfigured => "DESKTOP_SERVICE_UNCONFIGURED",
            ServiceError::UnsafeEndpoint => "LOCAL_RUNTIME_ENDPOINT_UNSAFE",
            ServiceError::OperationRefused => "RUNTIME_SERVICE_CHANNEL_REFUSED",
            ServiceError::Transport => "LOCAL_RUNTIME_TRANSPORT",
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

/// One request per connection (the service's rule): one length-prefixed frame out, half-close, one frame back, then EOF.
pub fn request(endpoint: &str, operation: &str, input: &str) -> Result<String, ServiceError> {
    let id = request_id();
    let body = envelope(operation, input, &id)?;
    let transport = |_| ServiceError::Transport;
    let mut stream = UnixStream::connect(Path::new(endpoint)).map_err(transport)?;
    stream.set_read_timeout(Some(RESPONSE_TIMEOUT)).map_err(transport)?;
    stream.set_write_timeout(Some(RESPONSE_TIMEOUT)).map_err(transport)?;
    let length = u32::try_from(body.len()).map_err(|_| ServiceError::Transport)?;
    stream.write_all(&length.to_be_bytes()).and_then(|()| stream.write_all(body.as_bytes())).map_err(transport)?;
    stream.shutdown(std::net::Shutdown::Write).map_err(transport)?;
    let mut prefix = [0u8; 4];
    stream.read_exact(&mut prefix).map_err(transport)?;
    let size = u32::from_be_bytes(prefix);
    if size == 0 || size > RESPONSE_MAX_BYTES { return Err(ServiceError::Transport); }
    let mut answer = vec![0u8; size as usize];
    stream.read_exact(&mut answer).map_err(transport)?;
    // Exactly one frame: anything after it is a protocol fault, never a second answer.
    if stream.read(&mut prefix).map_err(transport)? != 0 { return Err(ServiceError::Transport); }
    let text = String::from_utf8(answer).map_err(|_| ServiceError::Transport)?;
    // Correlation: the answer names this request (the renderer parses the rest strictly).
    if !text.contains(&format!(r#""requestId":"{id}""#)) { return Err(ServiceError::Transport); }
    Ok(text)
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
    fn refuses_what_the_desktop_may_not_send_and_endpoints_of_another_shape() {
        assert_eq!(envelope("setSecret", "{}", "r"), Err(ServiceError::OperationRefused));
        assert_eq!(envelope("decideApproval", "{}", "r"), Err(ServiceError::OperationRefused));
        assert_eq!(envelope("describeService", "{}", "r").unwrap(),
            r#"{"schemaVersion":33,"requestId":"r","operation":"describeService","channel":"desktop","input":{}}"#);
        assert_eq!(endpoint_from(None), Err(ServiceError::Unconfigured));
        for path in ["/home/user/runtime.sock", "/tmp/dk-0-abc/s", "/tmp/dk-1000-../s"] {
            assert_eq!(endpoint_from(Some(path.into())), Err(ServiceError::UnsafeEndpoint));
        }
    }
}
