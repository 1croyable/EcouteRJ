const mysqlConnection = require('../db/connection');
const { exec } = require('child_process');
const tmp = require('tmp');
const fs = require('fs');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const { getConfig } = require('../config/configLoader');
const FormData = require('form-data');
const axios = require('axios');
const sdk = require("microsoft-cognitiveservices-speech-sdk");

class Subtitle {
    constructor(startTime, endTime, transcript) {
        this.startTime = startTime;
        this.endTime = endTime;
        this.transcript = transcript;
    }

    toDBRow(url) {
        return {
            url: url,
            start_time: this.startTime,
            end_time: this.endTime,
            transcript: this.transcript,
            source: 'azure'
        };
    }
}

class SubtitleManager {
    constructor(audioUrl) {
        this.audioUrl = audioUrl;
    }

    // 辅助函数
    static chunkWordsByPunctuationAndCount(words, maxWords = 6, punc = '') {
        const segments = [];
        let buffer = [];

        for (const w of words) {
            buffer.push(w);
            const text = w.Word || w.displayText || w.lexical || '';
            const endsPunct = /[,.!?，。！？]$/.test(text);
            if (endsPunct || buffer.length >= maxWords) {
                segments.push(buffer);
                buffer = [];
            }
        }
        if (buffer.length > 0) {
            segments.push(buffer);
        }
        segments[segments.length - 1][segments[segments.length - 1].length - 1].Word += punc;
        return segments;
    }

    // 获取字幕，开始时间和持续多久，是入口
    async fetchSubtitles(startTime, duration) {
        console.log(`开始获取 ${this.audioUrl} 的字幕，开始时间: ${startTime}, 持续时间: ${duration}`);
        startTime = Number(startTime);
        duration = Number(duration);
        console.log(`这里是第一步，获取字幕，开始时间: ${startTime}, 持续时间: ${duration}`);
        const endTime = startTime + duration;
        const cachedSubtitles = await this.querySubtitlesFromDB(startTime, endTime);
        console.log(`这里是第二步刚完成，查询数据库中的字幕，数量: ${cachedSubtitles.length}`);
        //检查是否还有剩余字幕
        const query = `SELECT * FROM subtitle_cache WHERE url = ? AND start_time > ?`;
        const params = [this.audioUrl, endTime];
        const remainingSubtitles = await mysqlConnection.execute('ecouterj', query, params);
        console.log(`这里是第三步，查询剩余字幕，数量: ${remainingSubtitles.length}`);
        return { "subtitles": cachedSubtitles.sort((a, b) => a.startTime - b.startTime), "ifRemain": remainingSubtitles.length > 0 };
    }


    // 查询数据库中的字幕
    async querySubtitlesFromDB(startTime, endTime) {
        const query = `
          SELECT start_time, end_time, transcript
          FROM subtitle_cache
          WHERE url = ?
            AND end_time > ?
            AND start_time < ?
          ORDER BY start_time ASC
        `;
        const params = [this.audioUrl, startTime, endTime];

        try {
            const rows = await mysqlConnection.execute('ecouterj', query, params);

            return rows.map(row => new Subtitle(row.start_time, row.end_time, row.transcript));
        } catch (error) {
            console.error('Error querying subtitles from DB:', error);
            return [];
        }
    }

