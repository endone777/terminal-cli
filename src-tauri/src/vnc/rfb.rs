//! The RFB protocol (RFC 6143) from the client side: handshake, VNC
//! authentication, client messages and the decoders for framebuffer updates
//! (Raw, CopyRect, ZRLE, DesktopSize). Pixels are always asked for as 32-bit
//! true color and handed out as RGBA.

use std::io::Read;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::error::{Error, Result};

pub const ENC_RAW: i32 = 0;
pub const ENC_COPY_RECT: i32 = 1;
pub const ENC_ZRLE: i32 = 16;
pub const ENC_DESKTOP_SIZE: i32 = -223;

/// What the server told us after the handshake.
#[derive(Debug, Clone, PartialEq)]
pub struct ServerInit {
    pub width: u16,
    pub height: u16,
    pub name: String,
}

/// A decoded piece of a framebuffer update.
#[derive(Debug, Clone, PartialEq)]
pub enum Rect {
    /// RGBA pixels, `w * h * 4` bytes.
    Pixels {
        x: u16,
        y: u16,
        w: u16,
        h: u16,
        rgba: Vec<u8>,
    },
    /// Copy the `w × h` area at (`src_x`, `src_y`) to (`x`, `y`).
    Copy {
        x: u16,
        y: u16,
        w: u16,
        h: u16,
        src_x: u16,
        src_y: u16,
    },
    /// The desktop changed size.
    Resize { w: u16, h: u16 },
}

/// A message from the server.
#[derive(Debug, Clone, PartialEq)]
pub enum ServerMessage {
    Update(Vec<Rect>),
    Bell,
    CutText(String),
}

fn proto(msg: &str) -> Error {
    Error::coded_arg("vnc.protocol", msg.to_string(), msg.to_string())
}

async fn read_u8<S: AsyncRead + Unpin>(s: &mut S) -> Result<u8> {
    Ok(s.read_u8().await?)
}
async fn read_u16<S: AsyncRead + Unpin>(s: &mut S) -> Result<u16> {
    Ok(s.read_u16().await?)
}
async fn read_u32<S: AsyncRead + Unpin>(s: &mut S) -> Result<u32> {
    Ok(s.read_u32().await?)
}
async fn read_bytes<S: AsyncRead + Unpin>(s: &mut S, n: usize) -> Result<Vec<u8>> {
    let mut buf = vec![0; n];
    s.read_exact(&mut buf).await?;
    Ok(buf)
}

/// VNC authentication: the challenge DES-encrypted with the password as key,
/// the bits of every key byte reversed (a quirk of the original implementation).
pub fn vnc_auth_response(challenge: &[u8; 16], password: &str) -> [u8; 16] {
    use des::cipher::{BlockCipherEncrypt, KeyInit};
    let mut key = [0u8; 8];
    for (k, b) in key.iter_mut().zip(password.bytes()) {
        *k = b.reverse_bits();
    }
    let cipher = des::Des::new_from_slice(&key).expect("8-byte DES key");
    let mut out = *challenge;
    for chunk in out.chunks_exact_mut(8) {
        let mut block = des::cipher::Block::<des::Des>::try_from(&chunk[..]).expect("8 bytes");
        cipher.encrypt_block(&mut block);
        chunk.copy_from_slice(&block);
    }
    out
}

