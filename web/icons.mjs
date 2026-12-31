// Offline library combining optional bundled hero portraits with explicit local overrides.
// The catalog, combat snapshots and raw recognition data never hold image data.
export const LocalIcons = (() => {
  const maxFiles = 20000,
    maxSize = 4 * 1024 * 1024,
    maxTotal = 96 * 1024 * 1024;
  const folders = {
    hero: ['portraits', 'hero', 'heroes', 'tft-champion', '棋子'],
    item: ['items', 'item', 'tft-item', '装备'],
    trait: ['traits', 'trait', 'groups', 'tft-trait', '羁绊'],
    augment: ['augments', 'augment', 'tft-augment', '强化'],
  };
  const normalize = (s) => String(s).normalize('NFC').toLowerCase().trim();
  const idOf = (kind, id) => kind + '/' + id;
  const value = (map, k, v) => {
    if (!k && k !== 0) return;
    const name = normalize(k);
    if (!map.has(name)) map.set(name, new Set());
    map.get(name).add(v);
  };
  function matcher(catalog) {
    const stable = new Map(),
      numeric = new Map(),
      originals = new Map(),
      loose = new Map(),
      keys = new Map();
    for (const [kind, rows] of Object.entries(catalog)) {
      for (const [id, i, label, stem, alias] of rows) {
        const key = idOf(kind, id);
        keys.set(key, { kind, id, label, stem, i });
        value(stable, id, key);
        if (i != null) value(numeric, idOf(kind, i), key);
        value(originals, stem, key);
        value(loose, label, key);
        if (alias) value(loose, alias, key);
      }
    }
    function lookup(path) {
      const parts = normalize(path).split(/[\\/]/);
      const name = parts.pop();
      if (
        !name ||
        !/\.(png|jpe?g|webp)$/.test(name) ||
        name.startsWith('.') ||
        parts.some((p) => !p || p.startsWith('_') || p.startsWith('.'))
      )
        return [];
      const stem = name.slice(0, name.lastIndexOf('.'));
      const group = Object.keys(folders).find((key) => folders[key].includes(parts.at(-1)));
      const filter = (set) => [...(set || [])].filter((k) => !group || keys.get(k).kind === group);
      // Match viewer filenames first. Two combat tags intentionally share
      // DA_CritQuintessence. A more specific override replaces only one tag.
      const precise = filter(stable.get(stem));
      if (precise.length === 1) return [{ key: precise[0], rank: 5 }];
      const index = group || (parts.length <= 1 ? 'hero' : null);
      if (index && /^\d+$/.test(stem)) {
        const list = filter(numeric.get(idOf(index, stem)));
        if (list.length === 1) return [{ key: list[0], rank: group ? 4 : 3 }];
      }
      const da = filter(originals.get(stem));
      if (da.length) return da.map((key) => ({ key, rank: 2 }));
      const aliases = filter(loose.get(stem));
      return aliases.length === 1 ? [{ key: aliases[0], rank: 1 }] : [];
    }
    return { lookup, keys };
  }

  // Find local images in an ordinary ZIP without extracting files to disk.
  // Inspect only the central directory, then inflate bounded matched entries.
  async function zipEntries(file) {
    const fail = () => {
      throw Error('无法读取这个压缩包。请解压后直接选取素材文件夹。');
    };
    const end = file.size;
    if (end < 22 || end > 512 * 1024 * 1024) fail();
    const tail = new DataView(await file.slice(Math.max(0, end - 65557)).arrayBuffer());
    let at = tail.byteLength - 22;
    while (
      at >= 0 &&
      (tail.getUint32(at, true) !== 0x06054b50 || at + 22 + tail.getUint16(at + 20, true) !== tail.byteLength)
    )
      at--;
    if (at < 0 || tail.getUint32(at + 4, true) !== 0) fail();
    const count = tail.getUint16(at + 10, true),
      length = tail.getUint32(at + 12, true),
      start = tail.getUint32(at + 16, true);
    if (
      count > maxFiles ||
      length > 16 * 1024 * 1024 ||
      start + length > end - tail.byteLength + at ||
      tail.getUint16(at + 8, true) !== count
    )
      fail();
    const dir = new DataView(await file.slice(start, start + length).arrayBuffer()),
      entries = [];
    const decoder = new TextDecoder('utf-8');
    let offset = 0;
    for (let n = 0; n < count; n++) {
      if (offset + 46 > length || dir.getUint32(offset, true) !== 0x02014b50) fail();
      const word = (i) => dir.getUint16(offset + i, true),
        long = (i) => dir.getUint32(offset + i, true);
      const flags = word(8),
        method = word(10),
        packed = long(20),
        size = long(24),
        nameLen = word(28),
        pos = long(42);
      const next = offset + 46 + nameLen + word(30) + word(32);
      if (next > length) fail();
      const name = decoder.decode(new Uint8Array(dir.buffer, offset + 46, nameLen));
      offset = next;
      if (name.endsWith('/')) continue;
      entries.push({
        name,
        size,
        async read() {
          if (
            flags & 1 ||
            ![0, 8].includes(method) ||
            size > maxSize ||
            packed > maxSize + 65536 ||
            pos + 30 > start
          )
            fail();
          const head = new DataView(await file.slice(pos, pos + 30).arrayBuffer());
          if (head.getUint32(0, true) !== 0x04034b50 || head.getUint16(8, true) !== method) fail();
          const data = pos + 30 + head.getUint16(26, true) + head.getUint16(28, true);
          if (data + packed > start) fail();
          const blob = file.slice(data, data + packed);
          if (method === 0) {
            if (packed !== size) fail();
            return blob;
          }
          if (typeof DecompressionStream === 'undefined') fail();
          const reader = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
          const parts = [];
          let bytes = 0;
          try {
            for (;;) {
              const part = await reader.read();
              if (part.done) break;
              bytes += part.value.byteLength;
              if (bytes > size) fail();
              parts.push(part.value);
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
          if (bytes !== size) fail();
          return new Blob(parts);
        },
      });
    }
    return entries;
  }

  async function image(blob) {
    if (!blob?.size || blob.size > maxSize) throw Error('图片大小超限');
    const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
    const str = String.fromCharCode(...bytes);
    let type;
    if (str.startsWith('\x89PNG\r\n\x1a\n')) type = 'image/png';
    if (str.startsWith('\xff\xd8\xff')) type = 'image/jpeg';
    if (str.startsWith('RIFF') && str.slice(8, 12) === 'WEBP') type = 'image/webp';
    if (!type) throw Error('图片格式不支持');
    if (type === 'image/png' && bytes.length >= 24) {
      const view = new DataView(bytes.buffer);
      if (view.getUint32(16) > 4096 || view.getUint32(20) > 4096) throw Error('图片尺寸过大');
    }
    const bitmap = await createImageBitmap(blob.slice(0, blob.size, type));
    try {
      const { width: w, height: h } = bitmap,
        s = Math.min(w, h);
      if (!s || w > 4096 || h > 4096) throw Error('图片尺寸不符');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 96;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, (w - s) / 2, (h - s) / 2, s, s, 0, 0, 96, 96);
      // Only re-encoded, local raster data can enter HTML or SVG.
      const uri = canvas.toDataURL('image/webp', 0.94);
      if (!/^data:image\/(webp|png);base64,[a-zA-Z0-9+/=]+$/.test(uri)) throw Error('图片编码失败');
      return { canvas, uri };
    } finally {
      bitmap.close();
    }
  }

  function create(catalog, decode = image) {
    const { keys, lookup } = matcher(catalog),
      entries = new Map(),
      defaults = new Map();
    const get = (key) => entries.get(key) || defaults.get(key);
    const counts = () =>
      Object.fromEntries(
        Object.keys(catalog).map((kind) => [
          kind,
          catalog[kind].filter(([id]) => {
            const key = idOf(kind, id);
            return entries.has(key) || defaults.has(key);
          }).length,
        ])
      );
    const total = () => {
      let n = entries.size;
      for (const key of defaults.keys()) if (!entries.has(key)) n++;
      return n;
    };
    async function decodeBundledCanvas(uri) {
      if (typeof Image === 'undefined' || typeof document === 'undefined') return null;
      const img = new Image();
      img.decoding = 'async';
      img.src = uri;
      try {
        await img.decode();
      } catch {
        return null;
      }
      const w = img.naturalWidth || img.width,
        h = img.naturalHeight || img.height,
        s = Math.min(w, h);
      if (!s) return null;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 96;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (w - s) / 2, (h - s) / 2, s, s, 0, 0, 96, 96);
      return canvas;
    }
    function loadBundled(pairs, onReady = () => {}, { decode: decodeCanvas = true } = {}) {
      const valid = [];
      for (const pair of pairs || []) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const [id, uri] = pair;
        const key = idOf('hero', id);
        if (
          !keys.has(key) ||
          typeof uri !== 'string' ||
          !/^data:image\/(png|webp|jpeg);base64,[a-zA-Z0-9+/=]+$/.test(uri)
        )
          continue;
        defaults.set(key, { uri, canvas: null });
        valid.push([key, uri]);
      }
      if (!valid.length || !decodeCanvas) {
        if (valid.length) onReady();
        return Promise.resolve(valid.length);
      }
      return Promise.all(
        valid.map(async ([key, uri]) => {
          const canvas = await decodeBundledCanvas(uri);
          if (canvas && defaults.get(key)?.uri === uri) defaults.set(key, { uri, canvas });
        })
      ).then(() => {
        onReady();
        return valid.length;
      });
    }
    async function add(files, onProgress = () => {}) {
      const input = Array.from(files);
      if (input.length > maxFiles) throw Error('文件太多，请只选素材文件夹。');
      const list = [];
      for (const f of input) {
        // Do not open unrelated archives nested inside a chosen project tree.
        if (input.length === 1 && /\.zip$/i.test(f.name)) list.push(...(await zipEntries(f)));
        else list.push({ name: f.webkitRelativePath || f.name, size: f.size, read: () => f });
      }
      const candidates = [],
        selected = new Map();
      let bytes = 0,
        invalid = 0,
        matched = 0;
      for (const f of list) {
        const matches = lookup(f.name);
        if (!matches.length) continue;
        matched++;
        if (!f.size || f.size > maxSize) {
          invalid++;
          continue;
        }
        bytes += f.size;
        if (bytes > maxTotal || candidates.length >= 1500)
          throw Error('图片太多，请分批选择素材，每批最多 96 MB。');
        candidates.push({ f, matches });
      }
      // Stable priority independent of FileList/ZIP order. On a corrupt override
      // a lower-ranked working file can still supply the missing icon.
      candidates.sort(
        (a, b) => b.matches[0].rank - a.matches[0].rank || a.f.name.localeCompare(b.f.name, 'en')
      );
      for (const [i, { f, matches }] of candidates.entries()) {
        const need = matches.filter(({ key }) => !selected.has(key));
        if (need.length) {
          try {
            const icon = await decode(await f.read());
            for (const { key } of need) selected.set(key, icon);
          } catch {
            invalid++;
          }
        }
        onProgress(i + 1, candidates.length);
      }
      for (const [key, icon] of selected) entries.set(key, icon);
      return { loaded: selected.size, invalid, matched, ignored: list.length - matched };
    }
    // Cache by canvas identity, so replacing or clearing an icon immediately
    // stops using the old template. No data URLs enter a numerical record.
    const descriptors = new WeakMap();
    function features(vision) {
      const gear = [],
        score = [];
      for (const [kind, target, fraction] of [
        ['item', gear, 0.8],
        ['hero', score, 0.68],
      ]) {
        for (const [id] of catalog[kind] ?? []) {
          const canvas = get(idOf(kind, id))?.canvas;
          if (!canvas?.getContext) continue;
          let key = descriptors.get(canvas);
          if (key === undefined) {
            const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
            key = vision.iconKey(pixels, fraction);
            descriptors.set(canvas, key);
          }
          if (key) target.push({ id, key });
        }
      }
      return { gear, score };
    }
    return {
      features,
      add,
      loadBundled,
      counts,
      total,
      get,
      keys,
      entries,
      defaults,
      lookup,
      clear: () => entries.clear(),
      uri: (kind, id) => get(idOf(kind, id))?.uri,
      canvas: (kind, id) => get(idOf(kind, id))?.canvas,
    };
  }
  return { matcher, create, image, zipEntries };
})();
