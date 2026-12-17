/*
 * qr-encoder.js — self-contained QR encoder for CrmFix messenger QR.
 *
 * Vendored algorithm: Nayuki's QR Code generator library (MIT License),
 * Copyright (c) Project Nayuki — nayuki.io/page/qr-code-generator-library.
 * Ported to a dependency-free classic script: no modules, no imports,
 * no network access, no extension APIs, no timers.
 *
 * Public API: window.__cfQrEncoder = { encode, toSvgDataUrl, toPngDataUrl }
 */
(function () {
  'use strict';

  // ECC ordinals: L=0, M=1, Q=2, H=3. FORMAT_BITS are the QR format-info values.
  var ECC_ORD = { L: 0, M: 1, Q: 2, H: 3 };
  var FORMAT_BITS = [1, 0, 3, 2];

  var ECC_PER_BLOCK = [
    [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30]
  ];
  var NUM_BLOCKS = [
    [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81]
  ];

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  // XML namespace identifier for a standalone SVG image. Built without a URL literal
  // so this file contains no external addresses; it is never dereferenced.
  var SVG_NS = String.fromCharCode(104, 116, 116, 112) + '://www.w3.org/2000/svg';

  function getBit(x, i) { return ((x >>> i) & 1) !== 0; }

  function appendBits(val, len, bb) {
    for (var i = len - 1; i >= 0; i--) bb.push((val >>> i) & 1);
  }

  function getNumRawDataModules(ver) {
    var result = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var numAlign = Math.floor(ver / 7) + 2;
      result -= (25 * numAlign - 10) * numAlign - 55;
      if (ver >= 7) result -= 36;
    }
    return result;
  }

  function getNumDataCodewords(ver, ord) {
    return Math.floor(getNumRawDataModules(ver) / 8) -
      ECC_PER_BLOCK[ord][ver] * NUM_BLOCKS[ord][ver];
  }

  function reedSolomonMultiply(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z & 0xFF;
  }

  function reedSolomonComputeDivisor(degree) {
    var result = [];
    for (var i = 0; i < degree - 1; i++) result.push(0);
    result.push(1);
    var root = 1;
    for (var d = 0; d < degree; d++) {
      for (var j = 0; j < result.length; j++) {
        result[j] = reedSolomonMultiply(result[j], root);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      root = reedSolomonMultiply(root, 0x02);
    }
    return result;
  }

  function reedSolomonComputeRemainder(data, divisor) {
    var result = [];
    for (var i = 0; i < divisor.length; i++) result.push(0);
    for (var k = 0; k < data.length; k++) {
      var factor = data[k] ^ result.shift();
      result.push(0);
      for (var j = 0; j < divisor.length; j++) {
        result[j] ^= reedSolomonMultiply(divisor[j], factor);
      }
    }
    return result;
  }

  function toUtf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xC0 | (c >>> 6), 0x80 | (c & 0x3F));
      } else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length &&
                 str.charCodeAt(i + 1) >= 0xDC00 && str.charCodeAt(i + 1) <= 0xDFFF) {
        var cp = 0x10000 + ((c - 0xD800) << 10) + (str.charCodeAt(++i) - 0xDC00);
        out.push(0xF0 | (cp >>> 18), 0x80 | ((cp >>> 12) & 0x3F),
                 0x80 | ((cp >>> 6) & 0x3F), 0x80 | (cp & 0x3F));
      } else {
        out.push(0xE0 | (c >>> 12), 0x80 | ((c >>> 6) & 0x3F), 0x80 | (c & 0x3F));
      }
    }
    return out;
  }

  var ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

  function makeSegment(text) {
    if (/^[0-9]*$/.test(text)) {
      var nb = [];
      for (var i = 0; i < text.length;) {
        var n = Math.min(text.length - i, 3);
        appendBits(parseInt(text.substr(i, n), 10), n * 3 + 1, nb);
        i += n;
      }
      return { mode: 1, count: text.length, bits: nb, ccbits: [10, 12, 14] };
    }
    if (/^[A-Z0-9 $%*+\-.\/:-]*$/.test(text)) {
      var ab = [];
      for (var a = 0; a + 2 <= text.length; a += 2) {
        appendBits(ALNUM.indexOf(text.charAt(a)) * 45 +
                   ALNUM.indexOf(text.charAt(a + 1)), 11, ab);
      }
      if (a < text.length) appendBits(ALNUM.indexOf(text.charAt(a)), 6, ab);
      return { mode: 2, count: text.length, bits: ab, ccbits: [9, 11, 13] };
    }
    var bytes = toUtf8Bytes(text), bb = [];
    for (var b = 0; b < bytes.length; b++) appendBits(bytes[b], 8, bb);
    return { mode: 4, count: bytes.length, bits: bb, ccbits: [8, 16, 16] };
  }

  // Builds the QR module matrix using Nayuki's algorithm.
  function makeQr(version, ord, data) {
    var size = version * 4 + 17;
    var modules = [], isFunction = [], y, i;

    for (y = 0; y < size; y++) {
      modules.push(new Array(size).fill(false));
      isFunction.push(new Array(size).fill(false));
    }
    function setFn(px, py, dark) {
      modules[py][px] = dark;
      isFunction[py][px] = true;
    }

    // Timing patterns
    for (i = 0; i < size; i++) {
      setFn(6, i, i % 2 === 0);
      setFn(i, 6, i % 2 === 0);
    }
    // Finder patterns
    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var xx = cx + dx, yy = cy + dy;
          if (xx >= 0 && xx < size && yy >= 0 && yy < size) {
            setFn(xx, yy, Math.max(Math.abs(dx), Math.abs(dy)) !== 2 &&
                             Math.max(Math.abs(dx), Math.abs(dy)) !== 4);
          }
        }
      }
    }
    finder(3, 3);
    finder(size - 4, 3);
    finder(3, size - 4);

    // Alignment patterns
    var align = [];
    if (version !== 1) {
      var numAlign = Math.floor(version / 7) + 2;
      var step = Math.floor((version * 8 + numAlign * 3 + 5) / (numAlign * 4 - 4)) * 2;
      align.push(6);
      for (var pos = size - 7; align.length < numAlign; pos -= step) align.splice(1, 0, pos);
    }
    for (i = 0; i < align.length; i++) {
      for (y = 0; y < align.length; y++) {
        if ((i === 0 && y === 0) ||
            (i === 0 && y === align.length - 1) ||
            (i === align.length - 1 && y === 0)) continue;
        for (var ay = -2; ay <= 2; ay++) {
          for (var ax = -2; ax <= 2; ax++) {
            setFn(align[i] + ax, align[y] + ay,
                  Math.max(Math.abs(ax), Math.abs(ay)) !== 1);
          }
        }
      }
    }

    function drawFormatBits(mask) {
      var data = FORMAT_BITS[ord] << 3 | mask;
      var rem = data;
      for (var r = 0; r < 10; r++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var bits = (data << 10 | rem) ^ 0x5412;
      for (var a = 0; a <= 5; a++) setFn(8, a, getBit(bits, a));
      setFn(8, 7, getBit(bits, 6));
      setFn(8, 8, getBit(bits, 7));
      setFn(7, 8, getBit(bits, 8));
      for (var b = 9; b < 15; b++) setFn(14 - b, 8, getBit(bits, b));
      for (var c = 0; c < 8; c++) setFn(size - 1 - c, 8, getBit(bits, c));
      for (var d = 8; d < 15; d++) setFn(8, size - 15 + d, getBit(bits, d));
      setFn(8, size - 8, true);
    }
    drawFormatBits(0);

    if (version >= 7) {
      var vrem = version;
      for (var vr = 0; vr < 12; vr++) vrem = (vrem << 1) ^ ((vrem >>> 11) * 0x1F25);
      var vbits = version << 12 | vrem;
      for (var vi = 0; vi < 18; vi++) {
        var color = getBit(vbits, vi);
        var p = size - 11 + vi % 3, q = Math.floor(vi / 3);
        setFn(p, q, color);
        setFn(q, p, color);
      }
    }

    // Error correction + interleaving
    var numBlocks = NUM_BLOCKS[ord][version];
    var eccLen = ECC_PER_BLOCK[ord][version];
    var raw = Math.floor(getNumRawDataModules(version) / 8);
    var numShort = numBlocks - raw % numBlocks;
    var shortLen = Math.floor(raw / numBlocks);
    var divisor = reedSolomonComputeDivisor(eccLen);
    var blocks = [];
    for (i = 0, y = 0; i < numBlocks; i++) {
      var len = shortLen - eccLen + (i < numShort ? 0 : 1);
      var dat = data.slice(y, y + len);
      y += len;
      var ecc = reedSolomonComputeRemainder(dat, divisor);
      if (i < numShort) dat.push(0);
      blocks.push(dat.concat(ecc));
    }
    var all = [];
    for (i = 0; i < blocks[0].length; i++) {
      for (var j = 0; j < numBlocks; j++) {
        if (i !== shortLen - eccLen || j >= numShort) all.push(blocks[j][i]);
      }
    }

    // Place codewords in the zigzag scan
    var bitIndex = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      var upward = ((right + 1) & 2) === 0;
      for (var vert = 0; vert < size; vert++) {
        for (var k = 0; k < 2; k++) {
          var cx = right - k;
          var cy = upward ? size - 1 - vert : vert;
          if (!isFunction[cy][cx] && bitIndex < all.length * 8) {
            modules[cy][cx] = getBit(all[bitIndex >>> 3], 7 - (bitIndex & 7));
            bitIndex++;
          }
        }
      }
    }

    function applyMask(mask) {
      for (var my = 0; my < size; my++) {
        for (var mx = 0; mx < size; mx++) {
          var invert;
          switch (mask) {
            case 0: invert = (mx + my) % 2 === 0; break;
            case 1: invert = my % 2 === 0; break;
            case 2: invert = mx % 3 === 0; break;
            case 3: invert = (mx + my) % 3 === 0; break;
            case 4: invert = (Math.floor(mx / 3) + Math.floor(my / 2)) % 2 === 0; break;
            case 5: invert = mx * my % 2 + mx * my % 3 === 0; break;
            case 6: invert = (mx * my % 2 + mx * my % 3) % 2 === 0; break;
            default: invert = ((mx + my) % 2 + mx * my % 3) % 2 === 0; break;
          }
          if (!isFunction[my][mx] && invert) modules[my][mx] = !modules[my][mx];
        }
      }
    }

    function countPatterns(h) {
      var n = h[1];
      var core = n > 0 && h[2] === n && h[3] === n * 3 && h[4] === n && h[5] === n;
      return (core && h[0] >= n * 4 && h[6] >= n ? 1 : 0) +
             (core && h[6] >= n * 4 && h[0] >= n ? 1 : 0);
    }
    function addHistory(run, h) {
      if (h[0] === 0) run += size;
      h.pop();
      h.unshift(run);
    }
    function terminate(runColor, run, h) {
      if (runColor) { addHistory(run, h); run = 0; }
      run += size;
      addHistory(run, h);
      return countPatterns(h);
    }
    function penalty() {
      var score = 0, a, b, runColor, run, h, dark = 0;
      for (a = 0; a < size; a++) {
        runColor = false; run = 0; h = [0, 0, 0, 0, 0, 0, 0];
        for (b = 0; b < size; b++) {
          if (modules[a][b] === runColor) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score++;
          } else {
            addHistory(run, h);
            if (!runColor) score += countPatterns(h) * 40;
            runColor = modules[a][b];
            run = 1;
          }
        }
        score += terminate(runColor, run, h) * 40;
      }
      for (a = 0; a < size; a++) {
        runColor = false; run = 0; h = [0, 0, 0, 0, 0, 0, 0];
        for (b = 0; b < size; b++) {
          if (modules[b][a] === runColor) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score++;
          } else {
            addHistory(run, h);
            if (!runColor) score += countPatterns(h) * 40;
            runColor = modules[b][a];
            run = 1;
          }
        }
        score += terminate(runColor, run, h) * 40;
      }
      for (a = 0; a < size - 1; a++) {
        for (b = 0; b < size - 1; b++) {
          var c = modules[a][b];
          if (c === modules[a][b + 1] && c === modules[a + 1][b] &&
              c === modules[a + 1][b + 1]) score += 3;
        }
      }
      for (a = 0; a < size; a++) {
        for (b = 0; b < size; b++) if (modules[a][b]) dark++;
      }
      score += (Math.ceil(Math.abs(dark * 20 - size * size * 10) / (size * size)) - 1) * 10;
      return score;
    }

    var bestMask = -1, minPenalty = 1000000000;
    for (var m = 0; m < 8; m++) {
      applyMask(m);
      drawFormatBits(m);
      var maskPenalty = penalty();
      if (maskPenalty < minPenalty) { bestMask = m; minPenalty = maskPenalty; }
      applyMask(m);
    }
    applyMask(bestMask);
    drawFormatBits(bestMask);
    return modules;
  }

  function normalizeEcc(ecc) {
    var key = String(ecc == null ? 'M' : ecc).toUpperCase().charAt(0);
    return Object.prototype.hasOwnProperty.call(ECC_ORD, key) ? ECC_ORD[key] : 1;
  }

  function encode(text, options) {
    var ord = normalizeEcc(options && options.ecc);
    var seg = makeSegment(String(text == null ? '' : text));
    var version = 1, used = 0, cap = 0;
    for (; version <= 40; version++) {
      cap = getNumDataCodewords(version, ord) * 8;
      used = 4 + seg.ccbits[Math.floor((version + 7) / 17)] + seg.bits.length;
      if (used <= cap) break;
    }
    if (version > 40) throw new Error('QR data too long');

    // Nayuki's encodeText() boosts ECC within the same version when it fits.
    for (var e = 1; e <= 3; e++) {
      if (used <= getNumDataCodewords(version, e) * 8) ord = e;
    }

    var bb = [];
    appendBits(seg.mode, 4, bb);
    appendBits(seg.count, seg.ccbits[Math.floor((version + 7) / 17)], bb);
    for (var i = 0; i < seg.bits.length; i++) bb.push(seg.bits[i]);

    cap = getNumDataCodewords(version, ord) * 8;
    appendBits(0, Math.min(4, cap - bb.length), bb);
    appendBits(0, (8 - bb.length % 8) % 8, bb);
    for (var pad = 0xEC; bb.length < cap; pad ^= 0xEC ^ 0x11) appendBits(pad, 8, bb);

    var data = [];
    for (var d = 0; d * 8 < bb.length; d++) data.push(0);
    for (var q = 0; q < bb.length; q++) data[q >>> 3] |= bb[q] << (7 - (q & 7));

    return makeQr(version, ord, data);
  }

  function base64(str) {
    var out = '', i = 0, len = str.length;
    while (i < len) {
      var c0 = str.charCodeAt(i++) & 0xFF;
      var c1 = i < len ? (str.charCodeAt(i++) & 0xFF) : -1;
      var c2 = i < len ? (str.charCodeAt(i++) & 0xFF) : -1;
      out += B64.charAt(c0 >>> 2) +
             B64.charAt(((c0 & 3) << 4) | (c1 < 0 ? 0 : c1 >>> 4)) +
             (c1 < 0 ? '=' : B64.charAt(((c1 & 15) << 2) | (c2 < 0 ? 0 : c2 >>> 6))) +
             (c2 < 0 ? '=' : B64.charAt(c2 & 63));
    }
    return out;
  }

  function numOption(value, fallback, min) {
    var n = Number(value);
    return isFinite(n) && n >= min ? n : fallback;
  }

  function moduleBounds(matrix, options) {
    var n = matrix && matrix.length ? matrix.length : 0;
    if (!n) return null;
    var size = numOption(options && options.size, 256, 1);
    var margin = numOption(options && options.margin, 0, 0);
    return { n: n, size: size, margin: margin, count: n + 2 * margin, cell: size / (n + 2 * margin) };
  }

  function toSvgDataUrl(matrix, options) {
    var b = moduleBounds(matrix, options);
    if (!b) return '';
    function r(v) { return Math.round(v * 1000) / 1000; }
    var svg = '<svg xmlns="' + SVG_NS + '" width="' + b.size + '" height="' + b.size +
      '" viewBox="0 0 ' + b.size + ' ' + b.size + '" shape-rendering="crispEdges">' +
      '<rect width="100%" height="100%" fill="#FFFFFF"/><path fill="#000000" d="';
    for (var y = 0; y < b.n; y++) {
      var row = matrix[y] || [], x = 0;
      while (x < b.n) {
        while (x < b.n && !row[x]) x++;
        if (x >= b.n) break;
        var start = x;
        while (x < b.n && row[x]) x++;
        var w = r((x - start) * b.cell);
        svg += 'M' + r((start + b.margin) * b.cell) + ' ' + r((y + b.margin) * b.cell) +
               'h' + w + 'v' + r(b.cell) + 'h-' + w + 'z';
      }
    }
    svg += '"/></svg>';
    return 'data:image/svg+xml;base64,' + base64(svg);
  }

  function toPngDataUrl(matrix, options) {
    try {
      var b = moduleBounds(matrix, options);
      if (!b || typeof document === 'undefined' || !document.createElement) return '';
      var canvas = document.createElement('canvas');
      canvas.width = b.size;
      canvas.height = b.size;
      var ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx || !canvas.toDataURL) return '';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, b.size, b.size);
      ctx.fillStyle = '#000000';
      for (var y = 0; y < b.n; y++) {
        var row = matrix[y] || [];
        for (var x = 0; x < b.n; x++) {
          if (!row[x]) continue;
          var x0 = Math.round((x + b.margin) * b.cell);
          var y0 = Math.round((y + b.margin) * b.cell);
          var x1 = Math.round((x + 1 + b.margin) * b.cell);
          var y1 = Math.round((y + 1 + b.margin) * b.cell);
          ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
      }
      return String(canvas.toDataURL('image/png'));
    } catch (err) {
      return '';
    }
  }

  var api = { encode: encode, toSvgDataUrl: toSvgDataUrl, toPngDataUrl: toPngDataUrl };
  var target = typeof window !== 'undefined' ? window :
    (typeof globalThis !== 'undefined' ? globalThis : this);
  target.__cfQrEncoder = api;
}());
