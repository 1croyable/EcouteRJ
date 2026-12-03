const axios = require("axios");
const mysqlConnection = require("../db/connection");
const { getRandomBase64Image } = require("./getRandomBase64Image");
const { getConfig } = require('../config/configLoader');
const { getDirectUrlAndLength } = require('./audioCache');
const HttpsProxyAgent = require('https-proxy-agent').HttpsProxyAgent;
const { SocksProxyAgent } = require('socks-proxy-agent');
const puppeteer = require('puppeteer-core');
const path = require('path');

// const proxyAgent = new SocksProxyAgent('socks5h://127.0.0.1:10808');
const proxyUrl = 'http://127.0.0.1:7890';

function convertUnixToDatetime(unixTimestamp) {
    console.log(`Converting Unix timestamp ${unixTimestamp} to datetime`);
    const date = new Date(unixTimestamp * 1000); // 将秒数转换为毫秒
    return date.toISOString().slice(0, 19).replace('T', ' '); // 转换为 "YYYY-MM-DD HH:MM:SS" 格式
}

// 配置：限制拉取多少条播客
const MAX_PODCASTS = 2;

const stations = [
    "FRANCEINTER",
    "FRANCEINFO",
    "FRANCEMUSIQUE",
    "FRANCECULTURE",
    "MOUV",
    "FIP",
    "FRANCEBLEU"
];

async function fetchStationPodcasts(station) {
    const HOURS = 3;
    const query = `
    {
      grid(start: ${Math.floor(Date.now() / 1000 - 3600 * HOURS)}, end: ${Math.floor(Date.now() / 1000)}, station: ${station}) {
        ... on DiffusionStep {
          diffusion {
            title
            standFirst
            published_date
            podcastEpisode {
                id
                title
                url
                duration
                created
                playerUrl
                __typename
            }
          }
        }
      }
    }
  `;

    const apiUrl = getConfig("radio.API_URL");
    const apiKey = getConfig("radio.RADIO_API_KEY");
    try {

        // Axios instance with optimized settings
        const axiosInstance = axios.create({
            baseURL: apiUrl,
            // httpsAgent: new HttpsProxyAgent(proxyUrl),
            // httpsAgent: proxyAgent,
            proxy: false,
            timeout: 600000, // 10分钟，防止超时
            maxBodyLength: Infinity,
            maxContentLength: Infinity,
            headers: {
                "x-token": apiKey,
                "Content-Type": "application/json",
            }
        });

        const response = await axiosInstance.post("/", { query });

        if (!response.data.data.grid) {
            console.error(`No data received for ${station}.`);
            return [];
        }

        const podcasts = response.data.data.grid
            .filter(step => step.diffusion && step.diffusion.podcastEpisode)
            .map(step => ({
                id: step.diffusion.podcastEpisode.id,
                station: station,
                title: step.diffusion.podcastEpisode.title,
                description: step.diffusion.standFirst !== "" ? step.diffusion.standFirst : "---",
                url: step.diffusion.podcastEpisode.url,
                playerUrl: step.diffusion.podcastEpisode.playerUrl,
                duration: step.diffusion.podcastEpisode.duration,
                created: step.diffusion.podcastEpisode.created
            }));

        return podcasts;
    } catch (error) {
        console.error(`Error fetching podcasts for ${station}:`, error);
        return [];
    }
}

