const BACKEND_HOST = '192.168.3.7';
const BACKEND_PORT = 3000;
const USE_HTTPS = false;

const HTTP_PROTOCOL = USE_HTTPS ? 'https' : 'http';
const WS_PROTOCOL = USE_HTTPS ? 'wss' : 'ws';
const HOST_WITH_PORT = BACKEND_PORT ? `${BACKEND_HOST}:${BACKEND_PORT}` : BACKEND_HOST;

const API_BASE = `${HTTP_PROTOCOL}://${HOST_WITH_PORT}`;
const WS_BASE = `${WS_PROTOCOL}://${HOST_WITH_PORT}`;

module.exports = {
  BACKEND_HOST,
  BACKEND_PORT,
  USE_HTTPS,
  API_BASE,
  WS_BASE
};
