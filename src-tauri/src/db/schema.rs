//! What the explorer and autocompletion know about a database, read from the
//! system catalogs in a few queries.

use serde::Serialize;

use super::DbSession;
use crate::error::Result;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Schema {
    pub databases: Vec<String>,
    pub schemas: Vec<String>,
    pub tables: Vec<Table>,
    pub functions: Vec<Function>,
    pub enums: Vec<Enum>,
    pub foreign_keys: Vec<ForeignKey>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub schema: String,
    pub name: String,
    /// "table", "view", "materialized", "partitioned", "foreign".
    pub kind: String,
    pub rows: i64,
    pub bytes: i64,
    pub comment: Option<String>,
    pub columns: Vec<Column>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub default: Option<String>,
    pub primary_key: bool,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Function {
    pub schema: String,
    pub name: String,
    pub args: String,
    pub returns: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Enum {
    pub schema: String,
    pub name: String,
    pub labels: Vec<String>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKey {
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
    pub ref_schema: String,
    pub ref_table: String,
    pub ref_columns: Vec<String>,
}

const USER_SCHEMAS: &str =
    "n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast_temp_%'";

fn s(v: &Option<String>) -> String {
    v.clone().unwrap_or_default()
}

/// Postgres text arrays as the simple protocol gives them: {a,b,"c d"}.
fn text_array(v: &Option<String>) -> Vec<String> {
    let Some(raw) = v.as_deref() else {
        return vec![];
    };
    let inner = raw.trim_start_matches('{').trim_end_matches('}');
    if inner.is_empty() {
        return vec![];
    }
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => quoted = !quoted,
            '\\' if quoted => {
                if let Some(n) = chars.next() {
                    cur.push(n);
                }
            }
            ',' if !quoted => out.push(std::mem::take(&mut cur)),
            c => cur.push(c),
        }
    }
    out.push(cur);
    out
}

pub async fn load(db: &DbSession) -> Result<Schema> {
    let mut schema = Schema {
        databases: db
            .rows("SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname")
            .await?
            .iter()
            .map(|r| s(&r[0]))
            .collect(),
        schemas: db
            .rows(&format!(
                "SELECT n.nspname FROM pg_namespace n WHERE {USER_SCHEMAS} ORDER BY n.nspname = 'public' DESC, n.nspname"
            ))
            .await?
            .iter()
            .map(|r| s(&r[0]))
            .collect(),
        ..Default::default()
    };

    let tables = db
        .rows(&format!(
            "SELECT n.nspname, c.relname, c.relkind, GREATEST(c.reltuples, 0)::bigint,
                    CASE WHEN c.relkind IN ('r','m','p') THEN pg_total_relation_size(c.oid) ELSE 0 END,
                    obj_description(c.oid, 'pg_class'), c.oid
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relkind IN ('r','v','m','p','f') AND NOT c.relispartition AND {USER_SCHEMAS}
             ORDER BY n.nspname, c.relname
             LIMIT 20000"
        ))
        .await?;
    let mut by_oid = std::collections::HashMap::new();
    for r in &tables {
        by_oid.insert(s(&r[6]), schema.tables.len());
        schema.tables.push(Table {
            schema: s(&r[0]),
            name: s(&r[1]),
            kind: match r[2].as_deref() {
                Some("v") => "view",
                Some("m") => "materialized",
                Some("p") => "partitioned",
                Some("f") => "foreign",
                _ => "table",
            }
            .into(),
            rows: s(&r[3]).parse().unwrap_or(0),
            bytes: s(&r[4]).parse().unwrap_or(0),
            comment: r[5].clone(),
            columns: vec![],
        });
    }

    let columns = db
        .rows(&format!(
            "SELECT a.attrelid, a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull,
                    pg_get_expr(d.adbin, d.adrelid),
                    EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = a.attrelid AND k.contype = 'p' AND a.attnum = ANY (k.conkey))
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
             LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r','v','m','p','f') AND {USER_SCHEMAS}
             ORDER BY a.attrelid, a.attnum
             LIMIT 200000"
        ))
        .await?;
    for r in &columns {
        if let Some(&i) = by_oid.get(&s(&r[0])) {
            schema.tables[i].columns.push(Column {
                name: s(&r[1]),
                data_type: s(&r[2]),
                nullable: r[3].as_deref() == Some("t"),
                default: r[4].clone(),
                primary_key: r[5].as_deref() == Some("t"),
            });
        }
    }

    schema.foreign_keys = db
        .rows(&format!(
            "SELECT n.nspname, c.relname,
                    ARRAY(SELECT a.attname FROM unnest(k.conkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY u.i),
                    rn.nspname, rc.relname,
                    ARRAY(SELECT a.attname FROM unnest(k.confkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n ORDER BY u.i)
             FROM pg_constraint k
             JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_class rc ON rc.oid = k.confrelid JOIN pg_namespace rn ON rn.oid = rc.relnamespace
             WHERE k.contype = 'f' AND {USER_SCHEMAS}
             LIMIT 20000"
        ))
        .await?
        .iter()
        .map(|r| ForeignKey {
            schema: s(&r[0]),
            table: s(&r[1]),
            columns: text_array(&r[2]),
            ref_schema: s(&r[3]),
            ref_table: s(&r[4]),
            ref_columns: text_array(&r[5]),
        })
        .collect();

    schema.functions = db
        .rows(&format!(
            "SELECT n.nspname, p.proname, pg_get_function_arguments(p.oid), pg_get_function_result(p.oid)
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE {USER_SCHEMAS} AND p.prokind IN ('f', 'p')
             ORDER BY 1, 2 LIMIT 5000"
        ))
        .await?
        .iter()
        .map(|r| Function {
            schema: s(&r[0]),
            name: s(&r[1]),
            args: s(&r[2]),
            returns: s(&r[3]),
        })
        .collect();

    let enums = db
        .rows(&format!(
            "SELECT n.nspname, t.typname, e.enumlabel
             FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace
             WHERE {USER_SCHEMAS}
             ORDER BY n.nspname, t.typname, e.enumsortorder LIMIT 20000"
        ))
        .await?;
    for r in &enums {
        let (sch, name) = (s(&r[0]), s(&r[1]));
        match schema.enums.last_mut() {
            Some(e) if e.schema == sch && e.name == name => e.labels.push(s(&r[2])),
            _ => schema.enums.push(Enum {
                schema: sch,
                name,
                labels: vec![s(&r[2])],
            }),
        }
    }
    Ok(schema)
}

#[cfg(test)]
mod tests {
    use super::text_array;

    #[test]
    fn parses_text_arrays() {
        assert_eq!(text_array(&Some("{id,user_id}".into())), ["id", "user_id"]);
        assert_eq!(
            text_array(&Some("{\"Weird, name\",x}".into())),
            ["Weird, name", "x"]
        );
        assert!(text_array(&Some("{}".into())).is_empty());
        assert!(text_array(&None).is_empty());
    }
}
