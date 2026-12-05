const STATIONS = [
    {
        id: 1,
        station: 'FRANCEINFO',
        name: 'franceinfo',
        liveStream: 'https://icecast.radiofrance.fr/franceinfo-midfi.mp3?id=openapi',
        model: process.env.MODEL_FRANCEINFO || 'whisper-fr-franceinfo',
        language: 'fr'
    },
    {
        id: 2,
        station: 'FRANCEINTER',
        name: 'France Inter',
        liveStream: 'https://icecast.radiofrance.fr/franceinter-midfi.mp3?id=openapi',
        model: process.env.MODEL_FRANCEINTER || 'whisper-fr-franceinter',
        language: 'fr'
    },
    {
        id: 3,
        station: 'FRANCEMUSIQUE',
        name: 'France Musique',
        liveStream: 'https://icecast.radiofrance.fr/francemusique-midfi.mp3?id=openapi',
        model: process.env.MODEL_FRANCEMUSIQUE || 'whisper-fr-francemusique',
        language: 'fr'
    },
    {
        id: 4,
        station: 'FRANCECULTURE',
        name: 'France Culture',
        liveStream: 'https://icecast.radiofrance.fr/franceculture-lofi.mp3?id=openapi',
        model: process.env.MODEL_FRANCECULTURE || 'whisper-fr-franceculture',
        language: 'fr'
    },
    {
        id: 5,
        station: 'MOUV',
        name: "Mouv'",
        liveStream: 'https://icecast.radiofrance.fr/mouv-midfi.mp3?id=openapi',
        model: process.env.MODEL_MOUV || 'whisper-fr-mouv',
        language: 'fr'
    },
    {
        id: 6,
        station: 'FIP',
        name: 'FIP',
        liveStream: 'https://icecast.radiofrance.fr/fip-midfi.mp3?id=openapi',
        model: process.env.MODEL_FIP || 'whisper-fr-fip',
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
