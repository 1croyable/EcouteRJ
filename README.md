# EcouteRJ - WeChat Mini-Program for French Listening Practice

---

## ✨ Project Overview &#x20;

EcouteRJ is a lightweight and user-focused WeChat Mini-Program designed to help users improve their French listening skills through daily podcasts. By integrating the Radio France API, this app provides real-time access to the latest French radio podcasts. Users can listen, manage their listening history, and build a personalized vocabulary book to aid language learning in an effortless and enjoyable way. &#x20;

## 📖 Core Features &#x20;

### 1. **Daily Podcast List** &#x20;

- Displays the latest podcasts retrieved from the **Radio France API**  .
- Only **today's podcasts** are shown—no historical data is stored from past days. &#x20;
- Users can **click on a podcast** to start listening immediately. &#x20;

### 2. **User Management & History** &#x20;

- Tracks **which podcasts the user has listened to**  .
- Stores a **personal listening history** for easy access. &#x20;
- Provides a **user vocabulary book** where selected words are saved for later review. &#x20;

### 3. **Podcast Player & Interaction** &#x20;

- Clicking on a podcast opens a **popup player** instead of navigating to a separate page. &#x20;
- Users can highlight and **record words** in real time while listening. &#x20;
- Words are saved to their personal **vocabulary book**  .
- Integrated **word definitions** for instant lookup. &#x20;

### 4. the word flashing interface

### Live radio subtitle synchronization

Starting `server/server-node/bin/www` starts all six station collectors, even with no listeners. Each station retains 300 seconds of audio and 360 seconds of recognized subtitles. Listener disconnects do not stop transcription or clear the station caches. The stations share one model and its GPU inference FIFO; each station has its own audio backlog and sentence state.

The start response includes cached subtitles, and WebSocket supplies a `subtitle_snapshot` and subsequent `subtitle` revisions. The client keeps received subtitles until playback is closed, with no age or line-count eviction. A separate frontend clock controls which sentences have been revealed; rewinding the user's audio changes highlighting without hiding later subtitles. Reconnects replay available subtitles from the session's initial playback time. View updates send changed lines rather than the entire accumulated transcript. Newly displayed phrase groups enter 50 ms apart, including across line breaks.

PCM is submitted every 250 ms and coalesced while inference is busy. The model processes 5.2-second windows from the oldest pending audio; longer backlogs are retained instead of being truncated to the context window. Audio retries are deduplicated and unacknowledged subtitle revisions are replayed. Backlogs are bounded to 300 seconds; overflow is reported as dropped audio.

`GET /live-stream/stations` exposes `stats.asrLagSec` (audio head minus processed audio), `stats.asr.queueWaitMs`, `inferMs`, `pendingAudioSec`, `workerBufferedSec`, and dropped-audio counters. These distinguish inference/queue delays from client rendering delays. A five-second playback delay only covers recognition if the shared GPU can sustain all six stations. A cold server needs time to load the model and build its initial caches.

A newly spawned worker gets 15 seconds to initialize, then health checks wait for the model to report ready before transcription starts. Transformers warnings and progress bars are disabled. After changing this pipeline, restart both the Node server and the Python ASR worker, and recompile the mini-program.

## 🌟 Unique Aspects &#x20;

- **Minimalist & Lightweight**: Designed for fragmented learning time. &#x20;
- **User-Centric Design**: Focuses on passive, enjoyable learning rather than rote memorization. &#x20;
- **Interactive Vocabulary Builder**: Words naturally reinforce learning without feeling like a study session. &#x20;
- **Entertainment-Focused**: The core goal is immersion in French content rather than word-count goals. &#x20;

---

### 💪 Contribution & Further Improvements &#x20;

If you have suggestions or improvements, feel free to contribute to the project! &#x20;

> Stay tuned for the GitHub repository link once the project reaches the next development phase! &#x20;

