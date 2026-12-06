const fs = require('fs');
const https = require('https');
const zlib = require('zlib');
const readline = require('readline');
const mysql = require('mysql2/promise');
const { getConfig } = require('../config/configLoader');

const DEFAULT_URL = 'https://kaikki.org/frwiktionary/Fran%C3%A7ais/kaikki.org-dictionary-Fran%C3%A7ais.jsonl.gz';

const POS_MAP = {
    noun: 'Nom',
    verb: 'Verbe',
    adj: 'Adjectif',
    adv: 'Adverbe',
    prep: 'Préposition',
    conj: 'Conjonction',
    pron: 'Pronom',
    intj: 'Interjection',
    det: 'Déterminant',
    num: 'Numéral',
    name: 'Nom propre',
    phrase: 'Locution',
    prep_phrase: 'Locution',
    proverb: 'Proverbe'
};

function cleanIpa(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const inner = s.replace(/^[\\/[\]]+|[\\/[\]]+$/g, '').trim();
    return inner ? `/${inner}/`.slice(0, 120) : '';
}

function extractGender(tags = []) {
    if (!Array.isArray(tags)) return '';
    if (tags.includes('masculine') && tags.includes('feminine')) return 'm./f.';
    if (tags.includes('masculine')) return 'm.';
    if (tags.includes('feminine')) return 'f.';
    return '';
}

function extractEntry(obj) {
    if (!obj || !obj.word) return null;
    const word = String(obj.word).trim().toLowerCase();
    if (!word || word.length > 190) return null;

    let ipa = '';
    if (Array.isArray(obj.sounds)) {
        const s = obj.sounds.find((x) => x && x.ipa);
        if (s) ipa = cleanIpa(s.ipa);
    }

    const tags = Array.isArray(obj.tags) ? obj.tags : [];
    const posRaw = String(obj.pos || '').toLowerCase();
    const posTitle = String(obj.pos_title || '');
    const isFormOf = tags.includes('form-of') || /^forme\s+de/i.test(posTitle);
    let pos = POS_MAP[posRaw] || posTitle.slice(0, 60) || posRaw;
    if (/locution/i.test(posTitle)) pos = 'Locution';

    let gender = extractGender(tags);
    let lemma = '';
    const frDefs = [];

    const senses = Array.isArray(obj.senses) ? obj.senses : [];
    for (const sense of senses) {
        if (!gender) gender = extractGender(sense.tags);
        if (!lemma && Array.isArray(sense.form_of) && sense.form_of.length && sense.form_of[0].word) {
            const cand = String(sense.form_of[0].word).trim().toLowerCase().slice(0, 190);
            if (cand && cand !== word) lemma = cand;
        }
        const glosses = Array.isArray(sense.glosses) ? sense.glosses : [];
        for (const g of glosses) {
            const txt = String(g || '').trim();
            if (txt && frDefs.length < 3 && !frDefs.includes(txt)) frDefs.push(txt);
        }
    }

    if (!ipa && !pos && !frDefs.length) return null;
    return { word, ipa, pos, gender, lemma, frDefs, isPrimary: !isFormOf };
}

function mergeInBatch(map, entry) {
    const prev = map.get(entry.word);
    if (!prev) {
        map.set(entry.word, entry);
        return;
    }
    if (entry.isPrimary && !prev.isPrimary) {
        map.set(entry.word, {
            ...entry,
            ipa: entry.ipa || prev.ipa,
            gender: entry.gender || prev.gender
        });
        return;
    }
    if (!prev.ipa && entry.ipa) prev.ipa = entry.ipa;
    if (!prev.gender && entry.gender) prev.gender = entry.gender;
    if (!prev.lemma && entry.lemma && !prev.isPrimary) prev.lemma = entry.lemma;
    if (prev.isPrimary === entry.isPrimary) {
        for (const d of entry.frDefs) {
            if (prev.frDefs.length < 3 && !prev.frDefs.includes(d)) prev.frDefs.push(d);
        }
    }
}

async function flushBatch(conn, batchMap) {
    const items = Array.from(batchMap.values());
    if (!items.length) return 0;

    const placeholders = items.map(() => "(?, ?, ?, ?, ?, ?, NULL, ?)").join(',');
    const params = [];
    for (const item of items) {
        params.push(
            item.word,
            item.ipa || null,
            item.pos || null,
            item.gender || null,
            item.lemma || null,
            JSON.stringify(item.frDefs || []),
            item.isPrimary ? 'kaikki' : 'kaikki_form'
        );
    }

    const sql = `
        INSERT INTO fr_dictionary (word, ipa, pos, gender, lemma, fr_defs, zh_translation, source)
        VALUES ${placeholders}
        ON DUPLICATE KEY UPDATE
            ipa = COALESCE(NULLIF(ipa, ''), VALUES(ipa)),
            pos = IF(source = 'kaikki_form' AND VALUES(source) = 'kaikki', VALUES(pos), COALESCE(NULLIF(pos, ''), VALUES(pos))),
            gender = COALESCE(NULLIF(gender, ''), VALUES(gender)),
            lemma = IF(source = 'kaikki_form' AND VALUES(source) = 'kaikki', VALUES(lemma), COALESCE(NULLIF(lemma, ''), VALUES(lemma))),
            fr_defs = IF(source = 'kaikki_form' AND VALUES(source) = 'kaikki', VALUES(fr_defs), IF(JSON_LENGTH(fr_defs) > 0, fr_defs, VALUES(fr_defs))),
            source = IF(source = 'kaikki', 'kaikki', VALUES(source))
    `;
    await conn.query(sql, params);
    return items.length;
}

