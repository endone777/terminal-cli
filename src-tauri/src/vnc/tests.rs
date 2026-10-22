//! The client against a small RFB server written here from the spec.

use std::io::Write;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use super::rfb::*;

const W: u16 = 80;
const H: u16 = 70;

/// Pixel (r, g, b) in our wire format (B, G, R, X) and as a ZRLE CPIXEL (B, G, R).
fn px(r: u8, g: u8, b: u8) -> [u8; 4] {
    [b, g, r, 0]
}
fn cpx(r: u8, g: u8, b: u8) -> [u8; 3] {
    [b, g, r]
}

/// One ZRLE tile per kind; the rectangle is 80×70, so tiles are 64×64, 16×64, 64×6, 16×6.
fn zrle_tiles() -> Vec<u8> {
    let mut t = Vec::new();
    // 64×64: solid red.
    t.push(1);
    t.extend_from_slice(&cpx(255, 0, 0));
    // 16×64: packed palette of 2 (1 bit per pixel, rows of 16 → 2 bytes), stripes.
    t.push(2);
    t.extend_from_slice(&cpx(0, 0, 0));
    t.extend_from_slice(&cpx(255, 255, 255));
    for _ in 0..64 {
        t.extend_from_slice(&[0b1010_1010, 0b1010_1010]);
    }
    // 64×6: plain RLE: 300 green then 84 blue (300 = 1 + 255 + 44).
    t.push(128);
    t.extend_from_slice(&cpx(0, 255, 0));
    t.extend_from_slice(&[255, 44]);
    t.extend_from_slice(&cpx(0, 0, 255));
    t.push(83);
    // 16×6 = 96 pixels: palette RLE of 2: one single pixel, then a run of 95.
    t.push(130);
    t.extend_from_slice(&cpx(1, 2, 3));
    t.extend_from_slice(&cpx(9, 8, 7));
    t.push(0);
    t.extend_from_slice(&[128 | 1, 94]);
    t
}

