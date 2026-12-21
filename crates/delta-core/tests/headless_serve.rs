//! End-to-end check of the headless control plane as a stand-alone process.
//!
//! Docker is not available here, so this runs the same binary a container would
//! (`delta-headless serve`) against a temporary state directory and talks to it
//! over a real TCP socket: health, Inbox, bearer refusal and the SSE headers.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Command, Stdio};
use std::time::Duration;

fn exchange(address: &str, request: &str) -> (u16, String, String) {
    let mut stream = TcpStream::connect(address).expect("connect to the control plane");
    stream
        .set_read_timeout(Some(Duration::from_secs(15)))
        .unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    stream.flush().unwrap();

    let mut reader = BufReader::new(stream);
    let mut status = String::new();
    reader.read_line(&mut status).unwrap();
    let code = status
        .split_whitespace()
        .nth(1)
        .unwrap_or("0")
        .parse::<u16>()
        .unwrap();
    let mut headers = String::new();
    let mut content_length = None;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        if line == "\r\n" || line.is_empty() {
            break;
        }
        if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            content_length = value.trim().parse::<usize>().ok();
        }
        headers.push_str(&line.to_ascii_lowercase());
    }
    let mut body = String::new();
    match content_length {
        Some(length) => {
            let mut bytes = vec![0_u8; length];
            let _ = reader.read_exact(&mut bytes);
            body = String::from_utf8_lossy(&bytes).into_owned();
        }
        None => {
            let _ = reader.read_to_string(&mut body);
        }
    }
    (code, headers, body)
}

#[test]
fn serve_answers_the_control_plane_as_a_standalone_process() {
    let state = tempfile::tempdir().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_delta-headless"))
        .args([
            "serve",
            "--state-dir",
            state.path().to_str().unwrap(),
            "--http-port",
            "0",
            "--http-token",
            "secret",
            "--seconds",
            "60",
        ])
        .stdout(Stdio::piped())
        .spawn()
        .expect("start delta-headless serve");

    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .expect("read the serve banner");
    let banner: serde_json::Value = serde_json::from_str(&line).expect("serve prints JSON");
    assert_eq!(banner["ok"], true, "{banner}");
    let address = banner["address"].as_str().expect("address").to_string();
    assert!(address.starts_with("127.0.0.1:"), "{address}");

    let (code, _, body) = exchange(
        &address,
        "GET /healthz HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nConnection: close\r\n\r\n",
    );
    assert_eq!(code, 200);
    assert!(body.contains("\"ok\":true"), "{body}");

    let (code, _, body) = exchange(
        &address,
        "GET /inbox HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nConnection: close\r\n\r\n",
    );
    assert_eq!(code, 200);
    assert!(body.contains("\"ok\":true"), "{body}");

    // The generic control endpoint a Web client uses reaches the same Runtime ports.
    let post_control = |payload: &str| {
        let request = format!(
            "POST /control HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        );
        exchange(&address, &request)
    };
    let (code, _, body) = post_control(r#"{"op":"sessions.list"}"#);
    assert_eq!(code, 200);
    assert!(body.contains("\"ok\":true"), "{body}");
    assert!(body.contains("\"sessions\""), "{body}");

    let (code, _, body) = post_control(r#"{"op":"projects.list"}"#);
    assert_eq!(code, 200);
    assert!(body.contains("\"projects\""), "{body}");

    let (code, _, body) = post_control(r#"{"op":"egress.settings"}"#);
    assert_eq!(code, 200);
    assert!(body.contains("\"ok\":true"), "{body}");

    // A2A discovery is public; the JSON-RPC endpoint uses the same bearer token.
    let (code, _, body) = exchange(
        &address,
        "GET /.well-known/agent-card.json HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
    );
    assert_eq!(code, 200);
    assert!(body.contains("\"name\":\"Delta\""), "{body}");

    let a2a = r#"{"jsonrpc":"2.0","id":1,"method":"GetTask","params":{"id":"missing"}}"#;
    let request = format!(
        "POST /a2a HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{a2a}",
        a2a.len()
    );
    let (code, _, body) = exchange(&address, &request);
    assert_eq!(code, 200);
    assert!(body.contains("-32001"), "{body}");

    let (code, _, _) = exchange(
        &address,
        "GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
    );
    assert_eq!(code, 401);

    let (code, headers, _) = exchange(
        &address,
        "GET /events HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret\r\nConnection: close\r\n\r\n",
    );
    assert_eq!(code, 200);
    assert!(
        headers.contains("content-type: text/event-stream"),
        "{headers}"
    );

    let _ = child.kill();
    let _ = child.wait();
}
