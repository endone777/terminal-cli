//! A small VNC server for trying the VNC view by hand:
//!
//!     cargo run --example dev_vncd [port]      (default 5900, password "dev")
//!
//! It shows a moving bar, paints where the mouse is dragged, draws a colored
//! square per key press, rings the bell on "b", switches the screen size on
//! "r", and answers clipboard text with "server got: …". The first frame goes
//! out as ZRLE, changes as Raw. It speaks only the pixel format Orbit asks for.

use std::io::Write;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const PASSWORD: &str = "dev";
const SIZES: [(u16, u16); 2] = [(1024, 640), (800, 600)];

struct Fb {
    w: u16,
    h: u16,
    /// B, G, R, X per pixel (the format Orbit sets).
    px: Vec<u8>,
    dirty: Option<(u16, u16, u16, u16)>,
    keys: u16,
}

impl Fb {
    fn new(w: u16, h: u16) -> Self {
        let mut fb = Fb {
            w,
            h,
            px: vec![0; w as usize * h as usize * 4],
            dirty: None,
            keys: 0,
        };
        for y in 0..h {
            for x in 0..w {
                let r = (x as u32 * 255 / w as u32) as u8;
                let b = (y as u32 * 255 / h as u32) as u8;
                fb.set(x, y, [r / 3, 30, b / 2 + 40]);
            }
        }
        fb.dirty = None;
        fb
    }

    fn set(&mut self, x: u16, y: u16, [r, g, b]: [u8; 3]) {
        if x >= self.w || y >= self.h {
            return;
        }
        let i = (y as usize * self.w as usize + x as usize) * 4;
        self.px[i..i + 4].copy_from_slice(&[b, g, r, 0]);
    }

    fn fill(&mut self, x: u16, y: u16, w: u16, h: u16, c: [u8; 3]) {
        for yy in y..(y + h).min(self.h) {
            for xx in x..(x + w).min(self.w) {
                self.set(xx, yy, c);
            }
        }
        self.mark(x, y, w, h);
    }

    fn mark(&mut self, x: u16, y: u16, w: u16, h: u16) {
        let (x2, y2) = ((x + w).min(self.w), (y + h).min(self.h));
        self.dirty = Some(match self.dirty {
            None => (x, y, x2, y2),
            Some((a, b, c, d)) => (a.min(x), b.min(y), c.max(x2), d.max(y2)),
        });
    }

    fn raw(&self, x: u16, y: u16, w: u16, h: u16) -> Vec<u8> {
        let mut out = Vec::with_capacity(w as usize * h as usize * 4);
        for yy in y..y + h {
            let i = (yy as usize * self.w as usize + x as usize) * 4;
            out.extend_from_slice(&self.px[i..i + w as usize * 4]);
        }
        out
    }
}

fn header(m: &mut Vec<u8>, x: u16, y: u16, w: u16, h: u16, enc: i32) {
    for v in [x, y, w, h] {
        m.extend_from_slice(&v.to_be_bytes());
    }
    m.extend_from_slice(&enc.to_be_bytes());
}

/// The whole screen as ZRLE: every 64×64 tile raw (subencoding 0, 3-byte CPIXELs).
fn zrle(fb: &Fb, z: &mut flate2::write::ZlibEncoder<Vec<u8>>) -> Vec<u8> {
    let mut plain = Vec::new();
    for ty in (0..fb.h).step_by(64) {
        for tx in (0..fb.w).step_by(64) {
            plain.push(0);
            for y in ty..(ty + 64).min(fb.h) {
                for x in tx..(tx + 64).min(fb.w) {
                    let i = (y as usize * fb.w as usize + x as usize) * 4;
                    plain.extend_from_slice(&fb.px[i..i + 3]);
                }
            }
        }
    }
    z.write_all(&plain).unwrap();
    z.flush().unwrap();
    std::mem::take(z.get_mut())
}

fn vnc_auth(challenge: &[u8; 16]) -> [u8; 16] {
    use des::cipher::{BlockCipherEncrypt, KeyInit};
    let mut key = [0u8; 8];
    for (k, b) in key.iter_mut().zip(PASSWORD.bytes()) {
        *k = b.reverse_bits();
    }
    let des = des::Des::new_from_slice(&key).unwrap();
    let mut out = *challenge;
    for c in out.chunks_exact_mut(8) {
        let mut b = des::cipher::Block::<des::Des>::try_from(&c[..]).unwrap();
        des.encrypt_block(&mut b);
        c.copy_from_slice(&b);
    }
    out
}

