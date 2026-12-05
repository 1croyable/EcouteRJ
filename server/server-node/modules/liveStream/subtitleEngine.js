const { groupWordsToTokens } = require('./frenchTokenizer');

const MOCK_SCRIPTS = {
    FRANCEINFO: [
        "Bonjour à tous, bienvenue sur franceinfo pour le point complet sur l'actualité en direct.",
        "À la une de cette édition, les transports en commun renforcent leur fréquence dans toute l'Île-de-France.",
        "Du côté de la météo, un temps calme et ensoleillé s'installe progressivement sur l'ensemble du territoire.",
        "Les chercheurs européens annoncent une avancée majeure dans le stockage des énergies renouvelables.",
        "Dans quelques instants, notre correspondant à Bruxelles nous fera le point sur les discussions parlementaires.",
        "Sur le plan culturel, plusieurs musées nationaux prolongent leurs nocturnes gratuites ce week-end.",
        "Côté sport, l'équipe de France prépare son prochain match amical avec plusieurs nouveaux visages.",
        "Restez avec nous sur franceinfo, l'information en continu revient juste après ce court rappel des titres."
    ],
    FRANCEINTER: [
        "Bienvenue sur France Inter, ravi de vous retrouver en direct dans notre studio à Paris.",
        "Aujourd'hui nous recevons une autrice qui explore la manière dont le langage façonne notre mémoire.",
        "Beaucoup d'auditeurs nous écrivent pour partager leurs expériences d'apprentissage du français au quotidien.",
        "Écouter la radio en direct permet d'habituer son oreille au rythme naturel de la conversation.",
        "Nous ouvrons le standard dans cinq minutes pour répondre à toutes vos questions en direct.",
        "Avant cela, retour sur l'entretien de ce matin qui a suscité de nombreuses réactions."
    ],
    FRANCECULTURE: [
        "Vous écoutez France Culture, l'esprit d'ouverture sur les idées, les sciences et la littérature.",
        "Dans cette émission, nous revenons sur l'histoire de l'architecture moderne à travers l'Europe.",
        "Chaque ville conserve dans ses pierres la trace des débats philosophiques de son époque.",
        "Nos deux invités croisent leurs regards entre sociologie urbaine et cinéma documentaire.",
        "Comment repenser les espaces publics face aux nouveaux usages numériques de notre société ?"
    ],
    FRANCEMUSIQUE: [
        "Bienvenue sur France Musique, nous sommes en direct pour une heure dédiée à la musique de chambre.",
        "Vous venez d'entendre un extrait des préludes de Claude Debussy interprété au piano.",
        "Cette œuvre composée au début du vingtième siècle joue avec des couleurs harmoniques très subtiles.",
        "Nous poursuivons ce concert avec le quatuor à cordes enregistré à la Maison de la Radio."
    ],
    MOUV: [
        "Salut l'équipe, vous êtes bien en direct sur Mouv', le son et les cultures urbaines.",
        "On enchaîne tout de suite avec les nouveautés francophones qui tournent le plus cette semaine.",
        "N'hésitez pas à nous envoyer vos messages vocaux pour choisir le prochain morceau de la playlist.",
        "Dans le studio aujourd'hui, on décrypte les coulisses d'un nouvel album très attendu."
    ],
    FIP: [
        "Vous écoutez FIP en direct, un voyage musical sans frontières entre jazz, soul et électro.",
        "À l'instant, un titre rare issu des archives vinyles sélectionnées par nos programmateurs.",
        "Tout au long de la soirée, laissez-vous porter par les transitions choisies spécialement pour vous.",
        "Rendez-vous demain matin pour découvrir les coups de cœur de la rédaction musicale de FIP."
    ]
};

function round3(num) {
    return Math.round(num * 1000) / 1000;
}

