const STATION_TITLES = {
  FRANCEINFO: 'France Info',
  FRANCEINTER: 'France Inter',
  FRANCEMUSIQUE: 'France Musique',
  FRANCECULTURE: 'France Culture',
  MOUV: "Mouv'",
  FIP: 'FIP'
};

let bam = null;
let bound = false;
let ignoringEvents = false;
let handlers = {};

const state = {
  active: false,
  playing: false,
  pausedByUser: false,
  stoppedByUser: false,
  station: '',
  sid: '',
  startStreamSec: 0,
  accumulatedMs: 0,
  playStartedAtMs: 0
};

function flushElapsed() {
  if (state.playing && state.playStartedAtMs) {
    state.accumulatedMs += Math.max(0, Date.now() - state.playStartedAtMs);
    state.playStartedAtMs = 0;
  }
}

function getElapsedSec() {
  let ms = state.accumulatedMs;
  if (state.playing && state.playStartedAtMs) {
    ms += Math.max(0, Date.now() - state.playStartedAtMs);
  }
  return ms / 1000;
}

function getSnapshot() {
  const elapsedSec = getElapsedSec();
  return {
    active: state.active,
    playing: state.playing,
    pausedByUser: state.pausedByUser,
    stoppedByUser: state.stoppedByUser,
    station: state.station,
    sid: state.sid,
    elapsedSec,
    estimatedStreamSec: Math.max(0, state.startStreamSec + elapsedSec)
  };
}

function resetState() {
  state.active = false;
  state.playing = false;
  state.pausedByUser = false;
  state.stoppedByUser = false;
  state.station = '';
  state.sid = '';
  state.startStreamSec = 0;
  state.accumulatedMs = 0;
  state.playStartedAtMs = 0;
}

function ensureManager() {
  if (bam) return bam;
  if (typeof wx === 'undefined' || typeof wx.getBackgroundAudioManager !== 'function') return null;
  bam = wx.getBackgroundAudioManager();
  if (!bound && bam) {
    bound = true;
    bam.onPlay(() => {
      if (ignoringEvents || !state.active) return;
      state.playing = true;
      state.pausedByUser = false;
      state.stoppedByUser = false;
      if (!state.playStartedAtMs) state.playStartedAtMs = Date.now();
      if (handlers.onUserPlay) handlers.onUserPlay(getSnapshot());
    });
    bam.onPause(() => {
      if (ignoringEvents || !state.active) return;
      flushElapsed();
      state.playing = false;
      state.pausedByUser = true;
      if (handlers.onUserPause) handlers.onUserPause(getSnapshot());
    });
    bam.onStop(() => {
      if (ignoringEvents || !state.active) return;
      flushElapsed();
      state.playing = false;
      state.stoppedByUser = true;
      if (handlers.onUserStop) handlers.onUserStop(getSnapshot());
    });
    bam.onEnded(() => {
      if (ignoringEvents || !state.active) return;
      flushElapsed();
      state.playing = false;
      state.stoppedByUser = true;
      if (handlers.onUserStop) handlers.onUserStop(getSnapshot());
    });
    bam.onError((err) => {
      if (ignoringEvents || !state.active) return;
      flushElapsed();
      state.playing = false;
      if (handlers.onError) handlers.onError(err, getSnapshot());
    });
  }
  return bam;
}

function setHandlers(nextHandlers = {}) {
  handlers = nextHandlers || {};
}

function start({ streamBaseUrl, station, sid, startStreamSec = 0 }) {
  const mgr = ensureManager();
  if (!mgr || !streamBaseUrl || !station) return false;

  const upper = String(station).toUpperCase();
  const title = STATION_TITLES[upper] || upper;
  const fromSec = Number.isFinite(startStreamSec) && startStreamSec >= 0 ? startStreamSec : 0;
  const url = `${streamBaseUrl}&fromSec=${fromSec.toFixed(2)}&ts=${Date.now()}`;

  ignoringEvents = true;
  resetState();
  state.active = true;
  state.station = upper;
  state.sid = sid || '';
  state.startStreamSec = fromSec;
  state.playStartedAtMs = Date.now();
  state.playing = true;

  try {
    mgr.title = title;
    mgr.epname = 'Direct';
    mgr.singer = 'Radio France · EcouteRJ';
    mgr.coverImgUrl = `/src/posters/${upper}.png`;
    mgr.src = url;
  } catch (err) {
    ignoringEvents = false;
    resetState();
    return false;
  }
  ignoringEvents = false;
  return true;
}

function stop() {
  const snapshot = getSnapshot();
  const mgr = bam;
  ignoringEvents = true;
  resetState();
  if (mgr) {
    try { mgr.stop(); } catch (_) { }
  }
  ignoringEvents = false;
  return snapshot;
}

function isActive() {
  return state.active;
}

module.exports = {
  setHandlers,
  start,
  stop,
  isActive,
  getSnapshot
};