async fn server<S: AsyncRead + AsyncWrite + Unpin>(mut s: S, password: Option<&str>) {
    s.write_all(b"RFB 003.008\n").await.unwrap();
    let mut v = [0u8; 12];
    s.read_exact(&mut v).await.unwrap();
    assert_eq!(&v, b"RFB 003.008\n");
    let ty = if password.is_some() { 2 } else { 1 };
    s.write_all(&[1, ty]).await.unwrap();
    assert_eq!(s.read_u8().await.unwrap(), ty);
    if let Some(pw) = password {
        let challenge: [u8; 16] = std::array::from_fn(|i| i as u8 * 7);
        s.write_all(&challenge).await.unwrap();
        let mut resp = [0u8; 16];
        s.read_exact(&mut resp).await.unwrap();
        if resp != vnc_auth_response(&challenge, pw) {
            s.write_u32(1).await.unwrap();
            s.write_u32(5).await.unwrap();
            s.write_all(b"nope!").await.unwrap();
            return;
        }
    }
    s.write_u32(0).await.unwrap();
    assert_eq!(s.read_u8().await.unwrap(), 1, "shared flag");
    s.write_u16(W).await.unwrap();
    s.write_u16(H).await.unwrap();
    s.write_all(&[0u8; 16]).await.unwrap();
    s.write_u32(4).await.unwrap();
    s.write_all(b"test").await.unwrap();

    // SetPixelFormat, SetEncodings, FramebufferUpdateRequest.
    let mut fmt = [0u8; 20];
    s.read_exact(&mut fmt).await.unwrap();
    assert_eq!(&fmt[4..8], &[32, 24, 0, 1]);
    assert_eq!(s.read_u8().await.unwrap(), 2);
    s.read_u8().await.unwrap();
    let n = s.read_u16().await.unwrap();
    let mut encs = Vec::new();
    for _ in 0..n {
        encs.push(s.read_i32().await.unwrap());
    }
    assert!(encs.contains(&ENC_ZRLE) && encs.contains(&ENC_DESKTOP_SIZE));
    let mut req = [0u8; 10];
    s.read_exact(&mut req).await.unwrap();
    assert_eq!(req[0], 3);

    // One update: raw 2×1, copy, two ZRLE rects sharing the zlib stream, resize.
    let mut zlib = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    let mut zrle = |plain: &[u8]| {
        zlib.write_all(plain).unwrap();
        zlib.flush().unwrap();
        std::mem::take(zlib.get_mut())
    };
    let first = zrle(&zrle_tiles());
    let mut solid = vec![1u8];
    solid.extend_from_slice(&cpx(10, 20, 30));
    let second = zrle(&solid);

    let mut m = vec![0u8, 0];
    m.extend_from_slice(&5u16.to_be_bytes());
    let header = |m: &mut Vec<u8>, x: u16, y: u16, w: u16, h: u16, enc: i32| {
        for v in [x, y, w, h] {
            m.extend_from_slice(&v.to_be_bytes());
        }
        m.extend_from_slice(&enc.to_be_bytes());
    };
    header(&mut m, 1, 2, 2, 1, ENC_RAW);
    m.extend_from_slice(&px(255, 128, 0));
    m.extend_from_slice(&px(0, 64, 255));
    header(&mut m, 10, 10, 5, 5, ENC_COPY_RECT);
    m.extend_from_slice(&3u16.to_be_bytes());
    m.extend_from_slice(&4u16.to_be_bytes());
    header(&mut m, 0, 0, W, H, ENC_ZRLE);
    m.extend_from_slice(&(first.len() as u32).to_be_bytes());
    m.extend_from_slice(&first);
    header(&mut m, 0, 0, 4, 4, ENC_ZRLE);
    m.extend_from_slice(&(second.len() as u32).to_be_bytes());
    m.extend_from_slice(&second);
    header(&mut m, 0, 0, 1024, 768, ENC_DESKTOP_SIZE);
    // Bell, then the clipboard.
    m.push(2);
    m.extend_from_slice(&[3, 0, 0, 0]);
    m.extend_from_slice(&6u32.to_be_bytes());
    m.extend_from_slice(b"caf\xe9 !");
    s.write_all(&m).await.unwrap();

    // The client's input arrives (update requests in between are skipped).
    assert_eq!(
        next_input(&mut s).await,
        [4, 1, 0, 0, 0, 0, 0xff, 0x0d],
        "Return down"
    );
    assert_eq!(next_input(&mut s).await, [5, 1, 0, 7, 0, 9]);
}

/// The next key or pointer message, skipping FramebufferUpdateRequests.
async fn next_input<S: AsyncRead + Unpin>(s: &mut S) -> Vec<u8> {
    loop {
        let ty = s.read_u8().await.unwrap();
        if ty == 3 {
            let mut skip = [0u8; 9];
            s.read_exact(&mut skip).await.unwrap();
            continue;
        }
        let mut msg = vec![ty; 1];
        msg.resize(if ty == 4 { 8 } else { 6 }, 0);
        s.read_exact(&mut msg[1..]).await.unwrap();
        return msg;
    }
}

fn pixel(rgba: &[u8], w: u16, x: usize, y: usize) -> [u8; 4] {
    rgba[(y * w as usize + x) * 4..][..4].try_into().unwrap()
}

