const http  = require('http');
const https = require('https');
const { SocksProxyAgent } = require('socks-proxy-agent');



async function getDirectUrlAndLength(rawUrl) {
  const { URL } = require('url');





  // 发一次 HEAD 请求
  async function headOnce(url) {
    return new Promise((resolve, reject) => {
      const lib = url.startsWith('https') ? https : http;
      const req = lib.request(
        url,
        // { method: 'HEAD', followAllRedirects: false, agent: proxyAgent },
        { method: 'HEAD', followAllRedirects: false },
        res => resolve(res)
      );
      req.on('error', reject);
      req.end();
    });
  }

  let finalUrl = rawUrl;
  let res = await headOnce(rawUrl);
  if (res.statusCode === 301 || res.statusCode === 302) {
    finalUrl = new URL(res.headers.location, rawUrl).href;
    res = await headOnce(finalUrl);
  }

  const contentLength = parseInt(res.headers['content-length'] || '0', 10);
  return { directUrl: finalUrl, contentLength };
}

// stream路由辅助函数
async function calculateByteRange(time, duration, totalBytes) {
  const t = parseFloat(time);
  let fileBytes = totalBytes;
  if (!duration || isNaN(t) || isNaN(fileBytes)) {
    return { start: 0, end: fileBytes };
  }
  const ratio = t / duration;
  const start = Math.floor(fileBytes * ratio);
  return { start, end: fileBytes };
}


module.exports = { getDirectUrlAndLength, calculateByteRange };
