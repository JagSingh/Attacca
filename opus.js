// Rewraps an Ogg Opus file as WebM, the Opus container Safari's ManagedMediaSource accepts.
// The Opus packets are copied unchanged: no decoding, no re-encoding.
'use strict';

// ------------------------------------------------------------------ Ogg reader

// Returns the packets of the first logical stream, and the granule position (sample count at
// 48 kHz, including pre-skip) of its last page.
function readOgg(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const packets = [];
  let serial = null, parts = [], granule = -1, pos = 0;

  while (pos + 27 <= bytes.length) {
    if (v.getUint32(pos) !== 0x4f676753) throw new Error('the file is not a valid Ogg file.');   // "OggS"
    const count = bytes[pos + 26];
    const lacing = bytes.subarray(pos + 27, pos + 27 + count);
    let at = pos + 27 + count;
    const end = at + lacing.reduce((a, b) => a + b, 0);
    if (end > bytes.length) break;                                       // truncated last page

    const s = v.getUint32(pos + 14, true);
    serial ??= s;
    if (s === serial) {
      for (const len of lacing) {                                        // 255 means "continues"
        parts.push(bytes.subarray(at, at + len));
        at += len;
        if (len < 255) { packets.push(join(parts)); parts = []; }
      }
      const g = v.getBigInt64(pos + 6, true);                            // -1: no packet ends here
      if (g >= 0n) granule = Number(g);
    }
    pos = end;
  }
  return { packets, granule };
}

// Samples (at 48 kHz) in one Opus packet, from its TOC byte (RFC 6716, section 3.1).
function packetSamples(p) {
  const config = p[0] >> 3, code = p[0] & 3;
  const size = config < 12 ? [480, 960, 1920, 2880][config & 3]       // SILK: 10-60 ms
    : config < 16 ? [480, 960][config & 1]                               // hybrid: 10, 20 ms
    : [120, 240, 480, 960][config & 3];                                  // CELT: 2.5-20 ms
  const frames = code === 0 ? 1 : code < 3 ? 2 : p[1] & 0x3f;
  return size * frames;
}

// ------------------------------------------------------------------ WebM writer

// One WebM tick is 10 us. Every Opus frame size is a multiple of 2.5 ms (120 samples), so packet
// times are exact: samples * 25 / 12 ticks.
const TICK_NS = 10000;
const ticks = samples => samples * 25 / 12;
const ns = samples => Math.round(samples * 1e9 / 48000);

function join(arrays) {
  if (arrays.length === 1) return arrays[0];
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) { out.set(a, at); at += a.length; }
  return out;
}

// Big-endian bytes of a non-negative integer, at least one byte.
function uintBytes(n) {
  const out = [];
  do { out.unshift(n % 256); n = Math.floor(n / 256); } while (n > 0);
  return out;
}

// EBML variable-length size: the shortest form that fits.
function size(n) {
  let len = 1;
  while (n >= 2 ** (7 * len) - 1) len++;
  const b = uintBytes(n);
  while (b.length < len) b.unshift(0);
  b[0] |= 0x80 >> (len - 1);
  return new Uint8Array(b);
}

// Elements are built as a tree of byte arrays (packet data is referenced, not copied) and
// written out once, into a single buffer of the final size.
const node = parts => ({ parts, size: parts.reduce((n, p) => n + (p.parts ? p.size : p.length), 0) });
const element = (id, ...body) => {
  const data = node(body);
  return node([new Uint8Array(uintBytes(id)), size(data.size), data]);
};
function serialize(root) {
  const out = new Uint8Array(root.size);
  let at = 0;
  const put = p => {
    if (p.parts) { p.parts.forEach(put); return; }
    out.set(p, at);
    at += p.length;
  };
  put(root);
  return out;
}
const uint = (id, n) => element(id, new Uint8Array(uintBytes(n)));
const text = (id, s) => element(id, new TextEncoder().encode(s));
const float = (id, x) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x); return element(id, b); };
const signed = (id, n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(n)); return element(id, b); };

// A SimpleBlock on track 1, or a plain Block (inside a BlockGroup) when flags is 0.
const block = (time, data, flags) => node([new Uint8Array([0x81, (time >> 8) & 0xff, time & 0xff, flags]), data]);

// ------------------------------------------------------------------ Ogg Opus -> WebM

// Returns { webm, seconds }. seconds is the track's real length, without pre-skip and end padding.
// Throws if the file is not Ogg Opus (an Ogg Vorbis file, for example).
function opusToWebm(bytes) {
  const { packets, granule } = readOgg(bytes);
  const head = packets[0];
  if (!head || new TextDecoder().decode(head.subarray(0, 8)) !== 'OpusHead') throw new Error('the file is not Opus.');
  const channels = head[9];
  const preskip = head[10] | (head[11] << 8);
  const audio = packets.slice(2).filter(p => p.length);                // after OpusHead, OpusTags

  // Encoder padding after the last real sample, from the final granule position.
  const total = audio.reduce((n, p) => n + packetSamples(p), 0);
  const last = audio.length ? packetSamples(audio.at(-1)) : 0;
  const padding = granule < 0 ? 0 : Math.min(Math.max(total - granule, 0), last);

  // Clusters: a block's time is a signed 16-bit offset from its cluster's time.
  const clusters = [];
  let blocks = [], start = 0, samples = 0;
  const flush = () => { if (blocks.length) clusters.push(element(0x1f43b675, uint(0xe7, start), ...blocks)); blocks = []; };
  audio.forEach((p, i) => {
    const t = ticks(samples);
    if (!blocks.length || t - start > 32767) { flush(); start = t; }
    const isLast = i === audio.length - 1;
    blocks.push(isLast && padding
      ? element(0xa0, element(0xa1, block(t - start, p, 0)), signed(0x75a2, ns(padding)))   // BlockGroup + DiscardPadding
      : element(0xa3, block(t - start, p, 0x80)));                                            // SimpleBlock, keyframe
    samples += packetSamples(p);
  });
  flush();

  const ebml = element(0x1a45dfa3,
    uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8),
    text(0x4282, 'webm'), uint(0x4287, 4), uint(0x4285, 2));
  const info = element(0x1549a966, uint(0x2ad7b1, TICK_NS), text(0x4d80, 'Attacca'), text(0x5741, 'Attacca'));
  const tracks = element(0x1654ae6b, element(0xae,
    uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 2), text(0x86, 'A_OPUS'),
    element(0x63a2, head),                                                // CodecPrivate: OpusHead
    uint(0x56aa, ns(preskip)),                                            // CodecDelay
    uint(0x56bb, 80000000),                                               // SeekPreRoll: 80 ms
    element(0xe1, float(0xb5, 48000), uint(0x9f, channels))));

  const webm = serialize(node([ebml, element(0x18538067, info, tracks, ...clusters)]));
  const real = granule < 0 ? total - preskip : granule - preskip;
  return { webm, seconds: Math.max(real, 0) / 48000 };
}