/// Version, security and initialisation. `password` is used if the server asks
/// for VNC authentication; `None` there means the user must be asked.
pub async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(
    s: &mut S,
    password: Option<&str>,
) -> Result<ServerInit> {
    let version = read_bytes(s, 12).await?;
    let text = String::from_utf8_lossy(&version);
    let minor = match text.get(4..11) {
        Some("003.003") => 3,
        Some("003.007") => 7,
        Some(v) if v.starts_with("003.") => 8,
        _ => return Err(proto("not a VNC server")),
    };
    s.write_all(format!("RFB 003.00{minor}\n").as_bytes())
        .await?;

    // 3.3: the server picks the security type; 3.7+: it offers a list.
    let security = if minor == 3 {
        read_u32(s).await? as u8
    } else {
        let n = read_u8(s).await?;
        if n == 0 {
            return Err(failure(s).await);
        }
        let types = read_bytes(s, n as usize).await?;
        let pick = if types.contains(&2) && password.is_some() {
            2
        } else if types.contains(&1) {
            1
        } else if types.contains(&2) {
            return Err(Error::coded("vnc.password_required", "password required"));
        } else {
            return Err(Error::coded_arg(
                "vnc.unsupported_security",
                format!("{types:?}"),
                format!("unsupported security types {types:?}"),
            ));
        };
        s.write_u8(pick).await?;
        pick
    };
    match security {
        0 => return Err(failure(s).await),
        1 => {}
        2 => {
            let Some(password) = password else {
                return Err(Error::coded("vnc.password_required", "password required"));
            };
            let challenge: [u8; 16] = read_bytes(s, 16).await?.try_into().expect("16 bytes");
            s.write_all(&vnc_auth_response(&challenge, password))
                .await?;
        }
        other => {
            return Err(Error::coded_arg(
                "vnc.unsupported_security",
                other.to_string(),
                format!("unsupported security type {other}"),
            ))
        }
    }
    // SecurityResult (3.3 sends it only after VNC authentication).
    if (security == 2 || minor >= 8) && read_u32(s).await? != 0 {
        if security == 2 {
            return Err(Error::coded("vnc.auth_failed", "wrong password"));
        }
        return Err(failure(s).await);
    }

    s.write_u8(1).await?; // ClientInit: share the desktop with other viewers
    let width = read_u16(s).await?;
    let height = read_u16(s).await?;
    let _server_format = read_bytes(s, 16).await?;
    let name_len = read_u32(s).await? as usize;
    let name = String::from_utf8_lossy(&read_bytes(s, name_len.min(4096)).await?).into_owned();

    // We always want 32-bit little-endian true color, red at bits 16–23.
    s.write_all(&set_pixel_format()).await?;
    s.write_all(&set_encodings(&[
        ENC_ZRLE,
        ENC_COPY_RECT,
        ENC_RAW,
        ENC_DESKTOP_SIZE,
    ]))
    .await?;
    s.write_all(&update_request(false, 0, 0, width, height))
        .await?;
    Ok(ServerInit {
        width,
        height,
        name,
    })
}

/// The reason string after a failure, as an error.
async fn failure<S: AsyncRead + Unpin>(s: &mut S) -> Error {
    let reason = match read_u32(s).await {
        Ok(n) => read_bytes(s, (n as usize).min(4096))
            .await
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default(),
        Err(_) => String::new(),
    };
    Error::coded_arg(
        "vnc.refused",
        reason.clone(),
        format!("server refused: {reason}"),
    )
}

fn set_pixel_format() -> Vec<u8> {
    let mut m = vec![0u8, 0, 0, 0];
    // bpp, depth, big-endian, true-color, max r/g/b, shift r/g/b, padding
    m.extend_from_slice(&[32, 24, 0, 1]);
    m.extend_from_slice(&255u16.to_be_bytes());
    m.extend_from_slice(&255u16.to_be_bytes());
    m.extend_from_slice(&255u16.to_be_bytes());
    m.extend_from_slice(&[16, 8, 0, 0, 0, 0]);
    m
}

pub fn set_encodings(encodings: &[i32]) -> Vec<u8> {
    let mut m = vec![2u8, 0];
    m.extend_from_slice(&(encodings.len() as u16).to_be_bytes());
    for e in encodings {
        m.extend_from_slice(&e.to_be_bytes());
    }
    m
}

pub fn update_request(incremental: bool, x: u16, y: u16, w: u16, h: u16) -> Vec<u8> {
    let mut m = vec![3u8, incremental as u8];
    for v in [x, y, w, h] {
        m.extend_from_slice(&v.to_be_bytes());
    }
    m
}

pub fn key_event(down: bool, keysym: u32) -> Vec<u8> {
    let mut m = vec![4u8, down as u8, 0, 0];
    m.extend_from_slice(&keysym.to_be_bytes());
    m
}

pub fn pointer_event(buttons: u8, x: u16, y: u16) -> Vec<u8> {
    let mut m = vec![5u8, buttons];
    m.extend_from_slice(&x.to_be_bytes());
    m.extend_from_slice(&y.to_be_bytes());
    m
}