    // 调用Azure的语音识别SDK
    async transcribeWithSDK(audioFilePath, offsetTime = 0) {
        return new Promise((resolve, reject) => {
            const subscriptionKey = getConfig('azure.AZURE_SPEECH_KEY');
            const region = getConfig('azure.AZURE_SPEECH_REGION');

            const speechConfig = sdk.SpeechConfig.fromSubscription(subscriptionKey, region);
            speechConfig.speechRecognitionLanguage = 'fr-FR';
            speechConfig.requestWordLevelTimestamps();
            speechConfig.setProfanity(sdk.ProfanityOption.Masked);

            const audioBuffer = fs.readFileSync(audioFilePath);
            const audioConfig = sdk.AudioConfig.fromWavFileInput(audioBuffer);
            const recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);

            const subtitles = [];

            recognizer.recognized = (s, e) => {
                if (e.result.reason === sdk.ResultReason.RecognizedSpeech) {
                    const json = JSON.parse(e.result.json);
                    const display = json.NBest?.[0]?.Display || '';
                    const words = json.NBest?.[0]?.Words || [];
                    if (!display || words.length === 0) return;

                    // 先按句子分段，保留句末标点
                    const sentences = display.match(/[^.!?。！？]+[.!?。！？]?/g) || [];
                    let wordIndex = 0;
                    // 遍历每个句子，根据词数切分 words，再按静态方法内再细分
                    for (const sentence of sentences) {
                        // console.log(`处理句子: "${sentence}"`);
                        const wCount = sentence.trim().split(/\s+/).length;
                        const segWords = words.slice(wordIndex, wordIndex + wCount);
                        wordIndex += wCount;
                        // 基于标点或长度再切小块，并仅最后一块补标
                        const punc = sentence.slice(-1);
                        const chunks = SubtitleManager.chunkWordsByPunctuationAndCount(segWords, 6, punc);
                        chunks.forEach((chunk, idx) => {
                            const startSec = offsetTime + chunk[0].Offset / 1e7;
                            const last = chunk[chunk.length - 1];
                            const endSec = offsetTime + (last.Offset + last.Duration) / 1e7;
                            // 用 Word 拼接
                            let text = chunk.map(w => w.Word).join(' ');
                            text = text.replace(/\u00A0/g, ' ').normalize('NFC').replace(/\s*'\s*/g, "'").replace(/\s+/g, ' ').trim();
                            subtitles.push(new Subtitle(startSec, endSec, text));
                        });
                    }
                }
            };

            recognizer.sessionStopped = () => {
                recognizer.stopContinuousRecognitionAsync(() => {
                    resolve(subtitles);
                });
            };

            recognizer.canceled = (s, e) => {
                console.warn("Recognition canceled:", e);
                recognizer.stopContinuousRecognitionAsync(() => {
                    resolve(subtitles); // still try to return what we got
                });
            };

            recognizer.startContinuousRecognitionAsync();
        });
    }
}

// 实例并行批量转录每日推荐
SubtitleManager.batchTranscribeLatest = async function () {
    const tempDir = path.join(__dirname, '../tempAudios');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

    // 读取待转录列表
    const podcasts = await mysqlConnection.execute('ecouterj', 'SELECT id, url, direct_url FROM daily_podcast_recommendation');
    console.log(`开始并行转录 ${podcasts.length} 条播客...`);

    // 并行处理
    await Promise.all(podcasts.map(async podcast => {
        const manager = new SubtitleManager(podcast.url);
        const wavPath = path.join(tempDir, `${podcast.id}.wav`);
        // 截取前 80 秒
        // 在并行处理每个播客前，计算动态截取时长
        const probeData = await new Promise((resolve, reject) => {
            ffmpeg.ffprobe(podcast.direct_url, (err, data) => err ? reject(err) : resolve(data));
        });
        const totalDuration = probeData.format.duration;

        await new Promise((resolve, reject) => {
            exec(
                `ffmpeg -y -i "${podcast.direct_url}" -t ${totalDuration} -ar 16000 -ac 1 -acodec pcm_s16le "${wavPath}"`,
                (err) => err ? reject(err) : resolve()
            );
        });
        // SDK 转写
        const subs = await manager.transcribeWithSDK(wavPath, 0);
        console.log(`播客 ${podcast.id} 转写完成，条目: ${subs.length}`);

        // 存入 DB，先清理旧记录
        if (subs.length) {
            await mysqlConnection.execute('ecouterj', 'DELETE FROM subtitle_cache WHERE url = ?', [podcast.url]);
            const values = subs.map(s => [podcast.url, s.startTime, s.endTime, s.transcript, 'azure-sdk']);
            const placeholder = values.map(() => '(?, ?, ?, ?, ?)').join(',');
            const flat = values.flat();
            await mysqlConnection.execute(
                'ecouterj',
                `INSERT INTO subtitle_cache (url, start_time, end_time, transcript, source) VALUES ${placeholder}`,
                flat
            );
        }
        fs.unlinkSync(wavPath);
    }));

    console.log('✅ 并行批量转录结束');
};

module.exports = { SubtitleManager, Subtitle };