function buildWordTimestamps(text, startSec) {
    const tokens = String(text || '').trim().split(/\s+/).filter(Boolean);
    const words = [];
    let cursor = startSec;

    for (let i = 0; i < tokens.length; i++) {
        const word = tokens[i];
        const cleanLen = word.replace(/[.,!?;:'"«»()]/g, '').length;
        const duration = Math.max(0.14, Math.min(0.6, 0.11 + cleanLen * 0.04));
        const wordStart = round3(cursor);
        const wordEnd = round3(cursor + duration);

        words.push({
            word,
            streamStart: wordStart,
            streamEnd: wordEnd,
            confidence: round3(0.93 + ((i * 5) % 7) * 0.01)
        });

        let pause = 0.035;
        if (/[,;:]$/.test(word)) pause = 0.16;
        else if (/[.!?]$/.test(word)) pause = 0.32;
        cursor = wordEnd + pause;
    }

    return {
        words,
        endSec: words.length > 0 ? words[words.length - 1].streamEnd : startSec
    };
}

function projectSegmentToPlayback(segment, playbackAnchorSec) {
    const anchor = Number(playbackAnchorSec || 0);
    const projectWord = (w) => ({
        ...w,
        start: round3(w.streamStart - anchor),
        end: round3(w.streamEnd - anchor)
    });
    const words = (segment.words || []).map(projectWord);
    const rawTokens = Array.isArray(segment.tokens) ? segment.tokens : groupWordsToTokens(segment.words || []);
    const tokens = rawTokens.map((group) => group.map(projectWord));
    return {
        id: segment.id,
        seq: segment.seq,
        station: segment.station,
        model: segment.model,
        provider: segment.provider,
        isFinal: segment.isFinal !== false,
        streamStart: segment.streamStart,
        streamEnd: segment.streamEnd,
        start: round3(segment.streamStart - anchor),
        end: round3(segment.streamEnd - anchor),
        text: segment.text,
        words,
        tokens,
        createdAt: segment.createdAt
    };
}

class BaseSubtitleProvider {
    constructor(stationConfig, onSegmentCallback) {
        this.stationConfig = stationConfig;
        this.onSegmentCallback = onSegmentCallback;
        this.running = false;
        this.seq = 0;
    }

    start() {
        this.running = true;
    }

    onAudioChunk(_chunkBuffer, _streamTimeMs) { }

    emitSegment({ streamStart, streamEnd, text, words, tokens, isFinal = true, provider = 'custom' }) {
        if (!this.running || !text) return;
        this.seq += 1;
        const wordList = Array.isArray(words) ? words : [];
        const tokenList = Array.isArray(tokens) ? tokens : groupWordsToTokens(wordList);
        const segment = {
            id: `${this.stationConfig.station.toLowerCase()}-${this.seq}`,
            seq: this.seq,
            station: this.stationConfig.station,
            model: this.stationConfig.model,
            provider,
            isFinal,
            streamStart: round3(streamStart),
            streamEnd: round3(Math.max(streamStart, streamEnd)),
            text: String(text).trim(),
            words: wordList,
            tokens: tokenList,
            createdAt: Date.now()
        };

        try {
            if (typeof this.onSegmentCallback === 'function') {
                this.onSegmentCallback(segment);
            }
        } catch (err) {
            console.error('[SubtitleEngine] onSegment callback error:', err && err.message);
        }
    }

    stop() {
        this.running = false;
    }
}

class MockSubtitleProvider extends BaseSubtitleProvider {
    constructor(stationConfig, onSegmentCallback, options = {}) {
        super(stationConfig, onSegmentCallback);
        this.scripts = MOCK_SCRIPTS[stationConfig.station] || MOCK_SCRIPTS.FRANCEINFO;
        this.warmupMs = Number(options.warmupMs ?? process.env.MOCK_ASR_WARMUP_MS ?? 1500);
        this.startedAt = 0;
        this.latestStreamSec = 0;
        this.nextCursorSec = 0.3;
        this.scriptIndex = 0;
        this.timer = null;
    }

    start() {
        if (this.running) return;
        super.start();
        this.startedAt = Date.now();
        this.latestStreamSec = 0;
        this.nextCursorSec = 0.3;
        this.scriptIndex = 0;

        this.timer = setInterval(() => this._tick(), 300);
    }

    onAudioChunk(_chunkBuffer, streamTimeMs) {
        if (!this.running) return;
        const sec = streamTimeMs / 1000;
        if (sec > this.latestStreamSec) {
            this.latestStreamSec = sec;
        }
    }

    _tick() {
        if (!this.running) return;
        const elapsedMs = Date.now() - this.startedAt;
        if (elapsedMs < this.warmupMs) return;

        const liveSec = Math.max(this.latestStreamSec, elapsedMs / 1000);
        if (liveSec >= this.nextCursorSec + 0.6) {
            const text = this.scripts[this.scriptIndex % this.scripts.length];
            this.scriptIndex += 1;

            const startSec = round3(this.nextCursorSec);
            const { words, endSec } = buildWordTimestamps(text, startSec);

            this.emitSegment({
                streamStart: startSec,
                streamEnd: endSec,
                text,
                words,
                isFinal: true,
                provider: 'mock'
            });

            this.nextCursorSec = round3(endSec + 0.4);
        }
    }

    stop() {
        super.stop();
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }
}

function createSubtitleProvider(stationConfig, onSegmentCallback, options = {}) {
    return new MockSubtitleProvider(stationConfig, onSegmentCallback, options);
}

module.exports = {
    BaseSubtitleProvider,
    MockSubtitleProvider,
    buildWordTimestamps,
    projectSegmentToPlayback,
    createSubtitleProvider
};
