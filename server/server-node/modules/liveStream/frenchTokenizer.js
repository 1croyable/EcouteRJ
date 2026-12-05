const FRENCH_PHRASES = [
    'à la une',
    'à tous',
    'à toutes',
    'à travers',
    'à propos',
    'à peu près',
    'à part',
    'à peine',
    'à nouveau',
    'à condition de',
    'à cause de',
    'à force de',
    'à partir de',
    'à côté de',
    'au lieu de',
    'au moins',
    'au plus',
    'au contraire',
    'au quotidien',
    'au début',
    'au fur et à mesure',
    'au sujet de',
    'au cours de',
    'au bout de',
    'afin de',
    'afin que',
    'alors que',
    'avant de',
    'après avoir',
    'avoir lieu',
    'avoir besoin',
    'avoir envie',
    'avoir raison',
    'avoir tort',
    'beaucoup de',
    'bien sûr',
    'bien que',
    'ce matin',
    'ce soir',
    'ce week-end',
    'côté sport',
    'coup de cœur',
    'coups de cœur',
    'dans quelques instants',
    'de plus en plus',
    'de temps en temps',
    'de nouveau',
    'de manière',
    'demain matin',
    'dès que',
    'du côté de',
    'en direct',
    'en commun',
    'en continu',
    'en train de',
    'en effet',
    'en fait',
    'en général',
    'en revanche',
    'en particulier',
    'en cours',
    'en ligne',
    'en place',
    'en avance',
    'en retard',
    'en fonction de',
    'en raison de',
    'en face de',
    'en même temps',
    'équipe de france',
    'énergies renouvelables',
    'espaces publics',
    'face à',
    'faire face',
    'faire le point',
    'grâce à',
    'il y a',
    'il faut',
    'juste après',
    'juste avant',
    'le point complet',
    'maison de la radio',
    'mettre en place',
    'mise en place',
    'moins de',
    'musique de chambre',
    "n'hésitez pas",
    'par contre',
    'par exemple',
    'par rapport à',
    'parce que',
    'pendant que',
    'petit à petit',
    'plus de',
    'point complet',
    'prendre en compte',
    'quatuor à cordes',
    'quant à',
    'rappel des titres',
    'rendre compte',
    'sans doute',
    'sans frontières',
    'suite à',
    'sur le plan',
    'tandis que',
    'tout à fait',
    'tout à coup',
    'tout au long de',
    'tout au long',
    'tout de suite',
    'transports en commun',
    'vis-à-vis de',
    "à l'instant",
    "à l'heure",
    "d'abord",
    "d'ailleurs",
    "d'autant plus",
    "jusqu'à",
    "l'esprit d'ouverture",
    "sur l'ensemble",
    "tout d'abord"
];

function normalizeWord(raw) {
    return String(raw || '')
        .toLowerCase()
        .replace(/[’‘]/g, "'")
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function hasClauseBreak(raw) {
    return /[,.;:!?\u00bb)]$/.test(String(raw || '').trim());
}

const PHRASE_TRIE = new Map();
for (const phrase of FRENCH_PHRASES) {
    const parts = phrase.split(/\s+/).map(normalizeWord).filter(Boolean);
    if (parts.length < 2) continue;
    let node = PHRASE_TRIE;
    for (const part of parts) {
        if (!node.has(part)) node.set(part, new Map());
        node = node.get(part);
    }
    node.set('$end', true);
}

function groupWordsToTokens(words) {
    if (!Array.isArray(words) || !words.length) return [];
    const normed = words.map((w) => normalizeWord(w.word));
    const tokens = [];
    let i = 0;

    while (i < words.length) {
        let node = PHRASE_TRIE;
        let matchLen = 1;

        for (let j = i; j < words.length; j++) {
            const key = normed[j];
            if (!key || !node.has(key)) break;
            node = node.get(key);
            if (node.get('$end')) matchLen = j - i + 1;
            if (hasClauseBreak(words[j].word)) break;
        }

        const group = [];
        for (let k = 0; k < matchLen; k++) {
            group.push({
                ...words[i + k],
                wIdx: i + k
            });
        }
        tokens.push(group);
        i += matchLen;
    }

    return tokens;
}

module.exports = {
    groupWordsToTokens,
    normalizeWord
};
