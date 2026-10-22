//! Against a real PostgreSQL: set ORBIT_TEST_PG=host:port:user:password (for
//! example a `docker run -p 5433:5432 -e POSTGRES_PASSWORD=pw postgres:17`).
//! Without it the tests print a note and pass.

use std::sync::Arc;

use super::*;

fn target() -> Option<(ConnectOptions, String)> {
    let v = std::env::var("ORBIT_TEST_PG").ok()?;
    let mut p = v.splitn(4, ':');
    let host = p.next()?.to_string();
    let port = p.next()?.parse().ok()?;
    let user = p.next()?.to_string();
    let password = p.next()?.to_string();
    Some((
        ConnectOptions {
            host,
            port,
            user,
            database: "postgres".into(),
            ssl_mode: SslMode::Prefer,
            read_only: false,
        },
        password,
    ))
}

async fn session() -> Option<Arc<DbSession>> {
    let Some((opts, pw)) = target() else {
        eprintln!("ORBIT_TEST_PG not set: skipping PostgreSQL test");
        return None;
    };
    Some(Arc::new(
        DbSession::connect(Route::Direct, opts, Some(&pw))
            .await
            .unwrap(),
    ))
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_scripts_and_reads_schema() {
    let Some(db) = session().await else { return };
    assert!(!db.info.server_version.is_empty());
    let out = db
        .run(
            "DROP SCHEMA IF EXISTS orbit_t CASCADE; CREATE SCHEMA orbit_t;
             CREATE TYPE orbit_t.mood AS ENUM ('ok', 'sad');
             CREATE TABLE orbit_t.users (id serial PRIMARY KEY, email text NOT NULL, mood orbit_t.mood);
             CREATE TABLE orbit_t.orders (id serial PRIMARY KEY, user_id int REFERENCES orbit_t.users(id));
",
            1000,
        )
        .await;
    assert!(out.error.is_none(), "{:?}", out.error);
    // One string is one implicit transaction: an error rolls all of it back,
    // which is why the console sends statements one by one.
    let out = db
        .run(
            "INSERT INTO orbit_t.users (email) VALUES ('z@x'); INSERT INTO orbit_t.users (email) VALUES (NULL)",
            1000,
        )
        .await;
    let err = out.error.expect("not null violation");
    assert_eq!(err.code.as_deref(), Some("23502"));
    assert_eq!(
        db.rows("SELECT count(*) FROM orbit_t.users").await.unwrap()[0][0].as_deref(),
        Some("0")
    );

    let out = db
        .run(
            "INSERT INTO orbit_t.users (email) VALUES ('a@x'), ('b@x');
             DO $$ BEGIN RAISE NOTICE 'hello'; END $$;
             SELECT id, email, NULL AS nothing FROM orbit_t.users ORDER BY id;",
            1000,
        )
        .await;
    assert!(out.error.is_none(), "{:?}", out.error);
    assert_eq!(out.results[0].rows_affected, Some(2));
    let sel = out.results.last().unwrap();
    assert_eq!(sel.columns, ["id", "email", "nothing"]);
    assert_eq!(sel.rows[0][1].as_deref(), Some("a@x"));
    assert_eq!(sel.rows[0][2], None);
    assert!(
        out.notices.iter().any(|n| n.contains("hello")),
        "{:?}",
        out.notices
    );

    let schema = super::schema::load(&db).await.unwrap();
    let users = schema
        .tables
        .iter()
        .find(|t| t.schema == "orbit_t" && t.name == "users")
        .unwrap();
    assert!(users
        .columns
        .iter()
        .any(|c| c.name == "id" && c.primary_key));
    assert!(schema
        .foreign_keys
        .iter()
        .any(|f| f.table == "orders" && f.ref_table == "users"));
    assert_eq!(
        schema
            .enums
            .iter()
            .find(|e| e.name == "mood")
            .unwrap()
            .labels,
        ["ok", "sad"]
    );
    db.run("DROP SCHEMA orbit_t CASCADE", 10).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn truncates_big_results_and_cancels() {
    let Some(db) = session().await else { return };
    let out = db
        .run("SELECT g FROM generate_series(1, 200000) g", 500)
        .await;
    assert!(out.error.is_none(), "{:?}", out.error);
    assert_eq!(out.results[0].rows.len(), 500);
    assert!(out.results[0].truncated);

    let d2 = db.clone();
    let slow = tokio::spawn(async move { d2.run("SELECT pg_sleep(30)", 10).await });
    tokio::time::sleep(Duration::from_millis(500)).await;
    db.cancel().await.unwrap();
    let out = tokio::time::timeout(Duration::from_secs(5), slow)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(out.error.unwrap().code.as_deref(), Some("57014"));
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_password_asks_for_one() {
    let Some((opts, _)) = target() else { return };
    let err = DbSession::connect(Route::Direct, opts, None)
        .await
        .err()
        .unwrap();
    assert_eq!(err.code(), Some("db.password_required"), "{err}");
}

#[tokio::test(flavor = "multi_thread")]
async fn through_an_ssh_tunnel_with_cancel() {
    use crate::ssh::auth::{AuthMethod, Credentials};
    use crate::ssh::client::{connect, Target};
    use crate::ssh::prompts::{PromptRequest, ScriptedPrompter};
    use crate::ssh::test_server as ts;

    let Some((opts, pw)) = target() else { return };
    let ssh = ts::start(1, None).await;
    let t = Target {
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
    let prompter = Arc::new(ScriptedPrompter {
        answer: Box::new(|r| {
            matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "save".into())
        }),
    });
    let conn = connect(&t, prompter).await.unwrap();
    let db = Arc::new(
        DbSession::connect(Route::Tunnel(Arc::new(conn)), opts.clone(), Some(&pw))
            .await
            .unwrap(),
    );
    let out = db.run("SELECT 40 + 2", 10).await;
    assert_eq!(out.results[0].rows[0][0].as_deref(), Some("42"));
    // The cancel request opens its own channel through the tunnel.
    let d2 = db.clone();
    let slow = tokio::spawn(async move { d2.run("SELECT pg_sleep(30)", 10).await });
    tokio::time::sleep(Duration::from_millis(500)).await;
    db.cancel().await.unwrap();
    let out = tokio::time::timeout(Duration::from_secs(5), slow)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(out.error.unwrap().code.as_deref(), Some("57014"));
    assert!(ssh
        .forwarded
        .lock()
        .unwrap()
        .iter()
        .all(|a| a == &format!("{}:{}", opts.host, opts.port)));
}
