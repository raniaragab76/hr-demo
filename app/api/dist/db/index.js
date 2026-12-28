'use strict';
/* Thin data layer. Postgres only - locally the Postgres engine (PGlite, WASM) writes to a
   directory; in production DATABASE_URL points at a real Postgres server and the SQL, the
   types and the results are identical. */
const path = require('node:path');
const fs = require('node:fs');
const PG_TYPES = {
    20: Number, 1700: Number, 1082: v => v, 1083: v => v,
    1114: v => String(v).replace('T', ' ').slice(0, 19),
    1184: v => String(v).replace('T', ' ').slice(0, 19),
};
let driver = null;
let mode = null;
function numbered(sql) {
    let out = '', n = 0, quote = null;
    for (let i = 0; i < sql.length; i++) {
        const ch = sql[i];
        if (quote) {
            out += ch;
            if (ch === quote) {
                if (sql[i + 1] === quote)
                    out += sql[++i];
                else
                    quote = null;
            }
            continue;
        }
        if (ch === "'" || ch === '"') {
            quote = ch;
            out += ch;
            continue;
        }
        if (ch === '?') {
            out += '$' + (++n);
            continue;
        }
        out += ch;
    }
    return out;
}
function isInsert(sql) {
    return /^\s*insert\s+into\s+[\w."]+\s*\(?/i.test(sql) && !/returning\s/i.test(sql);
}
async function init() {
    if (process.env.DATABASE_URL) {
        const pg = require('pg');
        for (const [oid, fn] of Object.entries(PG_TYPES))
            pg.types.setTypeParser(Number(oid), fn);
        const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
        driver = {
            query: async (sql, params) => { const r = await pool.query(sql, params); return { rows: r.rows, rowCount: r.rowCount }; },
            exec: async (sql) => { await pool.query(sql); },
            close: () => pool.end(),
        };
        mode = 'postgres';
    }
    else {
        const { PGlite } = require('@electric-sql/pglite');
        const dir = process.env.HR_DATA_DIR || path.join(__dirname, '..', 'data', 'pg');
        fs.mkdirSync(dir, { recursive: true });
        const lite = await PGlite.create({ dataDir: dir, parsers: PG_TYPES });
        driver = {
            query: async (sql, params) => { const r = await lite.query(sql, params); return { rows: r.rows || [], rowCount: r.affectedRows ?? (r.rows || []).length }; },
            exec: async (sql) => { await lite.exec(sql); },
            close: () => lite.close(),
        };
        mode = 'pglite (embedded postgres)';
    }
    await driver.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
    await driver.exec(fs.readFileSync(path.join(__dirname, 'control-schema.sql'), 'utf8'));
    return mode;
}
async function query(sql, params = []) {
    if (!driver)
        throw new Error('db.init() not called');
    return driver.query(numbered(sql), params);
}
async function all(sql, params = []) { return (await query(sql, params)).rows; }
async function get(sql, params = []) { return (await query(sql, params)).rows[0]; }
const idColumn = new Map(); // table -> has an "id" column (sessions and logs do not)
async function tableHasId(table) {
    const key = table.replace(/"/g, '').toLowerCase();
    if (!idColumn.has(key)) {
        const r = await query(`SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = 'id'`, [key]);
        idColumn.set(key, r.rows.length > 0);
    }
    return idColumn.get(key);
}
async function run(sql, params = []) {
    let text = sql;
    if (isInsert(sql)) {
        const m = sql.match(/^\s*insert\s+into\s+[\w."]+/i);
        const table = m ? m[0].replace(/^\s*insert\s+into\s+/i, '') : '';
        if (table && await tableHasId(table))
            text = sql.replace(/;?\s*$/, '') + ' RETURNING id';
    }
    const r = await query(text, params);
    return { lastInsertRowid: r.rows[0] ? r.rows[0].id : undefined, changes: r.rowCount };
}
async function exec(sql) { if (!driver)
    throw new Error('db.init() not called'); return driver.exec(sql); }
let chain = Promise.resolve();
function tx(fn) {
    const next = chain.then(async () => {
        await exec('BEGIN');
        try {
            const out = await fn();
            await exec('COMMIT');
            return out;
        }
        catch (err) {
            await exec('ROLLBACK');
            throw err;
        }
    });
    chain = next.catch(() => { });
    return next;
}
module.exports = { init, all, get, run, exec, query, tx, close: () => driver && driver.close(), get mode() { return mode; } };