async function fetchAllPodcasts() {
    console.log("Starting daily podcast fetch...");

    try {
        await mysqlConnection.execute("ecouterj", "DELETE FROM daily_podcast_recommendation");
        console.log("✅ Cleared daily podcast recommendation table.");
    } catch (error) {
        console.error("❌ Error clearing table:", error);
        return;
    }

    let allPodcasts = [];
    for (const station of stations) {
        const podcasts = await fetchStationPodcasts(station);

        allPodcasts = allPodcasts.concat(podcasts);
    }

    console.log(`Fetched ${allPodcasts.length} total podcasts.`);

    // 过滤掉 duration >= 1000 的播客
    allPodcasts = allPodcasts.filter(podcast => podcast.duration < 1000);

    let limitedPodcasts = [];
    for (let i = 0; i != MAX_PODCASTS; i++) {
        const randomNum = Math.floor(Math.random() * allPodcasts.length);
        limitedPodcasts.push(allPodcasts[randomNum]);
        allPodcasts.splice(randomNum, 1);
    }

    // 启动一个共享的无头浏览器，仅在本批处理期间保持开启
    const executablePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
    let browser;
    let page;
    try {
        browser = await puppeteer.launch({
            executablePath,
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--lang=en-US,en',
                '--proxy-server=socks5://127.0.0.1:10808'
            ]
        });
        page = await browser.newPage();
        await page.setUserAgent(
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
        );

        // 串行处理，复用同一个 Page，避免频繁开关浏览器
        for (const podcast of limitedPodcasts) {
            try {
                const imageBase64 = await findImageForPodcast(podcast, page);
                podcast.cover_image = imageBase64;

                const { directUrl, contentLength } = await getDirectUrlAndLength(podcast.url);
                podcast.direct_url = directUrl;
                podcast.content_length = contentLength;
            } catch (e) {
                console.error(`augment podcast ${podcast.id} failed:`, e.message);
                podcast.cover_image = podcast.cover_image || getRandomBase64Image();
            }
        }
    } finally {
        if (browser) {
            try { await browser.close(); } catch { }
        }
    }

    // 插入到每日推荐表
    for (const podcast of limitedPodcasts) {
        await mysqlConnection.execute(
            "ecouterj",
            `INSERT INTO daily_podcast_recommendation 
             (id, station, title, description, url, duration, created_at, cover_image,
              direct_url, content_length, url_resolved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
           ON DUPLICATE KEY UPDATE
             title        = ?,
             description  = ?,
             url          = ?,
             duration     = ?,
             created_at   = ?,
             cover_image  = ?,
             direct_url     = ?,
             content_length = ?,
             url_resolved_at = NOW()`,
            [
                // INSERT 值
                podcast.id,
                podcast.station,
                podcast.title,
                podcast.description,
                podcast.url,
                podcast.duration,
                podcast.created,
                podcast.cover_image,
                podcast.direct_url,
                podcast.content_length,
                // ON DUPLICATE KEY UPDATE 对应的值
                podcast.title,
                podcast.description,
                podcast.url,
                podcast.duration,
                podcast.created,
                podcast.cover_image,
                podcast.direct_url,
                podcast.content_length
            ]
        );
    }

    // 归档完整的播客列表信息
    for (const podcast of limitedPodcasts) {
        const publishedAt = convertUnixToDatetime(podcast.created);
        try {
            await mysqlConnection.execute(
                "ecouterj",
                `INSERT INTO podcast_archive
                (podcast_id, title, url, player_url, duration, published_at, description,
                cover_image, content_length, site, show_id, show_title, show_url, direct_url)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                    title        = ?,
                    url          = ?,
                    player_url   = ?,
                    duration     = ?,
                    published_at = ?,
                    description  = ?,
                    cover_image  = ?,
                    content_length = ?,
                    site         = ?,
                    show_id      = ?,
                    show_title   = ?,
                    show_url     = ?,
                    direct_url   = ?`,
                [
                    // INSERT
                    podcast.id,
                    podcast.title,
                    podcast.url,
                    podcast.playerUrl || null,
                    podcast.duration,
                    publishedAt,
                    podcast.description || null,
                    podcast.cover_image || null,
                    podcast.content_length || null,
                    podcast.station,
                    podcast.show_id || null,
                    podcast.show_title || null,
                    podcast.show_url || null,
                    podcast.direct_url || null,

                    // ON DUPLICATE
                    podcast.title,
                    podcast.url,
                    podcast.playerUrl || null,
                    podcast.duration,
                    publishedAt,
                    podcast.description || null,
                    podcast.cover_image || null,
                    podcast.content_length || null,
                    podcast.station,
                    podcast.show_id || null,
                    podcast.show_title || null,
                    podcast.show_url || null,
                    podcast.direct_url || null,
                ]
            );
        } catch (error) {
            console.error(`❌ Error inserting archive for podcast ${podcast.id}:`, error);
        }
    }

    await axios.post('http://localhost:3000/poadcast/batchTranscribeDaily')
        .then(() => console.log("✅ Batch transcription triggered."))
        .catch((err) => console.error("❌ Error triggering batch transcription:", err.message));

    console.log("Daily podcast recommendations updated successfully.");
}

async function findImageForPodcast(podcast, page) {
    const { title, station } = podcast;
    const query = `${station}: ${title}`.trim();
    const url = `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(query)}`;

    try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });

        const containerSelector = 'div.H8Rx8c img';
        await page.waitForSelector(containerSelector, { timeout: 30_000 });

        const imageUrl = await page.$eval(containerSelector, img => img.getAttribute('src'));
        if (!imageUrl) throw new Error('Unable to get image URL.');

        return imageUrl;
    } catch (err) {
        console.error('findImageForPodcast failed:', err.message);
        return getRandomBase64Image();
    }
}

module.exports = fetchAllPodcasts