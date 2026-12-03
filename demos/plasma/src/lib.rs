// Plasma: a WASI reactor demo for nitrocade. The host calls gt_tick(dt_ms) once per display frame; each
// tick draws the whole grid as half-block pixels ("▀": foreground = top pixel, background = bottom pixel),
// so a grid of COLUMNS x LINES cells is COLUMNS x 2*LINES pixels. It turns on in-band resize reports
// (mode 2048) and redraws at the new size. q, Esc or Ctrl-C restores the screen and exits 0.
// Rebuild: node scripts/build-plasma.mjs

use std::io::{Read, Write};
use std::sync::Mutex;

struct State {
    started: bool,
    cols: usize,
    rows: usize,
    t: f32,
    shown_ms: f32,
    carry: Vec<u8>,
    out: Vec<u8>,
}

static STATE: Mutex<State> = Mutex::new(State {
    started: false,
    cols: 80,
    rows: 24,
    t: 0.0,
    shown_ms: 0.0,
    carry: Vec::new(),
    out: Vec::new(),
});

const HINT_MS: f32 = 4000.0;
const LEAVE: &[u8] = b"\x1b[0m\x1b[?2048l\x1b[?25h\x1b[?1049l";

fn env_num(name: &str, fallback: usize) -> usize {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).filter(|&n| n > 0).unwrap_or(fallback)
}

/// Appends the decimal digits of n.
fn num(out: &mut Vec<u8>, n: u8) {
    if n >= 100 {
        out.push(b'0' + n / 100);
    }
    if n >= 10 {
        out.push(b'0' + (n / 10) % 10);
    }
    out.push(b'0' + n % 10);
}

fn color(out: &mut Vec<u8>, intro: &[u8], c: [u8; 3]) {
    out.extend_from_slice(intro);
    num(out, c[0]);
    out.push(b';');
    num(out, c[1]);
    out.push(b';');
    num(out, c[2]);
    out.push(b'm');
}

/// The plasma colour at pixel (x, y) at time t: four sines summed, run through a cosine palette.
fn pixel(x: f32, y: f32, t: f32) -> [u8; 3] {
    let v = (x * 0.11 + t).sin()
        + (y * 0.13 - t * 1.3).sin()
        + ((x + y) * 0.07 + t * 0.7).sin()
        + ((x * x + y * y).sqrt() * 0.09 - t).sin();
    let p = v * 0.25 * std::f32::consts::PI + t * 0.2;
    let ch = |off: f32| ((p + off).sin() * 0.5 + 0.5).powf(1.4) * 255.0;
    [ch(0.0) as u8, ch(2.1) as u8, ch(4.2) as u8]
}

fn read_stdin(s: &mut State) -> bool {
    let mut buf = [0u8; 256];
    loop {
        match std::io::stdin().read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => s.carry.extend_from_slice(&buf[..n]),
        }
    }
    let mut quit = false;
    let mut i = 0;
    let c = std::mem::take(&mut s.carry);
    while i < c.len() {
        if c[i] == 0x1b && i + 1 < c.len() && c[i + 1] == b'[' {
            // CSI ... final: a resize report is CSI 48 ; rows ; cols ; h ; w t
            match c[i + 2..].iter().position(|b| (0x40..=0x7e).contains(b)) {
                Some(end) => {
                    let body = &c[i + 2..i + 2 + end];
                    if c[i + 2 + end] == b't' && body.starts_with(b"48;") {
                        let n: Vec<usize> = std::str::from_utf8(&body[3..])
                            .unwrap_or("")
                            .split(';')
                            .filter_map(|p| p.parse().ok())
                            .collect();
                        if n.len() >= 2 && n[0] > 0 && n[1] > 0 {
                            s.rows = n[0];
                            s.cols = n[1];
                        }
                    }
                    i += 3 + end;
                }
                None => {
                    s.carry = c[i..].to_vec(); // a report split across reads
                    break;
                }
            }
            continue;
        }
        // A lone Esc (the last byte) quits; bytes of other escape sequences are ignored.
        if c[i] == b'q' || c[i] == 0x03 || (c[i] == 0x1b && i + 1 == c.len()) {
            quit = true;
        }
        i += 1;
    }
    quit
}

#[no_mangle]
pub extern "C" fn gt_tick(dt_ms: f64) {
    let mut s = STATE.lock().unwrap();
    let mut out = std::mem::take(&mut s.out);
    out.clear();
    if !s.started {
        s.started = true;
        s.cols = env_num("COLUMNS", 80);
        s.rows = env_num("LINES", 24);
        out.extend_from_slice(b"\x1b[?1049h\x1b[?25l\x1b[?2048h\x1b]0;plasma\x07\x1b[2J");
    }
    if read_stdin(&mut s) {
        out.extend_from_slice(LEAVE);
        let _ = std::io::stdout().write_all(&out);
        let _ = std::io::stdout().flush();
        std::process::exit(0);
    }
    s.t += dt_ms as f32 / 1000.0;
    s.shown_ms += dt_ms as f32;
    let (cols, rows, t) = (s.cols, s.rows, s.t);
    out.extend_from_slice(b"\x1b[H\x1b[?2026h");
    for r in 0..rows {
        if r > 0 {
            out.extend_from_slice(b"\r\n");
        }
        let mut last = [[0u8; 3]; 2];
        let mut first = true;
        for x in 0..cols {
            let top = pixel(x as f32, (2 * r) as f32, t);
            let bottom = pixel(x as f32, (2 * r + 1) as f32, t);
            if first || top != last[0] {
                color(&mut out, b"\x1b[38;2;", top);
            }
            if first || bottom != last[1] {
                color(&mut out, b"\x1b[48;2;", bottom);
            }
            first = false;
            last = [top, bottom];
            out.extend_from_slice("\u{2580}".as_bytes());
        }
    }
    if s.shown_ms < HINT_MS {
        out.extend_from_slice(format!("\x1b[{};1H\x1b[0;30;47m plasma · q quits ", rows).as_bytes());
    }
    out.extend_from_slice(b"\x1b[0m\x1b[?2026l");
    let mut so = std::io::stdout().lock();
    let _ = so.write_all(&out);
    let _ = so.flush();
    drop(so);
    s.out = out;
}
