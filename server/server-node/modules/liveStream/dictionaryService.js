const { randomUUID } = require('crypto');
const https = require('https');
const { SocksProxyAgent } = require('socks-proxy-agent');
const db = require('../../db/connection');
const { getConfig } = require('../../config/configLoader');

const WORD_CACHE = new Map();
const CONTEXT_CACHE = new Map();
const MAX_MEM_CACHE = 2000;
let tableInitPromise = null;

function safeConfig(key, fallback = null) {
    try {
        const val = getConfig(key);
        return val !== null && val !== undefined && val !== '' ? val : fallback;
    } catch (_) {
        return fallback;
    }
}

function getProxyAgent() {
    if (String(process.env.LIVE_USE_PROXY || '').toLowerCase() !== 'true') return undefined;
    const url = process.env.SOCKS_URL || safeConfig('public.SOCKS_URL');
    return url ? new SocksProxyAgent(url) : undefined;
}

function setBounded(map, key, val) {
    if (map.size >= MAX_MEM_CACHE) {
        const firstKey = map.keys().next().value;
        map.delete(firstKey);
    }
    map.set(key, val);
}

function getDictDbName() {
    return safeConfig('db.dictDatabase', 'kaikki');
}

function ensureTable() {
    if (tableInitPromise) return tableInitPromise;
    const dbName = getDictDbName();
    const sql = `
        CREATE TABLE IF NOT EXISTS fr_dictionary (
            word VARCHAR(191) NOT NULL PRIMARY KEY,
            ipa VARCHAR(128) DEFAULT NULL,
            pos VARCHAR(64) DEFAULT NULL,
            gender VARCHAR(32) DEFAULT NULL,
            lemma VARCHAR(191) DEFAULT NULL,
            fr_defs JSON DEFAULT NULL,
            fr_defs_zh JSON DEFAULT NULL,
            zh_translation TEXT DEFAULT NULL,
            source VARCHAR(32) DEFAULT 'auto',
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `;
    tableInitPromise = db.execute(dbName, sql)
        .then(async () => {
            const cols = await db.execute(
                dbName,
                "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'fr_dictionary' AND COLUMN_NAME = 'fr_defs_zh'",
                [dbName]
            );
            if (!cols || !cols.length) {
                await db.execute(dbName, 'ALTER TABLE fr_dictionary ADD COLUMN fr_defs_zh JSON DEFAULT NULL');
            }
        })
        .catch((err) => {
            tableInitPromise = null;
            console.error('[Dictionary] init table failed:', err && err.message);
            return null;
        });
    return tableInitPromise;
}

