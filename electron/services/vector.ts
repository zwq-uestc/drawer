const LOCAL_DIM = 256;

function fnv1a(str: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Extracts mixed CJK (unigrams + bigrams) and Latin/numeric tokens + char trigrams
 * so local semantic matching works well for both Chinese and English work files.
 */
export function tokenizeForVector(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[\r\n\t/\\_\-.:,;!?()[\]{}"'`~@#$%^&*+=|<>]+/g, ' ')
    .trim();
  if (!cleaned) return [];

  const tokens: string[] = [];

  // Latin / digit words
  const latinMatches = cleaned.match(/[a-z0-9]{2,}/g);
  if (latinMatches) {
    for (const w of latinMatches) {
      tokens.push(w);
      if (w.length >= 4 && w.length <= 24) {
        for (let i = 0; i <= w.length - 3; i++) {
          tokens.push(`#${w.slice(i, i + 3)}`);
        }
      }
    }
  }

  // CJK sequences -> unigrams + bigrams
  const cjkMatches = cleaned.match(/[\u4e00-\u9fff]+/g);
  if (cjkMatches) {
    for (const seq of cjkMatches) {
      for (let i = 0; i < seq.length; i++) {
        tokens.push(seq[i]);
        if (i + 1 < seq.length) {
          tokens.push(seq.slice(i, i + 2));
          // Give CJK bigrams extra weight as they carry semantic meaning
          tokens.push(seq.slice(i, i + 2));
        }
        if (i + 2 < seq.length) {
          tokens.push(seq.slice(i, i + 3));
        }
      }
    }
  }

  return tokens;
}

export function computeLocalEmbedding(text: string): Float32Array {
  const vec = new Float32Array(LOCAL_DIM);
  const tokens = tokenizeForVector(text.slice(0, 8000));
  if (tokens.length === 0) return vec;

  const counts = new Map<string, number>();
  for (const t of tokens) {
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }

  for (const [token, count] of counts) {
    const weight = 1 + Math.log(count);
    const h1 = fnv1a(token);
    const h2 = fnv1a(`s:${token}`);
    const idx1 = h1 % LOCAL_DIM;
    const sign1 = (h2 & 1) === 0 ? 1 : -1;
    vec[idx1] += sign1 * weight;

    // Second projection to reduce collisions
    const idx2 = (h2 >>> 1) % LOCAL_DIM;
    const sign2 = (h1 & 1) === 0 ? 1 : -1;
    vec[idx2] += sign2 * weight * 0.5;
  }

  return normalizeVector(vec);
}

export function normalizeVector(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 1e-8) {
    for (let i = 0; i < vec.length; i++) {
      vec[i] /= norm;
    }
  }
  return vec;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  return dot;
}

export function float32ToBuffer(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

export function bufferToFloat32(buf: Uint8Array | Buffer): Float32Array {
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(ab);
}

export function buildFtsTokens(text: string): string {
  // Append CJK bigrams so SQLite FTS5 unicode61 tokenizer can match Chinese substrings reliably
  const cjk = text.match(/[\u4e00-\u9fff]{2,}/g);
  if (!cjk) return text;
  const extra: string[] = [];
  for (const seg of cjk) {
    for (let i = 0; i < seg.length - 1; i++) {
      extra.push(seg.slice(i, i + 2));
    }
  }
  return `${text} ${extra.slice(0, 600).join(' ')}`;
}
