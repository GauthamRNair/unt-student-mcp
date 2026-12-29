//! One tool of the server, canvas_get, written in Rust to compare its speed. Not a replacement:
//! it has no sign-in and no TLS, and only talks to the stand-in site of compare.js.
use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::thread;

type Answer = Result<(u16, Vec<u8>), String>;
type Job = (String, Sender<Answer>);

/// Keeps one connection open and answers requests on it.
fn connection(port: u16) -> Sender<Job> {
    let (sender, jobs): (Sender<Job>, Receiver<Job>) = channel();
    thread::spawn(move || {
        let mut open: Option<BufReader<TcpStream>> = None;
        for (path, reply) in jobs {
            let answer = request(&mut open, port, &path);
            if answer.is_err() {
                open = None;
            }
            let _ = reply.send(answer.map_err(|error| error.to_string()));
        }
    });
    sender
}

fn request(open: &mut Option<BufReader<TcpStream>>, port: u16, path: &str) -> io::Result<(u16, Vec<u8>)> {
    if open.is_none() {
        let stream = TcpStream::connect(("127.0.0.1", port))?;
        stream.set_nodelay(true)?;
        *open = Some(BufReader::with_capacity(64 * 1024, stream));
    }
    let stream = open.as_mut().unwrap();
    let head = format!("GET {path} HTTP/1.1\r\nHost: unt.instructure.com\r\nAccept: application/json\r\nCookie: canvas=1\r\n\r\n");
    stream.get_mut().write_all(head.as_bytes())?;
    let (mut status, mut length, mut line) = (0, 0, String::new());
    loop {
        line.clear();
        if stream.read_line(&mut line)? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let text = line.trim_end();
        if text.is_empty() {
            break;
        }
        if status == 0 {
            status = text.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        } else if let Some((name, value)) = text.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse().unwrap_or(0);
            }
        }
    }
    let mut body = vec![0; length];
    stream.read_exact(&mut body)?;
    Ok((status, body))
}

fn parse((status, body): (u16, Vec<u8>)) -> Result<Value, String> {
    if status != 200 {
        return Err(format!("Canvas answered with HTTP {status}."));
    }
    let start = if body.starts_with(b"while(1);") { 9 } else { 0 };
    serde_json::from_slice(&body[start..]).map_err(|error| error.to_string())
}

fn canvas_get(connections: &[Sender<Job>; 2], path: &str) -> Result<String, String> {
    let ask = |connection: &Sender<Job>, path: &str| {
        let (reply, answer) = channel();
        connection.send((path.to_string(), reply)).map_err(|error| error.to_string())?;
        Ok::<_, String>(answer)
    };
    // As in the real server, the session check runs beside the request.
    let check = ask(&connections[0], "/api/v1/users/self")?;
    let result = ask(&connections[1], path)?;
    parse(check.recv().map_err(|error| error.to_string())??)?;
    let result = parse(result.recv().map_err(|error| error.to_string())??)?;
    serde_json::to_string_pretty(&json!({ "data": result, "truncated": false })).map_err(|error| error.to_string())
}

fn main() {
    let port = std::env::args().nth(1).and_then(|port| port.parse().ok()).expect("usage: unt-rust-comparison PORT");
    let connections = [connection(port), connection(port)];
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = message.get("id") else { continue };
        let result = match message["method"].as_str() {
            Some("initialize") => json!({
                "protocolVersion": message["params"]["protocolVersion"],
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "rust-comparison", "version": "0.0.0" }
            }),
            Some("tools/call") => {
                let path = message["params"]["arguments"]["path"].as_str().unwrap_or("");
                match canvas_get(&connections, path) {
                    Ok(text) => json!({ "content": [{ "type": "text", "text": text }] }),
                    Err(text) => json!({ "content": [{ "type": "text", "text": text }], "isError": true }),
                }
            }
            _ => json!({}),
        };
        let reply = json!({ "jsonrpc": "2.0", "id": id, "result": result });
        if writeln!(out, "{reply}").and_then(|()| out.flush()).is_err() {
            break;
        }
    }
}