#[tokio::test]
async fn handshake_and_every_encoding() {
    let (mut client, srv) = tokio::io::duplex(1 << 20);
    let server = tokio::spawn(server(srv, Some("secret")));
    let init = handshake(&mut client, Some("secret")).await.unwrap();
    assert_eq!(
        init,
        ServerInit {
            width: W,
            height: H,
            name: "test".into()
        }
    );

    let mut dec = Decoder::default();
    let ServerMessage::Update(rects) = dec.read(&mut client).await.unwrap() else {
        panic!("expected an update");
    };
    assert_eq!(rects.len(), 5);
    assert_eq!(
        rects[0],
        Rect::Pixels {
            x: 1,
            y: 2,
            w: 2,
            h: 1,
            rgba: vec![255, 128, 0, 255, 0, 64, 255, 255]
        }
    );
    assert_eq!(
        rects[1],
        Rect::Copy {
            x: 10,
            y: 10,
            w: 5,
            h: 5,
            src_x: 3,
            src_y: 4
        }
    );
    let Rect::Pixels { rgba, .. } = &rects[2] else {
        panic!()
    };
    assert_eq!(pixel(rgba, W, 0, 0), [255, 0, 0, 255], "solid tile");
    assert_eq!(pixel(rgba, W, 63, 63), [255, 0, 0, 255]);
    assert_eq!(pixel(rgba, W, 64, 0), [255, 255, 255, 255], "palette bit 1");
    assert_eq!(pixel(rgba, W, 65, 0), [0, 0, 0, 255], "palette bit 0");
    assert_eq!(pixel(rgba, W, 0, 64), [0, 255, 0, 255], "RLE run start");
    assert_eq!(
        pixel(rgba, W, 299 % 64, 64 + 299 / 64),
        [0, 255, 0, 255],
        "300th green"
    );
    assert_eq!(
        pixel(rgba, W, 300 % 64, 64 + 300 / 64),
        [0, 0, 255, 255],
        "then blue"
    );
    assert_eq!(pixel(rgba, W, 64, 64), [1, 2, 3, 255], "palette RLE single");
    assert_eq!(pixel(rgba, W, 79, 69), [9, 8, 7, 255], "palette RLE run");
    let Rect::Pixels { rgba, .. } = &rects[3] else {
        panic!()
    };
    assert_eq!(
        pixel(rgba, 4, 3, 3),
        [10, 20, 30, 255],
        "second rect, same zlib stream"
    );
    assert_eq!(rects[4], Rect::Resize { w: 1024, h: 768 });

    assert_eq!(dec.read(&mut client).await.unwrap(), ServerMessage::Bell);
    assert_eq!(
        dec.read(&mut client).await.unwrap(),
        ServerMessage::CutText("café !".into())
    );

    client.write_all(&key_event(true, 0xff0d)).await.unwrap();
    client.write_all(&pointer_event(1, 7, 9)).await.unwrap();
    server.await.unwrap();
}

#[tokio::test]
async fn wrong_password_and_missing_password() {
    let (mut client, srv) = tokio::io::duplex(1 << 16);
    tokio::spawn(server(srv, Some("secret")));
    let err = handshake(&mut client, Some("wrong")).await.unwrap_err();
    assert_eq!(err.code(), Some("vnc.auth_failed"));

    let (mut client, srv) = tokio::io::duplex(1 << 16);
    tokio::spawn(server(srv, Some("secret")));
    let err = handshake(&mut client, None).await.unwrap_err();
    assert_eq!(err.code(), Some("vnc.password_required"));
}

#[test]
fn des_and_vnc_key_quirk() {
    use des::cipher::{BlockCipherEncrypt, KeyInit};
    // FIPS 46 example: key 133457799BBCDFF1, plain 0123456789ABCDEF → 85E813540F0AB405.
    let cipher =
        des::Des::new_from_slice(&[0x13, 0x34, 0x57, 0x79, 0x9B, 0xBC, 0xDF, 0xF1]).unwrap();
    let mut block =
        des::cipher::Block::<des::Des>::from([0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF]);
    cipher.encrypt_block(&mut block);
    assert_eq!(
        block.as_slice(),
        &[0x85, 0xE8, 0x13, 0x54, 0x0F, 0x0A, 0xB4, 0x05]
    );
    // Passwords longer than 8 bytes are cut; each key byte is bit-reversed.
    let c = [0u8; 16];
    assert_eq!(
        vnc_auth_response(&c, "12345678"),
        vnc_auth_response(&c, "123456789")
    );
    assert_ne!(vnc_auth_response(&c, "a"), vnc_auth_response(&c, "b"));
    assert_eq!(
        cut_text("ok €"),
        [6, 0, 0, 0, 0, 0, 0, 4, b'o', b'k', b' ', b'?']
    );
}

