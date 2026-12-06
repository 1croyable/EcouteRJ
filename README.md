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

Starting `server/server-node/bin/www` keeps six station audio collectors running, with 300 seconds of audio per station. Only stations with an open listener WebSocket run transcription. Listeners on the same station share one recognizer. The last disconnect stops that recognizer and clears its subtitle cache, while audio collection continues. New transcription starts at the live audio head when the first listener connects. Active stations retain 360 seconds of recognized subtitles and share one model's GPU FIFO.

Live playback and the frontend subtitle display head run five seconds behind the live audio head. The user's audio cursor can rewind independently. WebSocket immediately caches recognized revisions on the client, and one complete upcoming sentence is shown as a preview. Current and past subtitle rows can jump to their own start times when audio is available; preview sentences cannot jump until the frontend head reaches them. Missing captions show a loading indicator when no preview is available. Rewinding changes highlighting without hiding previously revealed sentences. Received subtitles remain in client memory until playback is closed, and view updates send only changed lines. New phrase groups enter 50 ms apart, including across line breaks.

Decoded PCM is submitted on arrival, with no fixed submission interval. Audio received while inference is busy is coalesced for the next request, which starts as soon as the current request completes. After its initial 0.8 seconds of context, the worker can infer on any newly available audio without a 250 ms gate. The model processes overlapping 5.2-second windows from the oldest pending audio; longer backlogs are retained instead of being truncated to the context window. Audio retries are deduplicated and unacknowledged subtitle revisions are replayed. Backlogs are bounded to 300 seconds; overflow is reported as dropped audio.

Worker HTTP connections are reused. Subtitle messages retain absolute stream timestamps, and phrase groups contain word indexes instead of duplicate word objects. The client also accepts the earlier object-based phrase groups. Grouping and view comparison keys are calculated only for changed sentences.

`GET /live-stream/stations` exposes `stats.activeConnections` (open listener sockets), `stats.asrLagSec`, `stats.asr.queueWaitMs`, `inferMs`, `requestMs` (worker request round trip), `advancedAudioSec` (new audio covered by that response), `pendingAudioSec`, `workerBufferedSec`, and dropped-audio counters. Five seconds is the playback offset, not a model response deadline; delayed recognition keeps the loading indicator visible.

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

