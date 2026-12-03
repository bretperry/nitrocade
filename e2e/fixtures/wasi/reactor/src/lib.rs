// WASI reactor fixture for e2e/wasi-runner.spec.mjs: the host calls gt_tick once per frame.
// First tick: turns on in-band resize reports (mode 2048) and prints COLUMNS/LINES.
// Every tick: echoes whatever stdin holds as `echo:<bytes>\n`; `d` prints tick stats; `q` exits 3.

use std::io::{Read, Write};
use std::sync::Mutex;

struct State {
    started: bool,
    ticks: u64,
    dt_sum: f64,
}

static STATE: Mutex<State> = Mutex::new(State { started: false, ticks: 0, dt_sum: 0.0 });

#[no_mangle]
pub extern "C" fn gt_tick(dt_ms: f64) {
    let mut s = STATE.lock().unwrap();
    let mut out = std::io::stdout().lock();
    if !s.started {
        s.started = true;
        let cols = std::env::var("COLUMNS").unwrap_or_default();
        let lines = std::env::var("LINES").unwrap_or_default();
        let _ = write!(out, "\x1b[?2048hsize {}x{}\n", cols, lines);
    } else {
        s.ticks += 1;
        s.dt_sum += dt_ms;
    }
    let mut buf = [0u8; 256];
    loop {
        match std::io::stdin().read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let _ = out.write_all(b"echo:");
                let _ = out.write_all(&buf[..n]);
                let _ = out.write_all(b"\n");
                for &b in &buf[..n] {
                    if b == b'd' {
                        let avg = if s.ticks > 0 { s.dt_sum / s.ticks as f64 } else { 0.0 };
                        let _ = write!(out, "ticks {} dt {:.2}\n", s.ticks, avg);
                    }
                    if b == b'q' {
                        let _ = out.flush();
                        std::process::exit(3);
                    }
                }
            }
        }
    }
    let _ = out.flush();
}