/// Collects what a session reports.
fn recorder() -> (
    super::session::Callbacks,
    tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>,
    tokio::sync::mpsc::UnboundedReceiver<super::session::Event>,
) {
    let (ftx, frx) = tokio::sync::mpsc::unbounded_channel();
    let (etx, erx) = tokio::sync::mpsc::unbounded_channel();
    let cb = super::session::Callbacks {
        on_frame: Box::new(move |f| {
            let _ = ftx.send(f);
        }),
        on_event: Box::new(move |e| {
            let _ = etx.send(e);
        }),
    };
    (cb, frx, erx)
}

/// Checks the frames and events of `server()`, then sends the input it expects.
async fn drive(
    session: &super::session::VncSession,
    frames: &mut tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>,
    events: &mut tokio::sync::mpsc::UnboundedReceiver<super::session::Event>,
) {
    use super::session::Event;
    let frame = tokio::time::timeout(std::time::Duration::from_secs(5), frames.recv())
        .await
        .unwrap()
        .unwrap();
    // Kind 0 (pixels) at 1,2 size 2×1, then its 8 RGBA bytes; kind 1 (copy) next.
    assert_eq!(&frame[..9], &[0, 1, 0, 2, 0, 2, 0, 1, 0]);
    assert_eq!(&frame[9..17], &[255, 128, 0, 255, 0, 64, 255, 255]);
    assert_eq!(&frame[17..30], &[1, 10, 0, 10, 0, 5, 0, 5, 0, 3, 0, 4, 0]);
    // It ends with the resize record.
    assert_eq!(&frame[frame.len() - 9..], &[2, 0, 0, 0, 0, 0, 4, 0, 3]);
    assert_eq!(events.recv().await.unwrap(), Event::Bell);
    assert_eq!(
        events.recv().await.unwrap(),
        Event::Clipboard("café !".into())
    );
    session.send(key_event(true, 0xff0d));
    session.send(pointer_event(1, 7, 9));
    // The test server hangs up after reading the input: the session reports it.
    let closed = tokio::time::timeout(std::time::Duration::from_secs(5), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(closed, Event::Closed(_)), "{closed:?}");
}

#[tokio::test]
async fn session_streams_frames_and_input() {
    let (client, srv) = tokio::io::duplex(1 << 20);
    let server = tokio::spawn(server(srv, None));
    let (cb, mut frames, mut events) = recorder();
    let (session, init) = super::session::VncSession::start(client, None, cb, None)
        .await
        .unwrap();
    assert_eq!((init.width, init.height), (W, H));
    drive(&session, &mut frames, &mut events).await;
    server.await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn through_an_ssh_tunnel() {
    use crate::ssh::auth::{AuthMethod, Credentials};
    use crate::ssh::client::{connect, Target};
    use crate::ssh::prompts::{PromptRequest, ScriptedPrompter};
    use crate::ssh::test_server as ts;

    // A VNC server on a local TCP port, reachable only through the SSH server.
    let vnc = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let vnc_port = vnc.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let (tcp, _) = vnc.accept().await.unwrap();
        super::tests::server(tcp, Some("pw")).await;
    });

    let ssh = ts::start(1, None).await;
    let target = Target {
        host: "127.0.0.1".into(),
        port: ssh.port,
        user: ts::USER.into(),
        creds: Credentials {
            method: AuthMethod::Password,
            password: Some(ts::PASSWORD.into()),
            ..Default::default()
        },
        jumps: vec![],
        known_hosts: Some(ts::temp_dir().join("kh")),
    };
    let prompter = std::sync::Arc::new(ScriptedPrompter {
        answer: Box::new(|r| {
            matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "save".into())
        }),
    });
    let conn = connect(&target, prompter).await.unwrap();
    let channel = conn
        .handle
        .channel_open_direct_tcpip("127.0.0.1", vnc_port as u32, "127.0.0.1", 0)
        .await
        .unwrap();

    let (cb, mut frames, mut events) = recorder();
    let (session, init) = super::session::VncSession::start(
        channel.into_stream(),
        Some("pw"),
        cb,
        Some(Box::new(conn)),
    )
    .await
    .unwrap();
    assert_eq!(init.name, "test");
    drive(&session, &mut frames, &mut events).await;
    server.await.unwrap();
    assert_eq!(
        *ssh.forwarded.lock().unwrap(),
        [format!("127.0.0.1:{vnc_port}")]
    );
}
