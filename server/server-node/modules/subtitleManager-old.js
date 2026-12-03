const mysqlConnection = require('../db/connection.js');
const axios = require('axios');
const { execSync } = require('child_process');
const { getConfig } = require('../config/configLoader');
const fs = require('fs');
const path = require('path');
const tmp = require('tmp');
const ffmpeg = require('fluent-ffmpeg');

module.exports = class SubtitleManager {
    constructor(podcastInfo) {
        this.podcastInfo = podcastInfo;
        this.duration = podcastInfo.duration;
        this.subtitles = [];
        this.currentSubtitleIndex = 0;
    }

    // 主要入口函数
    async applySubtitlesWithTargetTime(targetTime) {
        // 计算需要获取的字幕范围
        const range = this.calculateFetchWindow(targetTime);
        if (!range) return [];

        // 查询数据库中已缓存的字幕
        const cachedSubtitles = await this.querySubtitlesFromDB(range.start, range.end);

        // 获取缺失的字幕片段，如果没有缺失，则直接返回
        const missingSegments = this.splitSubtitleGaps(range, cachedSubtitles);
        if (missingSegments.length === 0) {
            return cachedSubtitles;
        }

        // 生成缺失片段的音频文件并进行语音识别
        const audioSegments = await this.generateAudioSegmentsForAzure(missingSegments);
        const newSubtitles = await this.transcribeAudioSegmentsWithAzure(audioSegments);

        // 合并新旧字幕，并做后处理
        const combined = this.mergeSubtitleSegments(cachedSubtitles, newSubtitles);

        // 将新字幕存入数据库
        await this.storeSubtitlesToDB(newSubtitles);

        return combined;
    }

    // 确定时间轴范围
    calculateFetchWindow(targetTime) {
        if (targetTime < 0 || targetTime > this.duration) {
            return null;
        }

        if (targetTime < 25) {
            return { start: 0, end: Math.min(targetTime + 25, this.duration) };
        } else if (targetTime > this.duration - 25) {
            return { start: Math.max(targetTime - 5, 0), end: this.duration };
        } else {
            return { start: targetTime - 5, end: targetTime + 25 };
        }
    }

    // 查询数据库中的字幕
    async querySubtitlesFromDB(startTime, endTime) {
        const query = `
            SELECT * FROM subtitle_cache 
            WHERE podcast_id = ? 
            AND end_time > ? AND start_time < ?
            ORDER BY start_time ASC
        `;
        const params = [this.podcastInfo.id, startTime, endTime];
        const results = await mysqlConnection.execute('ecouterj', query, params);
        return results.map(result => ({
            startTime: result.start_time,
            endTime: result.end_time,
            transcript: result.transcript,
        }));
    }


    // 计算缺失的字幕片段
    splitSubtitleGaps(requestedRange, cachedSubtitles) {
        const gaps = [];
        let current = requestedRange.start;

        // 保证字幕按开始时间排序
        const sortedSubs = cachedSubtitles.slice().sort((a, b) => a.startTime - b.startTime);

        // 从请求区间里减去已缓存的覆盖部分
        for (const sub of sortedSubs) {
            // 如果当前指针在字幕开始之前，则[ current, sub.startTime ] 为空缺区间
            if (current < sub.startTime) {
                gaps.push({ start: current, end: Math.min(sub.startTime, requestedRange.end) });
            }
            current = Math.max(current, sub.endTime);
            if (current >= requestedRange.end) {
                break;
            }
        }
        if (current < requestedRange.end) {
            gaps.push({ start: current, end: requestedRange.end });
        }

        // 排除太短的区间（例如不到 1 秒的）
        return gaps.filter(gap => gap.end - gap.start > 1);
    }

    // 生成音频WAV片段
    async generateAudioSegmentsForAzure(gapSegments) {
        // 创建临时目录用于保存下载和生成的音频文件
        const tmpDir = tmp.dirSync({ unsafeCleanup: true });
        const tempDirPath = tmpDir.name;

        // 下载 podcast 的 MP3 文件至临时目录，卡在这里直到下载完成
        const mp3FilePath = path.join(tempDirPath, 'input.mp3');
        const writer = fs.createWriteStream(mp3FilePath);
        const response = await axios({
            method: 'get',
            url: this.podcastInfo.url,
            responseType: 'stream'
        });
        response.data.pipe(writer);
        await new Promise((resolve, reject) => {
            writer.on('finish', resolve);
            writer.on('error', reject);
        });

        const audioSegments = [];

        // 对每个缺失的时间段使用 ffmpeg 进行切割、重采样和转换为 WAV 文件
        for (const gap of gapSegments) {
            const segmentFilePath = path.join(tempDirPath, `segment_${gap.start}_${gap.end}.wav`);
            const duration = gap.end - gap.start;
            await new Promise((resolve, reject) => {
                ffmpeg(mp3FilePath)
                    .setStartTime(gap.start) // 开始时间（秒）
                    .setDuration(duration)    // 持续时长（秒）
                    .audioCodec("pcm_s16le")  // 采样格式：16位 PCM
                    .audioChannels(1)         // 单声道
                    .audioFrequency(16000)    // 采样率 16kHz
                    .format("wav")
                    .on('end', () => resolve())
                    .on('error', (err) => reject(err))
                    .save(segmentFilePath);
            });
            audioSegments.push({
                segmentFilePath,
                startTime: gap.start,
                endTime: gap.end
            });
        }

        return audioSegments;
    }

    parseTime(timeStr) {
        const [hms, ms] = timeStr.split(',');
        const [h, m, s] = hms.split(':').map(Number);
        return h * 3600 + m * 60 + s + Number(ms) / 1000;
    }

    formatTime(totalSeconds) {
        const h = Math.floor(totalSeconds / 3600);
        const m = Math.floor((totalSeconds % 3600) / 60);
        const s = Math.floor(totalSeconds % 60);
        const ms = Math.floor((totalSeconds - Math.floor(totalSeconds)) * 1000);
        const pad = num => num.toString().padStart(2, '0');
        return `${pad(h)}:${pad(m)}:${pad(s)},${ms.toString().padStart(3, '0')}`;
    }

    // 用于解析 SRT 格式字幕文本，并根据偏移量（单位秒）调整时间戳，字幕的格式：
    /*
        1
        00:00:00,000 --> 00:00:05,000
        This is the first subtitle.

        2
        00:00:05,000 --> 00:00:10,000
        This is the second subtitle.
    */
    parseSrt(srtText, offset) {
        const cues = [];
        // 将整个 SRT 文件按空行拆分成各个字幕块
        const blocks = srtText.split(/\n\s*\n/);
        for (const block of blocks) {
            const lines = block.split('\n').filter(line => line.trim().length > 0);
            if (lines.length < 3) continue;
            // 第二行为时间区间
            const timeRange = lines[1].trim();
            const text = lines.slice(2).join(' ').trim();
            const timeMatch = timeRange.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
            if (timeMatch) {
                const startSec = parseInt(timeMatch[1], 10) * 3600
                    + parseInt(timeMatch[2], 10) * 60
                    + parseInt(timeMatch[3], 10)
                    + parseInt(timeMatch[4], 10) / 1000;
                const endSec = parseInt(timeMatch[5], 10) * 3600
                    + parseInt(timeMatch[6], 10) * 60
                    + parseInt(timeMatch[7], 10)
                    + parseInt(timeMatch[8], 10) / 1000;
                cues.push({
                    startTime: offset + startSec,
                    endTime: offset + endSec,
                    transcript: text
                });
            }
        }
        if (cues.length === 0) {
            const timeRange = srtText.split('\n')[1].trim();
            const text = srtText.split('\n').slice(2).join(' ').trim();
            const timeMatch = timeRange.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
            if (timeMatch) {
                const startSec = parseInt(timeMatch[1], 10) * 3600
                    + parseInt(timeMatch[2], 10) * 60
                    + parseInt(timeMatch[3], 10)
                    + parseInt(timeMatch[4], 10) / 1000;
                const endSec = parseInt(timeMatch[5], 10) * 3600
                    + parseInt(timeMatch[6], 10) * 60
                    + parseInt(timeMatch[7], 10)
                    + parseInt(timeMatch[8], 10) / 1000;
                cues.push({
                    startTime: offset + startSec,
                    endTime: offset + endSec,
                    transcript: text
                });
                cues.push({
                    startTime: offset + startSec,
                    endTime: offset + endSec,
                    transcript: text
                });
            }
        }
        return cues;
    }

    processSingleTranscriptBlock(transcriptText, tmpSRTFileText) {
        /*
            格式类似这样，没有标号
            00:00:00,070 --> 00:00:19,350
            text
        */
        const content = tmpSRTFileText
        if (!content) return '';
        // 解析 SRT 内容（假设每个块为两行：时间行和文本行）
        const lines = content.split('\n').map(line => line.trim()).filter(line => line.length > 0);
        const timeRegex = /^(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})$/;
        const cues = [];
        for (let i = 0; i < lines.length; i++) {
            const match = timeRegex.exec(lines[i]);
            if (match && i + 1 < lines.length) {
                // 匹配上了时间标志
                cues.push({
                    startTime: this.parseTime(match[1]),
                    endTime: this.parseTime(match[2]),
                    text: lines[i + 1]
                });
                i++; // 跳过文本行
            }
        }
        // 添加最后一个
        const line1 = transcriptText.split('\n')[0].trim();
        const line2 = transcriptText.split('\n')[1].trim();
        const match = timeRegex.exec(line1);
        if (match && line2) {
            cues.push({
                startTime: this.parseTime(match[1]),
                endTime: this.parseTime(match[2]),
                text: line2
            });
        }

        // 到此，cues里有许多个对象，包含了开始时间、结束时间和文本，他们都是重复的
        // 根据标点（这里以句号为例）进行递归分段
        const segments = [];
        let currentIndex = 0;
        let lastPuncPos = -1;
        let lastEndTime = 0;
        while (currentIndex < cues.length) {
            // 取当前剩余队列
            const remaining = cues.slice(currentIndex);
            const lastCue = remaining[remaining.length - 1];
            // 检查最后一行文本中标点符号的位置
            const substring = lastCue.text.substring(lastPuncPos + 1);
            const punctuationRegex = /[.。,，!！?？]/;
            const matchPunc = punctuationRegex.exec(substring);
            const puncPos = matchPunc ? matchPunc.index : -1;
            if (puncPos === -1) {
                // 如果没有句号则直接用最后一段的文本
                const segStart = remaining[0].startTime;
                if (lastEndTime === 0) {
                    lastEndTime = segStart;
                }
                const segEnd = lastCue.endTime;
                const segText = lastCue.text.trim();
                segments.push({ start: lastEndTime, end: segEnd, text: segText.substring(lastPuncPos + 1) });
                break;
            } else {
                // 在剩余队列中找第一个文本字符位置达到 puncPos且该位置为句号的 cue
                let boundary = null;
                for (let j = 0; j < remaining.length; j++) {
                    if (remaining[j].text.length > puncPos && remaining[j].text.charAt(puncPos) === punc) {
                        boundary = j; // 找到了，第j个对象是第一个分段，把对象的序号存在boundary中
                        break;
                    }
                }
                // 若找不到，则认为最后一行为分界
                if (boundary === null) {
                    boundary = remaining.length - 1;
                }
                const segStart = remaining[0].startTime;
                if (lastEndTime === 0) {
                    lastEndTime = segStart;
                }
                const segEnd = remaining[boundary].endTime;
                // 截取 boundary cue 文本直到句号（含句号）
                const segText = remaining[boundary].text.substring(lastPuncPos + 1, lastPuncPos + puncPos + 2).trim();
                segments.push({ start: lastEndTime, end: segEnd, text: segText });
                // 更新相关变量
                currentIndex += (boundary + 1);
                lastPuncPos = puncPos;
                lastEndTime = segEnd;
            }
        }

        // 生成 SRT 格式字符串
        const outputBlocks = segments.map((seg, idx) => {
            return `${idx + 1}\n${this.formatTime(seg.start)} --> ${this.formatTime(seg.end)}\n${seg.text}\n`;
        });

        return outputBlocks.join('\n');
    }

    transcript2srt(tmpSRTFile, transcriptText) {
        /* 
            格式类似这样，没有标号
            00:00:00,070 --> 00:00:19,350
            text

            00:00:00,070 --> 00:00:19,350
            text
        */
        // 根据空白行分割 transcriptText 为多个块
        const transcriptTextBlocks = transcriptText.split(/\n\s*\n/).map(block => block.trim()).filter(block => block.length > 0);
        // 先对 tmpSRTFile 做分割，找到对应的时间段
        const content = fs.readFileSync(tmpSRTFile, 'utf8');
        const lines = content.split('\n');
        const timeRegex = /^(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})$/;
        const blocks = [];
        let currentBlock = [];
        let prevTextLen = 0;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (timeRegex.test(line)) {
                // 下一行是文本行，因为要判断是否是新的区块，所以要先拿到文本行
                const textLine = lines[i + 1].trim();
                if (prevTextLen > 0 && textLine.length < prevTextLen) {
                    blocks.push(currentBlock.join('\n'));
                    currentBlock = [];
                }
                currentBlock.push(line);
                currentBlock.push(textLine);
                prevTextLen = textLine.length;
                i++; // 跳过文本行
            } else {
                // 空行
                currentBlock.push(line);
            }
        }
        if (currentBlock.length > 0) {
            blocks.push(currentBlock.join('\n'));
        }

        // 对每个块调用 processSingleTranscriptBlock 处理
        const srtSegments = transcriptTextBlocks.map((transcriptTextBlock, index) => this.processSingleTranscriptBlock(transcriptTextBlock, blocks[index]));

        // 拼接所有块的结果
        return srtSegments.join('\n\n');
    }

    // 使用 Azure 语音识别 API 进行语音转文本
    async transcribeAudioSegmentsWithAzure(audioSegments) {
        const subscriptionKey = getConfig('azure.AZURE_SPEECH_KEY');
        const region = getConfig('azure.AZURE_SPEECH_REGION');
        if (!subscriptionKey || !region) {
            throw new Error('Missing Azure Speech subscription key or region. Please set AZURE_SPEECH_KEY and AZURE_SPEECH_REGION env variables.');
        }
        const captioningScriptPath = path.join(__dirname, '../utilities/captioning.js');

        // Promise 数组
        const transcriptionPromises = audioSegments.map(async segment => {
            const tmpSRTFile = tmp.tmpNameSync({ postfix: '.srt' });
            const audioFile = segment.segmentFilePath;
            const outputFile = tmp.tmpNameSync({ postfix: '.txt' });
            const cmd = `node "${captioningScriptPath}" --key ${subscriptionKey} --recognizing --region ${region} --input "${audioFile}" --output "${outputFile}" --tmpSRTFile "${tmpSRTFile}" --srt --threshold 5 --profanity mask`;

            try {
                execSync(cmd, { stdio: 'inherit' });
                const transcriptText = fs.readFileSync(outputFile, 'utf8');
                const srtText = this.transcript2srt(tmpSRTFile, transcriptText);
                // 解析 SRT 文件，调整每个 cue 的开始结束时间
                const cues = this.parseSrt(srtText, segment.startTime);
                return cues;
            } catch (err) {
                console.error(`Error transcribing audio segment ${audioFile}:`, err);
                return [];  // 出错时返回空数组
            } finally {
                if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile);
                if (fs.existsSync(tmpSRTFile)) fs.unlinkSync(tmpSRTFile);
            }
        });

        const results = await Promise.all(transcriptionPromises);

        return results.flat();
    }

    // 合并新旧字幕片段
    mergeSubtitleSegments(existingSubtitles, newSubtitles) {
        const merged = [...existingSubtitles, ...newSubtitles];
        return merged.sort((a, b) => a.startTime - b.startTime);
    }

    // 存储字幕到数据库
    async storeSubtitlesToDB(subtitles) {
        if (!subtitles || subtitles.length === 0) return;

        // 构建要插入的数据，每条记录包含 podcast_id, start_time, end_time, transcript, source, url
        const values = subtitles.map(sub => [
            this.podcastInfo.id,
            sub.startTime,
            sub.endTime,
            sub.transcript,
            this.podcastInfo.url
        ]);

        const placeholders = values.map(() => "(?,?,?,?,?)").join(",");

        const query = `INSERT INTO subtitle_cache (podcast_id, start_time, end_time, transcript, url) VALUES ${placeholders}`;

        try {
            await mysqlConnection.execute('ecouterj', query, values.flat());
        } catch (err) {
            console.error("Error storing subtitles to DB: ", err);
        }
    }
}