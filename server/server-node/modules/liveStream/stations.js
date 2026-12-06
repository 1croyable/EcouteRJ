const DEFAULT_ASR_MODEL = process.env.ASR_MODEL_ID || 'bofenghuang/whisper-large-v3-french';

const STATIONS = [
    {
        id: 1,
        station: 'FRANCEINFO',
        name: 'franceinfo',
        liveStream: 'https://icecast.radiofrance.fr/franceinfo-midfi.mp3?id=openapi',
        model: process.env.MODEL_FRANCEINFO || DEFAULT_ASR_MODEL,
        language: 'fr'
    },
    {
        id: 2,
        station: 'FRANCEINTER',
        name: 'France Inter',
        liveStream: 'https://icecast.radiofrance.fr/franceinter-midfi.mp3?id=openapi',
        model: process.env.MODEL_FRANCEINTER || DEFAULT_ASR_MODEL,
        language: 'fr'
    },
    {
        id: 3,
        station: 'FRANCEMUSIQUE',
        name: 'France Musique',
        liveStream: 'https://icecast.radiofrance.fr/francemusique-midfi.mp3?id=openapi',
        model: process.env.MODEL_FRANCEMUSIQUE || DEFAULT_ASR_MODEL,
        language: 'fr'
    },
    {
        id: 4,
        station: 'FRANCECULTURE',
        name: 'France Culture',
        liveStream: 'https://icecast.radiofrance.fr/franceculture-lofi.mp3?id=openapi',
        model: process.env.MODEL_FRANCECULTURE || DEFAULT_ASR_MODEL,
        language: 'fr'
    },
    {
        id: 5,
        station: 'MOUV',
        name: "Mouv'",
        liveStream: 'https://icecast.radiofrance.fr/mouv-midfi.mp3?id=openapi',
        model: process.env.MODEL_MOUV || DEFAULT_ASR_MODEL,
        language: 'fr'
    },
    {
        id: 6,
        station: 'FIP',
        name: 'FIP',
        liveStream: 'https://icecast.radiofrance.fr/fip-midfi.mp3?id=openapi',
        model: process.env.MODEL_FIP || DEFAULT_ASR_MODEL,
        language: 'fr'
    }
];

function normalizeKey(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
}

const STATION_MAP = new Map();
for (const st of STATIONS) {
    STATION_MAP.set(normalizeKey(st.station), st);
    STATION_MAP.set(normalizeKey(st.name), st);
}

function resolveStation(stationInput) {
    if (!stationInput) return null;
    return STATION_MAP.get(normalizeKey(stationInput)) || null;
}

function listStations() {
    return STATIONS.map(({ id, station, name, model, language }) => ({
        id,
        station,
        name,
        model,
        language
    }));
}

module.exports = {
    STATIONS,
    resolveStation,
    listStations
};
