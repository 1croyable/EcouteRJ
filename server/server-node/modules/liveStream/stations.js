const { getConfig } = require('../../config/configLoader');

function getConfiguredAsrModel() {
    try {
        const m = getConfig('asr.MODEL_ID');
        if (m) return String(m);
    } catch (_) { }
    return process.env.ASR_MODEL_ID || 'bofenghuang/whisper-large-v3-french';
}

const ASR_MODEL = getConfiguredAsrModel();

const STATIONS = [
    { id: 1, station: 'FRANCEINFO', name: 'franceinfo', liveStream: 'https://icecast.radiofrance.fr/franceinfo-midfi.mp3?id=openapi', model: ASR_MODEL, language: 'fr' },
    { id: 2, station: 'FRANCEINTER', name: 'France Inter', liveStream: 'https://icecast.radiofrance.fr/franceinter-midfi.mp3?id=openapi', model: ASR_MODEL, language: 'fr' },
    { id: 3, station: 'FRANCEMUSIQUE', name: 'France Musique', liveStream: 'https://icecast.radiofrance.fr/francemusique-midfi.mp3?id=openapi', model: ASR_MODEL, language: 'fr' },
    { id: 4, station: 'FRANCECULTURE', name: 'France Culture', liveStream: 'https://icecast.radiofrance.fr/franceculture-lofi.mp3?id=openapi', model: ASR_MODEL, language: 'fr' },
    { id: 5, station: 'MOUV', name: "Mouv'", liveStream: 'https://icecast.radiofrance.fr/mouv-midfi.mp3?id=openapi', model: ASR_MODEL, language: 'fr' },
    { id: 6, station: 'FIP', name: 'FIP', liveStream: 'https://icecast.radiofrance.fr/fip-midfi.mp3?id=openapi', model: ASR_MODEL, language: 'fr' }
];

const normalizeKey = (value) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

const STATION_MAP = new Map();
for (const st of STATIONS) {
    STATION_MAP.set(normalizeKey(st.station), st);
    STATION_MAP.set(normalizeKey(st.name), st);
}

const resolveStation = (stationInput) => (stationInput ? (STATION_MAP.get(normalizeKey(stationInput)) || null) : null);

const listStations = () => STATIONS.map(({ id, station, name, model, language }) => ({ id, station, name, model, language }));

module.exports = { STATIONS, resolveStation, listStations };
