// WASI command fixture for e2e/wasi-runner.spec.mjs: a plain blocking program (stdin read waits).
// Built twice: as is (needs JSPI) and through `wasm-opt --asyncify` (runs everywhere).
// Prints COLUMNS/LINES and argv, then echoes each read as `echo:<bytes>\n`;
// `s` sleeps 50 ms (poll_oneoff clock) then prints `slept`; `q` exits 4.

use std::io::{Read, Write};
use std::time::{Duration, Instant};

fn main() {
    let mut out = std::io::stdout();
    let cols = std::env::var("COLUMNS").unwrap_or_default();
    let lines = std::env::var("LINES").unwrap_or_default();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let _ = write!(out, "size {}x{}\nargs {}\n", cols, lines, args.join(","));
    let _ = out.flush();
    let mut buf = [0u8; 256];
    loop {
        let n = match std::io::stdin().read(&mut buf) {
            Ok(n) => n,
            Err(_) => 0,
        };
        if n == 0 {
            continue;
        }
        let _ = out.write_all(b"echo:");
        let _ = out.write_all(&buf[..n]);
        let _ = out.write_all(b"\n");
        for &b in &buf[..n] {
            if b == b's' {
                let t = Instant::now();
                std::thread::sleep(Duration::from_millis(50));
                let _ = write!(out, "slept {}\n", t.elapsed().as_millis() >= 50);
            }
            if b == b'q' {
                let _ = out.flush();
                std::process::exit(4);
            }
        }
        let _ = out.flush();
    }
}