async fn serve(mut s: TcpStream) -> std::io::Result<()> {
    s.set_nodelay(true)?;
    s.write_all(b"RFB 003.008\n").await?;
    let mut v = [0u8; 12];
    s.read_exact(&mut v).await?;
    s.write_all(&[1, 2]).await?;
    s.read_u8().await?;
    let challenge: [u8; 16] = std::array::from_fn(|i| (i as u8).wrapping_mul(37) ^ 0x5a);
    s.write_all(&challenge).await?;
    let mut resp = [0u8; 16];
    s.read_exact(&mut resp).await?;
    if resp != vnc_auth(&challenge) {
        s.write_u32(1).await?;
        s.write_u32(14).await?;
        s.write_all(b"wrong password").await?;
        println!("rejected a wrong password");
        return Ok(());
    }
    s.write_u32(0).await?;
    s.read_u8().await?; // shared flag

    let (mut size_i, mut fb) = (0usize, Fb::new(SIZES[0].0, SIZES[0].1));
    s.write_u16(fb.w).await?;
    s.write_u16(fb.h).await?;
    s.write_all(&[32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0])
        .await?;
    s.write_u32(9).await?;
    s.write_all(b"dev_vncd!").await?;

    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    let (mut rd, mut wr) = s.into_split();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    tokio::spawn(async move {
        while let Ok(ty) = rd.read_u8().await {
            let len = match ty {
                0 => 19,
                2 => {
                    let mut h = [0u8; 3];
                    if rd.read_exact(&mut h).await.is_err() {
                        break;
                    }
                    let n = u16::from_be_bytes([h[1], h[2]]) as usize;
                    let mut rest = vec![0u8; n * 4];
                    let _ = rd.read_exact(&mut rest).await;
                    continue;
                }
                3 => 9,
                4 => 7,
                5 => 5,
                6 => {
                    let mut h = [0u8; 7];
                    if rd.read_exact(&mut h).await.is_err() {
                        break;
                    }
                    let n = u32::from_be_bytes([h[3], h[4], h[5], h[6]]) as usize;
                    let mut text = vec![0u8; n.min(1 << 20)];
                    let _ = rd.read_exact(&mut text).await;
                    let mut m = vec![6u8];
                    m.extend(text);
                    let _ = tx.send(m);
                    continue;
                }
                _ => break,
            };
            let mut m = vec![0u8; len + 1];
            m[0] = ty;
            if rd.read_exact(&mut m[1..]).await.is_err() {
                break;
            }
            if tx.send(m).is_err() {
                break;
            }
        }
    });

    let mut pending = false;
    let mut first = true;
    let mut tick = tokio::time::interval(Duration::from_millis(40));
    let mut frame = 0u32;
    loop {
        let mut extra: Vec<u8> = Vec::new();
        tokio::select! {
            msg = rx.recv() => {
                let Some(m) = msg else { break };
                match m[0] {
                    3 => pending = true,
                    4 => {
                        let down = m[1] == 1;
                        let sym = u32::from_be_bytes([m[4], m[5], m[6], m[7]]);
                        if down {
                            println!("key {sym:#x}");
                            if sym == u32::from(b'b') {
                                extra.push(2);
                            } else if sym == u32::from(b'r') {
                                size_i ^= 1;
                                fb = Fb::new(SIZES[size_i].0, SIZES[size_i].1);
                                let mut msg = vec![0u8, 0, 0, 1];
                                header(&mut msg, 0, 0, fb.w, fb.h, -223);
                                wr.write_all(&msg).await?;
                                first = true;
                            } else {
                                let k = fb.keys;
                                fb.keys += 1;
                                let c = [(sym * 53) as u8, (sym * 97) as u8, (sym * 151) as u8];
                                fb.fill(10 + (k % 40) * 24, 60 + (k / 40 % 10) * 24, 20, 20, c);
                            }
                        }
                    }
                    5 => {
                        let buttons = m[1];
                        let x = u16::from_be_bytes([m[2], m[3]]);
                        let y = u16::from_be_bytes([m[4], m[5]]);
                        if buttons & 1 != 0 {
                            fb.fill(x.saturating_sub(3), y.saturating_sub(3), 7, 7, [255, 220, 60]);
                        }
                        if buttons & 4 != 0 {
                            fb.fill(x.saturating_sub(6), y.saturating_sub(6), 13, 13, [60, 200, 255]);
                        }
                    }
                    6 => {
                        let text = String::from_utf8_lossy(&m[1..]).into_owned();
                        println!("clipboard from the viewer: {text:?}");
                        let reply = format!("server got: {text}");
                        extra.extend_from_slice(&[3, 0, 0, 0]);
                        extra.extend_from_slice(&(reply.len() as u32).to_be_bytes());
                        extra.extend_from_slice(reply.as_bytes());
                    }
                    _ => {}
                }
            }
            _ = tick.tick() => {
                // A bar sweeping across the top shows that updates keep coming.
                frame += 1;
                let pos = (frame * 8) % fb.w as u32;
                fb.fill(0, 0, fb.w, 40, [20, 24, 36]);
                fb.fill(pos as u16, 8, 120, 24, [120, 90, 250]);
            }
        }
        if !extra.is_empty() {
            wr.write_all(&extra).await?;
        }
        if pending && (first || fb.dirty.is_some()) {
            let mut m = vec![0u8, 0, 0, 1];
            if first {
                let data = zrle(&fb, &mut z);
                header(&mut m, 0, 0, fb.w, fb.h, 16);
                m.extend_from_slice(&(data.len() as u32).to_be_bytes());
                m.extend_from_slice(&data);
                first = false;
            } else {
                let (x, y, x2, y2) = fb.dirty.unwrap();
                header(&mut m, x, y, x2 - x, y2 - y, 0);
                m.extend(fb.raw(x, y, x2 - x, y2 - y));
            }
            fb.dirty = None;
            pending = false;
            wr.write_all(&m).await?;
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() {
    let port: u16 = std::env::args()
        .nth(1)
        .and_then(|p| p.parse().ok())
        .unwrap_or(5900);
    let listener = TcpListener::bind(("127.0.0.1", port)).await.expect("bind");
    println!("dev vncd on 127.0.0.1:{port}  password: {PASSWORD}");
    println!("in Orbit: Ctrl+Shift+O → vnc://127.0.0.1:{port}");
    loop {
        let (s, addr) = listener.accept().await.expect("accept");
        println!("viewer connected from {addr}");
        tokio::spawn(async move {
            if let Err(e) = serve(s).await {
                println!("viewer gone: {e}");
            }
        });
    }
}