/// ClientCutText: the protocol carries Latin-1; other characters become "?".
pub fn cut_text(text: &str) -> Vec<u8> {
    let bytes: Vec<u8> = text
        .chars()
        .map(|c| if (c as u32) < 256 { c as u8 } else { b'?' })
        .collect();
    let mut m = vec![6u8, 0, 0, 0];
    m.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    m.extend_from_slice(&bytes);
    m
}

/// Reads server messages; keeps the ZRLE zlib stream, which spans the connection.
pub struct Decoder {
    zlib: flate2::Decompress,
}

impl Default for Decoder {
    fn default() -> Self {
        Self {
            zlib: flate2::Decompress::new(true),
        }
    }
}

/// Our pixel format in memory: B, G, R, unused.
fn bgrx_to_rgba(src: &[u8], out: &mut Vec<u8>) {
    for p in src.chunks_exact(4) {
        out.extend_from_slice(&[p[2], p[1], p[0], 255]);
    }
}

impl Decoder {
    pub async fn read<S: AsyncRead + Unpin>(&mut self, s: &mut S) -> Result<ServerMessage> {
        match read_u8(s).await? {
            0 => {
                let _pad = read_u8(s).await?;
                let n = read_u16(s).await?;
                let mut rects = Vec::with_capacity(n as usize);
                for _ in 0..n {
                    let x = read_u16(s).await?;
                    let y = read_u16(s).await?;
                    let w = read_u16(s).await?;
                    let h = read_u16(s).await?;
                    let enc = s.read_i32().await?;
                    rects.push(self.rect(s, x, y, w, h, enc).await?);
                }
                Ok(ServerMessage::Update(rects))
            }
            1 => {
                // SetColourMapEntries: not used with true color; skip it.
                let _pad = read_u8(s).await?;
                let _first = read_u16(s).await?;
                let n = read_u16(s).await?;
                read_bytes(s, n as usize * 6).await?;
                Ok(ServerMessage::Update(Vec::new()))
            }
            2 => Ok(ServerMessage::Bell),
            3 => {
                read_bytes(s, 3).await?;
                let n = read_u32(s).await? as usize;
                let text: String = read_bytes(s, n.min(16 << 20))
                    .await?
                    .into_iter()
                    .map(char::from)
                    .collect();
                Ok(ServerMessage::CutText(text))
            }
            t => Err(proto(&format!("unknown server message {t}"))),
        }
    }

    async fn rect<S: AsyncRead + Unpin>(
        &mut self,
        s: &mut S,
        x: u16,
        y: u16,
        w: u16,
        h: u16,
        enc: i32,
    ) -> Result<Rect> {
        let pixels = w as usize * h as usize;
        match enc {
            ENC_RAW => {
                let raw = read_bytes(s, pixels * 4).await?;
                let mut rgba = Vec::with_capacity(pixels * 4);
                bgrx_to_rgba(&raw, &mut rgba);
                Ok(Rect::Pixels { x, y, w, h, rgba })
            }
            ENC_COPY_RECT => {
                let src_x = read_u16(s).await?;
                let src_y = read_u16(s).await?;
                Ok(Rect::Copy {
                    x,
                    y,
                    w,
                    h,
                    src_x,
                    src_y,
                })
            }
            ENC_ZRLE => {
                let len = read_u32(s).await? as usize;
                let data = read_bytes(s, len).await?;
                let plain = self.inflate(&data)?;
                let rgba = zrle_decode(&plain, w, h)?;
                Ok(Rect::Pixels { x, y, w, h, rgba })
            }
            ENC_DESKTOP_SIZE => Ok(Rect::Resize { w, h }),
            other => Err(proto(&format!("unexpected encoding {other}"))),
        }
    }

    /// Inflates one rectangle's worth of the connection-wide zlib stream.
    fn inflate(&mut self, data: &[u8]) -> Result<Vec<u8>> {
        let mut out = Vec::with_capacity(data.len() * 4);
        let mut input = data;
        loop {
            out.reserve(64 << 10);
            let before_in = self.zlib.total_in();
            let before_out = self.zlib.total_out();
            self.zlib
                .decompress_vec(input, &mut out, flate2::FlushDecompress::Sync)
                .map_err(|e| proto(&format!("zlib: {e}")))?;
            let used = (self.zlib.total_in() - before_in) as usize;
            input = &input[used..];
            let produced = self.zlib.total_out() - before_out;
            if input.is_empty() && out.len() < out.capacity() {
                return Ok(out);
            }
            if used == 0 && produced == 0 {
                return Err(proto("zlib stream stalled"));
            }
        }
    }
}