function openInputStream(sourceArg) {
    return new Promise((resolve, reject) => {
        if (!sourceArg || /^https?:\/\//i.test(sourceArg)) {
            const targetUrl = sourceArg || DEFAULT_URL;
            console.log(`[KaikkiImport] streaming from ${targetUrl}`);
            https.get(targetUrl, { headers: { 'User-Agent': 'EcouteRJ/2.2' } }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    res.resume();
                    return openInputStream(new URL(res.headers.location, targetUrl).toString()).then(resolve, reject);
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`HTTP ${res.statusCode}`));
                }
                const totalBytes = Number(res.headers['content-length'] || 0);
                let downloaded = 0;
                res.on('data', (c) => { downloaded += c.length; });
                const stream = targetUrl.endsWith('.gz') ? res.pipe(zlib.createGunzip()) : res;
                resolve({ stream, getProgress: () => (totalBytes ? `${Math.round((downloaded / totalBytes) * 100)}% (${Math.round(downloaded / 1048576)}MB/${Math.round(totalBytes / 1048576)}MB)` : `${Math.round(downloaded / 1048576)}MB`) });
            }).on('error', reject);
            return;
        }

        if (!fs.existsSync(sourceArg)) {
            return reject(new Error(`File not found: ${sourceArg}`));
        }
        const rs = fs.createReadStream(sourceArg);
        const stream = sourceArg.endsWith('.gz') ? rs.pipe(zlib.createGunzip()) : rs;
        resolve({ stream, getProgress: () => sourceArg });
    });
}

async function main() {
    const sourceArg = process.argv[2] || DEFAULT_URL;
    const dictDb = getConfig('db.dictDatabase') || 'kaikki';

    const conn = await mysql.createConnection({
        host: getConfig('db.host'),
        port: getConfig('db.port'),
        user: getConfig('db.user'),
        password: getConfig('db.password')
    });

    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dictDb}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${dictDb}\``);
    await conn.query(`
        CREATE TABLE IF NOT EXISTS fr_dictionary (
            word VARCHAR(191) NOT NULL PRIMARY KEY,
            ipa VARCHAR(128) DEFAULT NULL,
            pos VARCHAR(64) DEFAULT NULL,
            gender VARCHAR(32) DEFAULT NULL,
            lemma VARCHAR(191) DEFAULT NULL,
            fr_defs JSON DEFAULT NULL,
            zh_translation TEXT DEFAULT NULL,
            source VARCHAR(32) DEFAULT 'auto',
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await conn.query('SET SESSION unique_checks = 0');

    const { stream, getProgress } = await openInputStream(sourceArg);
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    const BATCH_SIZE = 2000;
    let batchMap = new Map();
    let linesRead = 0;
    let rowsWritten = 0;
    const t0 = Date.now();

    for await (const line of rl) {
        if (!line.trim()) continue;
        linesRead += 1;
        try {
            const entry = extractEntry(JSON.parse(line));
            if (entry) mergeInBatch(batchMap, entry);
        } catch (_) { }

        if (batchMap.size >= BATCH_SIZE) {
            rowsWritten += await flushBatch(conn, batchMap);
            batchMap = new Map();
            if (linesRead % 50000 < BATCH_SIZE) {
                const sec = Math.round((Date.now() - t0) / 1000);
                console.log(`[KaikkiImport] lines=${linesRead} written=${rowsWritten} dl=${getProgress()} elapsed=${sec}s`);
            }
        }
    }

    if (batchMap.size) {
        rowsWritten += await flushBatch(conn, batchMap);
    }

    await conn.query('SET SESSION unique_checks = 1');
    const [[countRow]] = await conn.query('SELECT COUNT(*) AS cnt FROM fr_dictionary');
    const totalSec = Math.round((Date.now() - t0) / 1000);
    console.log(`[KaikkiImport] DONE! lines=${linesRead}, unique_rows=${countRow.cnt}, elapsed=${totalSec}s`);
    await conn.end();
}

main().catch((err) => {
    console.error('[KaikkiImport] fatal:', err);
    process.exit(1);
});
