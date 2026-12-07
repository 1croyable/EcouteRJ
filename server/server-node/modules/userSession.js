const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { getConfig } = require('../config/configLoader');
const secret = process.env.USER_SESSION_SECRET || getConfig('jwt.secret') || crypto.randomBytes(48).toString('hex');
const options = { issuer: 'ecouterj', audience: 'miniprogram' };

function issue(openid) {
    return { token: jwt.sign({}, secret, { ...options, subject: openid, expiresIn: '7d' }), expiresAt: Date.now() + 7 * 86400000 };
}

function requireUser(req, res, next) {
    try {
        const token = (req.headers.authorization || '').replace(/^Bearer /, '');
        req.wechatOpenid = jwt.verify(token, secret, { ...options, algorithms: ['HS256'] }).sub;
        next();
    } catch (_) {
        res.status(401).json({ status: 'error', message: '请重新登录' });
    }
}

module.exports = { issue, requireUser };
