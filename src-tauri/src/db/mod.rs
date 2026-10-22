//! PostgreSQL connections for the database tabs: the driver (tokio-postgres)
//! is built in. A connection goes straight to the server or through an SSH
//! tunnel, with or without TLS; queries use the simple protocol, so every
//! value arrives as text and scripts with several statements just work.

pub mod schema;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_postgres::config::SslMode as PgSslMode;
use tokio_postgres::{AsyncMessage, CancelToken, Client, NoTls, SimpleQueryMessage};

use crate::error::{Error, Result};
use crate::ssh::client::Connection as SshConnection;

/// A byte stream to the server: TCP, or an SSH direct-tcpip channel. (A
/// concrete type, not `Box<dyn …>`: the TLS futures must be provably `Send`.)
pub enum Io {
    Tcp(tokio::net::TcpStream),
    Ssh(russh::ChannelStream<russh::client::Msg>),
}

impl AsyncRead for Io {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            Io::Tcp(s) => std::pin::Pin::new(s).poll_read(cx, buf),
            Io::Ssh(s) => std::pin::Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for Io {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        match self.get_mut() {
            Io::Tcp(s) => std::pin::Pin::new(s).poll_write(cx, buf),
            Io::Ssh(s) => std::pin::Pin::new(s).poll_write(cx, buf),
        }
    }
    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            Io::Tcp(s) => std::pin::Pin::new(s).poll_flush(cx),
            Io::Ssh(s) => std::pin::Pin::new(s).poll_flush(cx),
        }
    }
    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            Io::Tcp(s) => std::pin::Pin::new(s).poll_shutdown(cx),
            Io::Ssh(s) => std::pin::Pin::new(s).poll_shutdown(cx),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum SslMode {
    Disable,
    /// TLS when the server offers it (no certificate check), else plain.
    #[default]
    Prefer,
    /// TLS required, certificate not checked (libpq's "require").
    Require,
    /// TLS with a certificate trusted by the system roots, for this host name.
    VerifyFull,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectOptions {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub database: String,
    #[serde(default)]
    pub ssl_mode: SslMode,
    #[serde(default)]
    pub read_only: bool,
}

/// How to reach the server again (the cancel request needs its own connection).
#[derive(Clone)]
pub enum Route {
    Direct,
    Tunnel(Arc<SshConnection>),
}

impl Route {
    /// A new stream to `host:port` (owned future: it can run in a spawned task).
    pub fn open(
        &self,
        host: &str,
        port: u16,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Io>> + Send + 'static>> {
        let host = host.to_string();
        match self.clone() {
            Route::Direct => Box::pin(async move {
                let s = tokio::time::timeout(
                    Duration::from_secs(15),
                    tokio::net::TcpStream::connect((host.as_str(), port)),
                )
                .await
                .map_err(|_| {
                    Error::coded_arg(
                        "db.timeout",
                        format!("{host}:{port}"),
                        "connection timed out",
                    )
                })??;
                let _ = s.set_nodelay(true);
                Ok(Io::Tcp(s))
            }),
            Route::Tunnel(conn) => Box::pin(async move {
                let ch = conn
                    .handle
                    .channel_open_direct_tcpip(host.clone(), port as u32, "127.0.0.1", 0)
                    .await
                    .map_err(|e| {
                        Error::coded_arg(
                            "db.tunnel_failed",
                            format!("{host}:{port}"),
                            e.to_string(),
                        )
                    })?;
                Ok(Io::Ssh(ch.into_stream()))
            }),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbInfo {
    pub server_version: String,
    pub database: String,
    pub user: String,
    pub read_only: bool,
    pub tls: bool,
}

pub struct DbSession {
    client: Client,
    cancel: CancelToken,
    route: Route,
    opts: ConnectOptions,
    tls: Option<Arc<rustls::ClientConfig>>,
    notices: Arc<Mutex<Vec<String>>>,
    task: tokio::task::JoinHandle<()>,
    pub info: DbInfo,
}

impl Drop for DbSession {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn tls_config(verify: bool) -> Arc<rustls::ClientConfig> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .expect("ring supports the default TLS versions");
    let config = if verify {
        let roots = rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        builder.with_root_certificates(roots).with_no_client_auth()
    } else {
        builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AnyCert(provider)))
            .with_no_client_auth()
    };
    Arc::new(config)
}

/// sslmode=prefer / require: encrypted, but any certificate is accepted (as libpq does).
#[derive(Debug)]
struct AnyCert(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for AnyCert {
    fn verify_server_cert(
        &self,
        _: &rustls::pki_types::CertificateDer<'_>,
        _: &[rustls::pki_types::CertificateDer<'_>],
        _: &rustls::pki_types::ServerName<'_>,
        _: &[u8],
        _: rustls::pki_types::UnixTime,
    ) -> std::result::Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

fn pg_error(e: tokio_postgres::Error) -> Error {
    if let Some(db) = e.as_db_error() {
        let code = db.code().code();
        let key = match code {
            "28P01" | "28000" => "db.auth_failed",
            "3D000" => "db.no_database",
            _ => "db.server",
        };
        return Error::coded_arg(key, db.message().to_string(), db.message().to_string());
    }
    // The useful part is often in the cause ("invalid configuration: password missing").
    let msg = match std::error::Error::source(&e) {
        Some(cause) => format!("{e}: {cause}"),
        None => e.to_string(),
    };
    if msg.contains("password missing") {
        return Error::coded("db.password_required", msg);
    }
    Error::coded_arg("db.failed", msg.clone(), msg)
}

impl DbSession {
    pub async fn connect(
        route: Route,
        opts: ConnectOptions,
        password: Option<&str>,
    ) -> Result<Self> {
        let mut config = tokio_postgres::Config::new();
        config
            .host(&opts.host)
            .port(opts.port)
            .user(&opts.user)
            .dbname(if opts.database.is_empty() {
                "postgres"
            } else {
                &opts.database
            })
            .application_name("Orbit")
            .connect_timeout(Duration::from_secs(15));
        if let Some(p) = password {
            config.password(p);
        }
        let notices = Arc::new(Mutex::new(Vec::new()));
        let modes: &[(PgSslMode, bool)] = match opts.ssl_mode {
            SslMode::Disable => &[(PgSslMode::Disable, false)],
            SslMode::Prefer => &[(PgSslMode::Require, true), (PgSslMode::Disable, false)],
            SslMode::Require | SslMode::VerifyFull => &[(PgSslMode::Require, true)],
        };
        let mut last_err = None;
        for &(mode, use_tls) in modes {
            config.ssl_mode(mode);
            let stream = route.open(&opts.host, opts.port).await?;
            let attempt = if use_tls {
                let tls = tls_config(opts.ssl_mode == SslMode::VerifyFull);
                start(&config, stream, Some(tls.clone()), notices.clone())
                    .await
                    .map(|(c, t)| (c, t, Some(tls)))
            } else {
                start(&config, stream, None, notices.clone())
                    .await
                    .map(|(c, t)| (c, t, None))
            };
            match attempt {
                Ok((client, task, tls)) => {
                    return Self::ready(client, task, tls, route, opts, notices).await;
                }
                // Prefer: a server without TLS refuses the TLS request; try plain.
                Err(StartError::Pg(e))
                    if opts.ssl_mode == SslMode::Prefer && use_tls && e.as_db_error().is_none() =>
                {
                    last_err = Some(e);
                }
                Err(StartError::Pg(e)) => return Err(pg_error(e)),
                Err(StartError::Other(e)) => return Err(e),
            }
        }
        Err(pg_error(last_err.expect("at least one attempt")))
    }

    async fn ready(
        client: Client,
        task: tokio::task::JoinHandle<()>,
        tls: Option<Arc<rustls::ClientConfig>>,
        route: Route,
        opts: ConnectOptions,
        notices: Arc<Mutex<Vec<String>>>,
    ) -> Result<Self> {
        if opts.read_only {
            client
                .batch_execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
                .await
                .map_err(pg_error)?;
        }
        let rows = client
            .simple_query(
                "SELECT current_setting('server_version'), current_database(), current_user",
            )
            .await
            .map_err(pg_error)?;
        let mut info = DbInfo {
            server_version: String::new(),
            database: String::new(),
            user: String::new(),
            read_only: opts.read_only,
            tls: tls.is_some(),
        };
        for m in rows {
            if let SimpleQueryMessage::Row(r) = m {
                info.server_version = r.get(0).unwrap_or_default().to_string();
                info.database = r.get(1).unwrap_or_default().to_string();
                info.user = r.get(2).unwrap_or_default().to_string();
            }
        }
        Ok(Self {
            cancel: client.cancel_token(),
            client,
            route,
            opts,
            tls,
            notices,
            task,
            info,
        })
    }

    /// Asks the server to stop the running statement.
    pub fn cancel(
        &self,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + 'static>> {
        let open = self.route.open(&self.opts.host, self.opts.port);
        let token = self.cancel.clone();
        let tls = self.tls.clone();
        let host = self.opts.host.clone();
        Box::pin(async move {
            let stream = open.await?;
            match tls {
                Some(tls) => {
                    let mut make = tokio_postgres_rustls::MakeRustlsConnect::new((*tls).clone());
                    let connect = tokio_postgres::tls::MakeTlsConnect::<Io>::make_tls_connect(
                        &mut make, &host,
                    )
                    .map_err(|e| Error::Other(e.to_string()))?;
                    token.cancel_query_raw(stream, connect).await
                }
                None => token.cancel_query_raw(stream, NoTls).await,
            }
            .map_err(pg_error)
        })
    }

    pub async fn rows(&self, sql: &str) -> Result<Vec<Vec<Option<String>>>> {
        let msgs = self.client.simple_query(sql).await.map_err(pg_error)?;
        Ok(msgs
            .into_iter()
            .filter_map(|m| match m {
                SimpleQueryMessage::Row(r) => {
                    Some((0..r.len()).map(|i| r.get(i).map(str::to_string)).collect())
                }
                _ => None,
            })
            .collect())
    }

    /// Runs a script; each statement gives a result. At most `max_rows` rows
    /// are kept per result (the rest is cancelled and marked truncated).
    pub async fn run(self: &Arc<Self>, sql: &str, max_rows: usize) -> QueryOutput {
        self.notices.lock().unwrap().clear();
        let mut out = QueryOutput::default();
        let started = Instant::now();
        let mut stmt_start = Instant::now();
        let mut current: Option<QueryResult> = None;
        let mut cancelled_by_us = false;
        match self.client.simple_query_raw(sql).await {
            Err(e) => out.error = Some(ErrorInfo::from(e)),
            Ok(stream) => {
                let mut stream = std::pin::pin!(stream);
                while let Some(msg) = stream.next().await {
                    match msg {
                        Ok(SimpleQueryMessage::RowDescription(cols)) => {
                            current = Some(QueryResult {
                                columns: cols.iter().map(|c| c.name().to_string()).collect(),
                                ..Default::default()
                            });
                        }
                        Ok(SimpleQueryMessage::Row(r)) => {
                            let res = current.get_or_insert_with(|| QueryResult {
                                columns: r.columns().iter().map(|c| c.name().to_string()).collect(),
                                ..Default::default()
                            });
                            if res.rows.len() < max_rows {
                                res.rows.push(
                                    (0..r.len()).map(|i| r.get(i).map(str::to_string)).collect(),
                                );
                            } else if !res.truncated {
                                res.truncated = true;
                                cancelled_by_us = true;
                                let cancel = self.cancel();
                                tokio::spawn(async move {
                                    let _ = cancel.await;
                                });
                            }
                        }
                        Ok(SimpleQueryMessage::CommandComplete(n)) => {
                            let mut res = current.take().unwrap_or_default();
                            res.rows_affected = Some(n);
                            res.ms = stmt_start.elapsed().as_millis() as u64;
                            out.results.push(res);
                            stmt_start = Instant::now();
                        }
                        Ok(_) => {}
                        Err(e) => {
                            let info = ErrorInfo::from(e);
                            // Our own cancel after enough rows is not a failure.
                            if cancelled_by_us && info.code.as_deref() == Some("57014") {
                                if let Some(mut res) = current.take() {
                                    res.ms = stmt_start.elapsed().as_millis() as u64;
                                    out.results.push(res);
                                }
                            } else {
                                out.error = Some(info);
                            }
                            break;
                        }
                    }
                }
            }
        }
        if let Some(res) = current.take() {
            out.results.push(res);
        }
        out.ms = started.elapsed().as_millis() as u64;
        // Notices arrive on the connection task; give the last ones a moment.
        tokio::task::yield_now().await;
        out.notices = std::mem::take(&mut *self.notices.lock().unwrap());
        out
    }
}

enum StartError {
    Pg(tokio_postgres::Error),
    Other(Error),
}

impl From<tokio_postgres::Error> for StartError {
    fn from(e: tokio_postgres::Error) -> Self {
        StartError::Pg(e)
    }
}

/// Starts the connection task; notices are collected for the running query.
async fn start(
    config: &tokio_postgres::Config,
    stream: Io,
    tls: Option<Arc<rustls::ClientConfig>>,
    notices: Arc<Mutex<Vec<String>>>,
) -> std::result::Result<(Client, tokio::task::JoinHandle<()>), StartError> {
    fn drive<S, T>(
        mut conn: tokio_postgres::Connection<S, T>,
        notices: Arc<Mutex<Vec<String>>>,
    ) -> tokio::task::JoinHandle<()>
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
        T: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        tokio::spawn(async move {
            let mut messages = futures_util::stream::poll_fn(move |cx| conn.poll_message(cx));
            while let Some(m) = messages.next().await {
                match m {
                    Ok(AsyncMessage::Notice(n)) => {
                        notices
                            .lock()
                            .unwrap()
                            .push(format!("{}: {}", n.severity(), n.message()));
                    }
                    Ok(_) => {}
                    Err(_) => break,
                }
            }
        })
    }
    match tls {
        Some(tls) => {
            let mut make = tokio_postgres_rustls::MakeRustlsConnect::new((*tls).clone());
            let host = match config.get_hosts().first() {
                Some(tokio_postgres::config::Host::Tcp(h)) => h.clone(),
                _ => "localhost".into(),
            };
            let connect =
                tokio_postgres::tls::MakeTlsConnect::<Io>::make_tls_connect(&mut make, &host)
                    .map_err(|e| StartError::Other(Error::Other(format!("tls: {e}"))))?;
            let (client, conn) = config.connect_raw(stream, connect).await?;
            Ok((client, drive(conn, notices)))
        }
        None => {
            let (client, conn) = config.connect_raw(stream, NoTls).await?;
            Ok((client, drive(conn, notices)))
        }
    }
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    /// Rows returned or changed (CommandComplete).
    pub rows_affected: Option<u64>,
    pub truncated: bool,
    pub ms: u64,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorInfo {
    pub message: String,
    pub code: Option<String>,
    pub detail: Option<String>,
    pub hint: Option<String>,
    /// 1-based character position in the statement, when the server gives one.
    pub position: Option<u32>,
}

impl From<tokio_postgres::Error> for ErrorInfo {
    fn from(e: tokio_postgres::Error) -> Self {
        match e.as_db_error() {
            Some(db) => ErrorInfo {
                message: db.message().to_string(),
                code: Some(db.code().code().to_string()),
                detail: db.detail().map(str::to_string),
                hint: db.hint().map(str::to_string),
                position: match db.position() {
                    Some(tokio_postgres::error::ErrorPosition::Original(p)) => Some(*p),
                    _ => None,
                },
            },
            None => ErrorInfo {
                message: e.to_string(),
                ..Default::default()
            },
        }
    }
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryOutput {
    pub results: Vec<QueryResult>,
    pub error: Option<ErrorInfo>,
    pub notices: Vec<String>,
    pub ms: u64,
}

/// Open database sessions by id.
#[derive(Default)]
pub struct DbHub(Mutex<HashMap<String, Arc<DbSession>>>);

impl DbHub {
    pub fn insert(&self, id: String, s: DbSession) {
        self.0.lock().unwrap().insert(id, Arc::new(s));
    }
    pub fn get(&self, id: &str) -> Result<Arc<DbSession>> {
        self.0
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| Error::SessionNotFound(id.to_string()))
    }
    pub fn remove(&self, id: &str) {
        self.0.lock().unwrap().remove(id);
    }
}
