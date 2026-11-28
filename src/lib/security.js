'use strict';
const crypto = require('node:crypto');

/** Constant-time string comparison (hashes first so lengths never leak). */
const safeEqual = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
module.exports = { safeEqual };