function parseJsonArray(val) {
    if (Array.isArray(val)) return val;
    if (typeof val === 'string' && val) {
        try {
            const parsed = JSON.parse(val);
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }
    return [];
}

async function queryDbEntry(wordKey) {
    try {
        await ensureTable();
        const dbName = getDictDbName();
        const rows = await db.execute(
            dbName,
            'SELECT word, ipa, pos, gender, lemma, fr_defs, fr_defs_zh, zh_translation, source FROM fr_dictionary WHERE word = ? LIMIT 1',
            [wordKey]
        );
        if (!rows || !rows.length) return null;
        const r = rows[0];
        return {
            word: r.word,
            ipa: r.ipa || '',
            pos: r.pos || '',
            gender: r.gender || '',
            lemma: r.lemma || '',
            frDefinitions: parseJsonArray(r.fr_defs),
            frDefinitionsZh: parseJsonArray(r.fr_defs_zh),
            zhTranslation: r.zh_translation || '',
            source: r.source || 'mysql'
        };
    } catch (err) {
        console.error('[Dictionary] queryDbEntry error:', err && err.message);
        return null;
    }
}

async function saveDbEntry(entry) {
    try {
        await ensureTable();
        const dbName = getDictDbName();
        const sql = `
            INSERT INTO fr_dictionary (word, ipa, pos, gender, lemma, fr_defs, fr_defs_zh, zh_translation, source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                ipa = COALESCE(NULLIF(VALUES(ipa), ''), ipa),
                pos = COALESCE(NULLIF(VALUES(pos), ''), pos),
                gender = COALESCE(NULLIF(VALUES(gender), ''), gender),
                lemma = COALESCE(NULLIF(VALUES(lemma), ''), lemma),
                fr_defs = IF(JSON_LENGTH(VALUES(fr_defs)) > 0, VALUES(fr_defs), fr_defs),
                fr_defs_zh = IF(JSON_LENGTH(VALUES(fr_defs_zh)) > 0, VALUES(fr_defs_zh), fr_defs_zh),
                zh_translation = COALESCE(NULLIF(VALUES(zh_translation), ''), zh_translation),
                source = VALUES(source)
        `;
        await db.execute(dbName, sql, [
            entry.word,
            entry.ipa || null,
            entry.pos || null,
            entry.gender || null,
            entry.lemma || null,
            JSON.stringify(entry.frDefinitions || []),
            JSON.stringify(entry.frDefinitionsZh || []),
            entry.zhTranslation || null,
            entry.source || 'auto'
        ]);
    } catch (err) {
        console.error('[Dictionary] saveDbEntry error:', err && err.message);
    }
}

function getAzureTranslatorConfig() {
    const key = safeConfig('azure.AZURE_TRANSLATOR_KEY');
    const region = String(safeConfig('azure.AZURE_TRANSLATOR_REGION', 'francecentral') || '').trim();
    return { key, region, configured: Boolean(key) };
}

function azureTranslateBatchFrToZh(texts) {
    const items = (texts || []).map((t) => String(t || '').trim());
    if (!items.length) return Promise.resolve({ ok: true, results: [] });

    const { key, region, configured } = getAzureTranslatorConfig();
    if (!configured) {
        return Promise.resolve({ ok: false, unconfigured: true, results: items.map(() => '') });
    }

    const payload = JSON.stringify(items.map((t) => ({ Text: t })));
    const headers = {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/json; charset=UTF-8',
        'Content-Length': Buffer.byteLength(payload),
        'X-ClientTraceId': randomUUID()
    };
    if (region && region.toLowerCase() !== 'global') {
        headers['Ocp-Apim-Subscription-Region'] = region;
    }

    return new Promise((resolve) => {
        const req = https.request({
            hostname: 'api.cognitive.microsofttranslator.com',
            port: 443,
            path: '/translate?api-version=3.0&from=fr&to=zh-Hans',
            method: 'POST',
            timeout: 5000,
            agent: getProxyAgent(),
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                try {
                    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    if (res.statusCode === 200 && Array.isArray(data)) {
                        const results = data.map((row) => (
                            row && Array.isArray(row.translations) && row.translations[0]
                                ? String(row.translations[0].text || '')
                                : ''
                        ));
                        return resolve({ ok: true, results });
                    }
                    const errMsg = (data && data.error && data.error.message) || `HTTP ${res.statusCode}`;
                    return resolve({ ok: false, error: errMsg, results: items.map(() => '') });
                } catch (e) {
                    return resolve({ ok: false, error: e.message, results: items.map(() => '') });
                }
            });
        });

        req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout', results: items.map(() => '') }); });
        req.on('error', (err) => resolve({ ok: false, error: err.message, results: items.map(() => '') }));
        req.write(payload);
        req.end();
    });
}

