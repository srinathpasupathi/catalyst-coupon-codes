'use strict';

const { randomInt } = require('node:crypto');

// 19 characters. Left out: 0 O Q, 1 I L, 2 Z, 5 S, 6 G, 8 B and U, which are easy to mix up, and the other vowels, so
// that no words appear by accident. 19^12 is about 2 * 10^15 codes, or 50 bits.
const ALPHABET = 'CDFHJKMNPRTVWXY3479';
const LENGTH = 12;
const STORED = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`);

const randomCode = () => Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

// People type codes in any case, with or without hyphens and spaces. They are stored in one form only: a unique column
// sees CODE and code as two values, while = in ZCQL finds both.
// Returns null for text that cannot be one of our codes.
function normalize(typed) {
  if (typeof typed !== 'string' || typed.length > 60) return null;
  const code = typed.replace(/[\s-]/g, '').toUpperCase();
  return STORED.test(code) ? code : null;
}

const display = (code) => code.match(/.{4}/g).join('-');

module.exports = { ALPHABET, LENGTH, randomCode, normalize, display };
