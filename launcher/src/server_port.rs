//! Learns the server's port from the server itself. config.json is only the server's memory of
//! its last port. On Windows all users share that file and only its owner can write it, so for
//! everyone else it can name a port their server did not get.
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::mpsc::{channel, Receiver};

/// How the line starts that src/server/index.ts prints once it listens.
const LISTENING: &str = "svgedit server listening on http://";

fn port_in(line: &str) -> Option<u16> {
    let address = line.trim_end().strip_prefix(LISTENING)?.strip_suffix('/')?;
    let (_host, port) = address.rsplit_once(':')?;
    port.parse().ok().filter(|port| *port != 0)
}

/// Pass the server's output on to our own, and send the port when the server prints it. Reads
/// until the server ends, because a full pipe would block it.
pub fn watch(output: Option<impl Read + Send + 'static>) -> Receiver<u16> {
    let (found, ports) = channel();
    if let Some(output) = output {
        std::thread::spawn(move || {
            let mut output = BufReader::new(output);
            let mut line = Vec::new();
            while matches!(output.read_until(b'\n', &mut line), Ok(n) if n > 0) {
                // The app may have no output of its own, so a failed write is fine.
                let mut own = std::io::stdout();
                let _ = own.write_all(&line).and_then(|()| own.flush());
                if let Some(port) = port_in(&String::from_utf8_lossy(&line)) {
                    let _ = found.send(port);
                }
                line.clear();
            }
        });
    }
    ports
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn reads_the_port_from_the_listening_line_only() {
        for host in ["127.0.0.1", "0.0.0.0", "[::1]", "localhost"] {
            let line = format!("{LISTENING}{host}:8137/\r\n");
            assert_eq!(port_in(&line), Some(8137), "{line}");
        }
        for line in [
            "",
            "http://127.0.0.1:8137/",
            "svgedit server listening on http://127.0.0.1/",
            "svgedit server listening on http://127.0.0.1:0/",
            "svgedit server listening on http://127.0.0.1:65536/",
            "svgedit server listening on http://127.0.0.1:8137",
        ] {
            assert_eq!(port_in(line), None, "{line}");
        }
    }

    #[test]
    fn sends_the_port_and_reads_on_to_the_end() {
        let output = [
            b"\xff not text\n".as_slice(),
            LISTENING.as_bytes(),
            b"127.0.0.1:8137/\nmore\n",
        ]
        .concat();
        let ports: Vec<u16> = watch(Some(Cursor::new(output))).iter().collect();
        assert_eq!(ports, [8137]);
    }

    #[test]
    fn has_no_port_when_there_is_no_output() {
        assert!(watch(None::<Cursor<Vec<u8>>>).recv().is_err());
    }
}