function cleanWikitext(line) {
    return String(line || '')
        .replace(/^#+\s*/, '')
        .replace(/\{\{lien\|([^|}]+)(?:\|[^}]*)?\}\}/g, '$1')
        .replace(/\{\{w\|([^|}]+)(?:\|[^}]*)?\}\}/g, '$1')
        .replace(/\{\{[^}]+\}\}/g, '')
        .replace(/\[\[[^|\]]+\|([^\]]+)\]\]/g, '$1')
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        .replace(/'{2,3}/g, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\(\s*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function parseFrWiktionaryText(wikitext, term) {
    if (!wikitext) return null;
    const frStart = wikitext.search(/==\s*\{\{langue\|fr\}\}\s*==/i);
    if (frStart === -1) return null;
    const rest = wikitext.slice(frStart + 10);
    const nextLang = rest.search(/\n==\s*\{\{langue\|(?!fr\})/i);
    const frSec = nextLang === -1 ? rest : rest.slice(0, nextLang);

    let ipa = '';
    const pronMatch = /\{\{pron\|([^|}]+)\|fr\}\}/i.exec(frSec);
    if (pronMatch && pronMatch[1].trim()) ipa = `/${pronMatch[1].trim()}/`;

    let pos = '';
    const posMatch = /===\s*\{\{S\|([^|}]+)\|fr(?:\|[^}]*)?\}\}\s*===/i.exec(frSec);
    if (posMatch) {
        const rawPos = posMatch[1].trim().toLowerCase();
        const posMap = {
            nom: 'Nom',
            verbe: 'Verbe',
            adjectif: 'Adjectif',
            adverbe: 'Adverbe',
            'locution nominale': 'Locution',
            'locution verbale': 'Locution',
            'locution adverbiale': 'Locution',
            'locution prépositive': 'Locution',
            'locution conjonctive': 'Locution',
            'locution adjectivale': 'Locution',
            préposition: 'Préposition',
            conjonction: 'Conjonction',
            pronom: 'Pronom',
            interjection: 'Interjection'
        };
        pos = posMap[rawPos] || (rawPos.charAt(0).toUpperCase() + rawPos.slice(1));
    }

    let gender = '';
    const headArea = frSec.slice(0, 1200);
    if (/\{\{mf\}\}|\{\{fm\}\}/i.test(headArea)) gender = 'm./f.';
    else if (/\{\{f(?:\|[^}]*)?\}\}/.test(headArea)) gender = 'f.';
    else if (/\{\{m(?:\|[^}]*)?\}\}/.test(headArea)) gender = 'm.';

    let lemma = '';
    const flexMatch = /\{\{fr-verbe-flexion\|([^|}]+)/i.exec(frSec);
    if (flexMatch) {
        const cand = flexMatch[1].replace(/^[^=]*=/, '').trim().toLowerCase();
        if (cand && cand !== term) lemma = cand;
    }

    const frDefinitions = [];
    const lines = frSec.split(/\r?\n/);
    for (const ln of lines) {
        if (!/^#\s+[^*:#]/.test(ln)) continue;
        if (!lemma) {
            const lm = /(?:de|du verbe)\s+['’]*\[\[([^|\]]+)/i.exec(ln);
            if (lm && lm[1].trim().toLowerCase() !== term) {
                lemma = lm[1].trim().toLowerCase();
            }
        }
        const cleaned = cleanWikitext(ln);
        if (cleaned.length >= 4 && !frDefinitions.includes(cleaned)) {
            frDefinitions.push(cleaned);
            if (frDefinitions.length >= 3) break;
        }
    }

    if (!pos && !ipa && !frDefinitions.length) return null;
    return {
        word: term,
        ipa,
        pos,
        gender,
        lemma,
        frDefinitions,
        source: 'wiktionary'
    };
}

function fetchFrWiktionary(term) {
    const urlPath = `/w/api.php?action=query&prop=revisions&rvprop=content&rvslots=main&format=json&redirects=1&titles=${encodeURIComponent(term)}`;
    return new Promise((resolve) => {
        const req = https.request({
            hostname: 'fr.wiktionary.org',
            port: 443,
            path: urlPath,
            method: 'GET',
            timeout: 3000,
            agent: getProxyAgent(),
            headers: {
                'User-Agent': 'EcouteRJ/2.2 (French radio learning app)',
                Accept: 'application/json'
            }
        }, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                return resolve(null);
            }
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                try {
                    const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    const pages = json && json.query && json.query.pages;
                    if (!pages) return resolve(null);
                    const firstPage = Object.values(pages)[0];
                    const rev = firstPage && firstPage.revisions && firstPage.revisions[0];
                    const wikitext = rev && rev.slots && rev.slots.main && rev.slots.main['*'];
                    resolve(parseFrWiktionaryText(wikitext, term));
                } catch (_) {
                    resolve(null);
                }
            });
        });

        req.on('timeout', () => { req.destroy(); resolve(null); });
        req.on('error', () => resolve(null));
        req.end();
    });
}