/// Decodes the inflated ZRLE data of a `w × h` rectangle into RGBA.
pub fn zrle_decode(data: &[u8], w: u16, h: u16) -> Result<Vec<u8>> {
    let (w, h) = (w as usize, h as usize);
    let mut out = vec![0u8; w * h * 4];
    let mut r = std::io::Cursor::new(data);
    let short = || proto("ZRLE data too short");
    let byte = |r: &mut std::io::Cursor<&[u8]>| -> Result<u8> {
        let mut b = [0u8; 1];
        Read::read_exact(r, &mut b).map_err(|_| short())?;
        Ok(b[0])
    };
    // A CPIXEL of our format is 3 bytes: B, G, R.
    let cpixel = |r: &mut std::io::Cursor<&[u8]>| -> Result<[u8; 4]> {
        let mut p = [0u8; 3];
        Read::read_exact(r, &mut p).map_err(|_| proto("ZRLE data too short"))?;
        Ok([p[2], p[1], p[0], 255])
    };

    for ty in (0..h).step_by(64) {
        for tx in (0..w).step_by(64) {
            let tw = 64.min(w - tx);
            let th = 64.min(h - ty);
            let mut tile = Vec::with_capacity(tw * th);
            let sub = byte(&mut r)?;
            match sub {
                0 => {
                    for _ in 0..tw * th {
                        tile.push(cpixel(&mut r)?);
                    }
                }
                1 => {
                    let p = cpixel(&mut r)?;
                    tile.resize(tw * th, p);
                }
                2..=16 => {
                    let palette: Vec<[u8; 4]> =
                        (0..sub).map(|_| cpixel(&mut r)).collect::<Result<_>>()?;
                    let bits = match sub {
                        2 => 1,
                        3 | 4 => 2,
                        _ => 4,
                    };
                    for _ in 0..th {
                        let mut acc = 0u8;
                        let mut left = 0;
                        for _ in 0..tw {
                            if left == 0 {
                                acc = byte(&mut r)?;
                                left = 8;
                            }
                            left -= bits;
                            let i = (acc >> left) & ((1 << bits) - 1);
                            tile.push(*palette.get(i as usize).ok_or_else(short)?);
                        }
                    }
                }
                128 => {
                    while tile.len() < tw * th {
                        let p = cpixel(&mut r)?;
                        let n = run_length(&mut r)?;
                        tile.extend(std::iter::repeat(p).take(n));
                    }
                }
                130..=255 => {
                    let palette: Vec<[u8; 4]> = (0..sub - 128)
                        .map(|_| cpixel(&mut r))
                        .collect::<Result<_>>()?;
                    while tile.len() < tw * th {
                        let i = byte(&mut r)?;
                        let p = *palette.get((i & 127) as usize).ok_or_else(short)?;
                        let n = if i & 128 != 0 { run_length(&mut r)? } else { 1 };
                        tile.extend(std::iter::repeat(p).take(n));
                    }
                }
                _ => return Err(proto(&format!("bad ZRLE subencoding {sub}"))),
            }
            if tile.len() != tw * th {
                return Err(proto("ZRLE run past the tile"));
            }
            for (i, p) in tile.iter().enumerate() {
                let (px, py) = (tx + i % tw, ty + i / tw);
                out[(py * w + px) * 4..][..4].copy_from_slice(p);
            }
        }
    }
    Ok(out)
}

/// ZRLE run length: bytes summed until one is below 255, plus one.
fn run_length(r: &mut std::io::Cursor<&[u8]>) -> Result<usize> {
    let mut n = 1usize;
    loop {
        let mut b = [0u8; 1];
        Read::read_exact(r, &mut b).map_err(|_| proto("ZRLE data too short"))?;
        n += b[0] as usize;
        if b[0] != 255 {
            return Ok(n);
        }
    }
}