async function lookupFrenchTerm({ word = '', lookup = '', isPhrase = false, context = '' }) {
    const surface = String(word || lookup || '').trim();
    const queryKey = String(lookup || word || '').trim().toLowerCase();
    if (!queryKey) {
        return { error: 'missing word' };
    }

    const { configured: translationConfigured } = getAzureTranslatorConfig();
    let entry = WORD_CACHE.get(queryKey) || null;
    let fromCache = Boolean(entry);

    if (!entry) {
        entry = await queryDbEntry(queryKey);
        if (entry) fromCache = true;
    }

    if (entry && entry.lemma) {
        const lemmaEntry = WORD_CACHE.get(entry.lemma) || await queryDbEntry(entry.lemma);
        if (lemmaEntry) {
            if (!entry.ipa && lemmaEntry.ipa) entry.ipa = lemmaEntry.ipa;
            if (lemmaEntry.frDefinitions.length) {
                const combinedFr = [...entry.frDefinitions];
                const combinedZh = [...(entry.frDefinitionsZh || [])];
                for (let i = 0; i < lemmaEntry.frDefinitions.length; i++) {
                    const d = lemmaEntry.frDefinitions[i];
                    if (combinedFr.length < 3 && !combinedFr.includes(d)) {
                        combinedFr.push(d);
                        if (lemmaEntry.frDefinitionsZh && lemmaEntry.frDefinitionsZh[i]) {
                            combinedZh[combinedFr.length - 1] = lemmaEntry.frDefinitionsZh[i];
                        }
                    }
                }
                entry.frDefinitions = combinedFr;
                entry.frDefinitionsZh = combinedZh;
            }
            if (!entry.zhTranslation && lemmaEntry.zhTranslation) {
                entry.zhTranslation = lemmaEntry.zhTranslation;
            }
        }
    }

    const needFrDict = !entry || (!entry.frDefinitions.length && !String(entry.source || '').startsWith('kaikki'));
    const wikiRes = needFrDict ? await fetchFrWiktionary(queryKey) : null;

    const frDefinitions = (entry && entry.frDefinitions && entry.frDefinitions.length)
        ? entry.frDefinitions
        : ((wikiRes && wikiRes.frDefinitions) || []);
    const existingDefsZh = (entry && Array.isArray(entry.frDefinitionsZh)) ? entry.frDefinitionsZh : [];

    const needZh = !entry || !entry.zhTranslation;
    const needDefsZh = frDefinitions.length > 0 && existingDefsZh.length < frDefinitions.length;
    const cleanCtx = String(context || '').trim();
    const cachedCtxZh = cleanCtx ? CONTEXT_CACHE.get(cleanCtx) : '';
    const needCtxZh = Boolean(cleanCtx && !cachedCtxZh);

    const toTranslate = [];
    const wordSlot = needZh ? toTranslate.push(queryKey) - 1 : -1;
    const ctxSlot = needCtxZh ? toTranslate.push(cleanCtx) - 1 : -1;
    const defSlots = [];
    if (needDefsZh) {
        for (let i = 0; i < frDefinitions.length; i++) {
            if (!existingDefsZh[i]) {
                defSlots.push({ defIdx: i, slot: toTranslate.push(frDefinitions[i]) - 1 });
            }
        }
    }

    const trRes = toTranslate.length
        ? await azureTranslateBatchFrToZh(toTranslate)
        : { ok: true, results: [] };

    const zhFromAzure = (wordSlot !== -1 && trRes.ok) ? (trRes.results[wordSlot] || '') : '';
    const ctxFromAzure = (ctxSlot !== -1 && trRes.ok) ? (trRes.results[ctxSlot] || '') : '';
    const frDefinitionsZh = frDefinitions.map((_, i) => existingDefsZh[i] || '');
    let defsZhUpdated = false;
    if (trRes.ok && defSlots.length) {
        for (const { defIdx, slot } of defSlots) {
            if (trRes.results[slot]) {
                frDefinitionsZh[defIdx] = trRes.results[slot];
                defsZhUpdated = true;
            }
        }
    }

    const merged = {
        word: queryKey,
        ipa: (entry && entry.ipa) || (wikiRes && wikiRes.ipa) || '',
        pos: (entry && entry.pos) || (wikiRes && wikiRes.pos) || '',
        gender: (entry && entry.gender) || (wikiRes && wikiRes.gender) || '',
        lemma: (entry && entry.lemma) || (wikiRes && wikiRes.lemma) || '',
        frDefinitions,
        frDefinitionsZh,
        zhTranslation: (entry && entry.zhTranslation) || zhFromAzure,
        source: (entry && entry.source) || (wikiRes ? 'wiktionary' : 'azure')
    };

    if (merged.frDefinitions.length || merged.zhTranslation) {
        setBounded(WORD_CACHE, queryKey, merged);
        if (!fromCache || (needZh && merged.zhTranslation) || defsZhUpdated || (needFrDict && wikiRes)) {
            saveDbEntry(merged);
        }
    }

    const contextZh = cachedCtxZh || ctxFromAzure || '';
    if (!cachedCtxZh && ctxFromAzure) {
        setBounded(CONTEXT_CACHE, cleanCtx, ctxFromAzure);
    }

    const definitions = merged.frDefinitions.map((fr, i) => ({
        fr,
        zh: merged.frDefinitionsZh[i] || ''
    }));

    return {
        word: surface,
        lookup: queryKey,
        isPhrase: Boolean(isPhrase),
        fromCache: Boolean(fromCache && !needZh && !defsZhUpdated),
        ipa: merged.ipa,
        pos: merged.pos,
        gender: merged.gender,
        lemma: merged.lemma,
        frDefinitions: merged.frDefinitions,
        frDefinitionsZh: merged.frDefinitionsZh,
        definitions,
        zhTranslation: merged.zhTranslation,
        contextZh,
        translationConfigured,
        translationError: (!trRes.ok && !trRes.unconfigured && trRes.error) ? trRes.error : ''
    };
}

module.exports = {
    lookupFrenchTerm,
    ensureTable
};
