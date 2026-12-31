// Standalone page. The only file reads are from explicit drops and selections.
(() => {
  const el = (id) => document.getElementById(id);
  const names = new Map(IconCatalog.hero.map(([id, , label]) => [id, label]));
  const library = LocalIcons.create(IconCatalog);
  const bundledReady =
    typeof bundledPortraits !== 'undefined' && Array.isArray(bundledPortraits)
      ? library.loadBundled(bundledPortraits, () => {
          if (trace) refreshDisplay();
        })
      : Promise.resolve();
  const icons = IconPicker.attach(library, () => {
    if (!trace) return;
    el('faces').checked = true;
    refreshDisplay();
  });
  const gearIds = new Set(gridCatalog.items);
  const reader = GridVideo.create({
    Vision,
    RoundGrid,
    RoundData,
    openingColors,
    heroes: names,
    items: gearIds,
  });
  const context = el('board').getContext('2d', { alpha: false, willReadFrequently: true });
  const stamp = GridAnimation.stamp;
  let source = null,
    animation = null,
    trace = null,
    index = 0;
  let job = null,
    handle = null,
    elapsed = 0,
    lastIndex = -1,
    resultURL = null;
  let pendingPhoto = null,
    display = null;
  const portraits = () => (el('faces').checked ? display?.photos : null);
  function openIcons(files) {
    if (job) return;
    pause();
    icons.open(files);
  }
  el('art-open').onclick = el('art-bind').onclick = () => openIcons();
  function editInstance(instance, change) {
    source.edits ??= [];
    const edits = (source.edits[index] ??= new Map());
    if (change) edits.set(instance, { ...edits.get(instance), ...change });
    else edits.delete(instance);
    el('faces').checked = true;
    refreshDisplay();
  }
  // Review is a second view over the measurements. Keep the raw trace
  // immutable and rebuild the short per-video timeline in chronological order.
  function relabel() {
    if (!source?.openings) return;
    const memory = [],
      gear = library.features(Vision).gear;
    source.points = [];
    source.openings.forEach((first, i) => {
      if (!first) return;
      const points = RoundGrid.labelFirst(first, Vision, openingColors, names, gearIds, {
        memory,
        gear,
        edits: source.edits?.[i],
      });
      source.points[i] = points;
      RoundGrid.rememberOpening(memory, first.time, points);
    });
  }
  const gearNames = new Map(IconCatalog.item.map(([id, , label]) => [id, label]));
  function setGear(instance, slot, id) {
    const items = (source.edits?.[index]?.get(instance)?.items ?? []).slice();
    items[slot] = id;
    editInstance(instance, { items });
  }
  function renderChoices() {
    const host = el('opening-cards'),
      points = source?.points?.[index];
    el('opening-review').hidden = !points;
    el('opening-gaps')?.remove();
    host.replaceChildren();
    if (!points) return;
    const pending = points.filter((p) => !p.hero || p.items.filter(Boolean).length < p.slots);
    const gaps = source.openings[index].gaps;
    el('opening-count').textContent = gaps?.length
      ? '疑似漏检'
      : pending.length
        ? pending.length + ' 枚待核对'
        : '已填齐';
    if (gaps?.length) {
      const hint = document.createElement('p');
      const cells = gaps.map((p) => (p.side === 'board' ? '我方 ' : '对方 ') + p.at);
      hint.textContent = '战前还看见' + cells.join('、') + '。首帧未读到，轨迹没有自动补入。';
      hint.id = 'opening-gaps';
      host.before(hint);
    }
    const nodes = points.map((p, i) => {
      const instance = i + 1;
      const card = document.createElement('section');
      const head = document.createElement('button');
      card.className = 'opening-card';
      head.type = 'button';
      head.className = 'opening-member';
      const label = names.get(p.hero) || '待定';
      head.textContent =
        instance +
        ' · ' +
        (p.side === 'board' ? '我方 ' : '对方 ') +
        (p.at || '格子待定') +
        ' · ' +
        p.star +
        ' 星 · ' +
        label +
        '  ›';
      head.onclick = () => chooseHero({ ...p, instance, label });
      const choices = document.createElement('div');
      choices.innerHTML = OpeningChoices.cards(p, i, library);
      card.append(head, choices);
      for (let slot = 0; slot < p.slots; slot++) {
        const select = document.createElement('select');
        select.setAttribute('aria-label', instance + ' 号 · 装备 ' + (slot + 1));
        select.add(new Option('装备 ' + (slot + 1) + ' · 待定', ''));
        for (const [id, name] of gearNames) select.add(new Option(name, id));
        select.value = p.items[slot] || '';
        select.onchange = () => setGear(instance, slot, +select.value || null);
        card.append(select);
      }
      return card;
    });
    host.replaceChildren(...nodes);
  }
  el('opening-cards').onclick = (event) => {
    const target = event.target.closest('.opening-pick');
    if (!target || job) return;
    const [i, slot, id] = target.dataset.value.split('/').map(Number);
    pause();
    if (slot < 0) editInstance(i + 1, { hero: id, photo: null });
    else setGear(i + 1, slot, id);
    el('opening-cards')
      .querySelector('[data-value="' + target.dataset.value + '"]')
      ?.focus({ preventScroll: true });
  };
  el('opening-review').ontoggle = () => {
    if (el('opening-review').open && !el('opening-review').hidden) pause();
  };
  function extractOptions(video, signal, openings, i) {
    return {
      signal,
      progress,
      readOpening: video.readOpening,
      gear: library.features(Vision).gear,
      onPoints: (first) => {
        openings[i] = first;
      },
    };
  }
  function chooseHero(p) {
    pause();
    const id = p.instance;
    const dialog = el('cast'),
      input = el('cast-filter');
    el('cast-title').textContent =
      '校对 ' + (p.side === 'board' ? '我方' : '对方') + ' ' + id + ' 号 · ' + p.label;
    const current = display.roster.find((r) => r.instance === id)?.hero;
    el('cast-current').textContent = '选择后更新这一枚棋子的整段动图。保存逐帧数据时保留原始识别。';
    function select(edit) {
      dialog.close();
      editInstance(id, edit);
    }
    const render = () => {
      const f = input.value.toLowerCase().trim(),
        options = [];
      for (const [hero, i, name, , en] of IconCatalog.hero) {
        if (f && ![name, en, String(hero)].some((s) => s.toLowerCase().includes(f))) continue;
        const b = document.createElement('button'),
          pic = document.createElement('span'),
          label = document.createElement('b');
        b.type = 'button';
        b.className = 'art-cell';
        b.dataset.hero = hero;
        b.setAttribute('aria-pressed', hero === current);
        const uri = library.uri('hero', hero);
        if (uri) {
          const img = new Image();
          img.alt = '';
          img.src = uri;
          pic.append(img);
        } else pic.textContent = i;
        label.textContent = name;
        b.append(pic, label);
        b.title = name + ' · ' + hero;
        b.onclick = () => select({ hero, photo: null });
        options.push(b);
      }
      el('cast-options').replaceChildren(...(options.length ? options : ['没有找到该棋子']));
      el('cast-options').scrollTop = 0;
    };
    input.value = '';
    input.oninput = render;
    el('cast-close').onclick = () => dialog.close();
    dialog.onclose = () => {
      if (dialog.open) return;
      el('cast-options').replaceChildren();
      input.oninput = el('cast-reset').onclick = el('cast-unknown').onclick = null;
    };
    el('cast-reset').onclick = () => select(null);
    el('cast-unknown').onclick = () => select({ hero: null, photo: null });
    render();
    dialog.showModal();
    input.focus();
  }

  // Seek silently and free the decoder and its Blob when switching recordings.
  function ready(video, event, signal) {
    return new Promise((resolve, reject) => {
      const finish = (error) => {
        clearTimeout(timeout);
        video.removeEventListener(event, ok);
        video.removeEventListener('error', bad);
        signal.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve();
      };
      const ok = () => finish(),
        abort = () => finish(signal.reason);
      const bad = () => finish(Error('浏览器无法读取这个视频。请尝试使用 H.264 编码的横屏 MP4 或 WebM。'));
      const timeout = setTimeout(bad, 20000);
      video.addEventListener(event, ok);
      video.addEventListener('error', bad);
      signal.addEventListener('abort', abort);
      if (signal.aborted) abort();
    });
  }
  async function decode(file, signal) {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    const close = () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
    try {
      video.preload = 'auto';
      video.muted = true;
      video.playsInline = true;
      video.src = url;
      await ready(video, 'loadeddata', signal);
      // Some MP4s start at a positive PTS even when seekable.start(0)
      // reports zero. This is a new, paused local player.
      const firstMs = Math.ceil(video.currentTime * 1000);
      const { videoWidth: w, videoHeight: h, duration } = video;
      if (!w || !h || !Number.isFinite(duration))
        throw Error('未能获取视频时长，请选取能正常拖动进度条的本地文件。');
      if (h / w > 1.25) throw Error('需要横屏棋盘画面。请先裁掉竖屏录像中棋盘上下的多余区域。');
      const canvas = document.createElement('canvas');
      canvas.width = 1440;
      canvas.height = 2 * Math.round((720 * h) / w);
      const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
      const draw = async (t) => {
        signal.throwIfAborted();
        const seconds = t / 1000;
        if (video.seeking || Math.abs(video.currentTime - seconds) > 0.0005 || video.readyState < 2) {
          const seek = ready(video, 'seeked', signal);
          video.currentTime = seconds;
          await seek;
        }
        signal.throwIfAborted();
        if (Math.abs(video.currentTime - seconds) > 0.002)
          throw Error('这段录像无法定位到所需的时间。请将它另存成可定位的 MP4 再试。');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      };
      const thumb = async (t, boxes) => {
        await draw(t);
        return boxes.map((box) => GridPortraits.crop(canvas, box));
      };
      const read = async (t, hints = []) => {
        await draw(t);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const frame = Vision.analyze(pixels, t);
        if (hints.length) {
          frame.fills = hints.map((h) => Vision.trackedFill(pixels, h));
          frame.manaFills = hints.map((h) => Vision.manaFill(pixels, h));
        }
        return frame;
      };
      const readOpening = async (t) => {
        if (t < firstMs) return null;
        await draw(t);
        if (!Vision.atOrBefore(video, t)) return null;
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
        return Vision.analyze(pixels, t, { labels: true, openingOnly: true });
      };
      return { duration: Math.floor(duration * 1000), firstMs, read, readOpening, thumb, close };
    } catch (error) {
      close();
      throw error;
    }
  }
  async function collectPhotos(data, video, signal) {
    progress('提取棋子头像');
    try {
      return await GridPortraits.collect(data, video.thumb, signal);
    } catch (error) {
      signal.throwIfAborted();
      // Some codecs cannot jump back to the start. Do not discard a round
      // whose numeric readings were successfully extracted.
      return new Map();
    }
  }

  function progress(text, n, total) {
    el('progress-title').textContent = text;
    const bar = el('progress');
    if (!total) {
      bar.removeAttribute('value');
      el('percent').textContent = '正在本机处理…';
    } else {
      bar.max = total;
      bar.value = n;
      el('percent').textContent = Math.floor((n * 100) / total) + '%  ·  ' + n + ' / ' + total;
    }
  }
  function report(message) {
    el('error').textContent = message;
    el('error').hidden = !message;
  }
  async function run(title, fn) {
    if (job) return;
    pause();
    report('');
    job = new AbortController();
    el('busy').hidden = false;
    el('studio').inert = el('home').inert = true;
    progress(title);
    try {
      await fn(job.signal);
    } catch (error) {
      if (error.name !== 'AbortError') report(error.message || '读取失败，请换一个文件。');
    } finally {
      el('busy').hidden = true;
      el('studio').inert = el('home').inert = false;
      job = null;
    }
  }
  function clearResult() {
    if (resultURL) URL.revokeObjectURL(resultURL);
    resultURL = null;
    el('again').removeAttribute('href');
    el('done').hidden = true;
  }
  function release() {
    pause();
    clearResult();
    pendingPhoto = null;
    source = trace = animation = display = null;
    el('studio').hidden = true;
    el('home').hidden = false;
    el('source').textContent = '';
    el('units').replaceChildren();
    el('opening-cards').replaceChildren();
    el('opening-review').open = false;
    context.clearRect(0, 0, context.canvas.width, context.canvas.height);
    el('segment').replaceChildren();
    report('');
  }
  function showPieces(snapshot) {
    el('original').textContent = '原片 ' + stamp(trace.start_ms + snapshot.observed, 2);
    const nodes = [...snapshot.pieces, ...snapshot.gaps].map((p) => {
      const row = document.createElement('div');
      row.className = 'unit ' + p.side;
      const address = (cell) => {
        const tile = GridVideo.tiles[cell];
        return (tile.side === 'board' ? '我' : '敌') + tile.at;
      };
      const at = p.cell === null ? '移动' : address(p.cell);
      const photo = document.createElement('button');
      const picture = portraits()?.get(p.instance);
      photo.className = 'avatar';
      photo.type = 'button';
      photo.disabled = p.instance === null;
      photo.title = photo.disabled
        ? '身份待核对'
        : (picture ? display.sources.get(p.instance) + ' · 更换' : '添加') +
          ' ' +
          p.instance +
          ' 号棋子的头像';
      photo.setAttribute('aria-label', photo.title);
      if (picture) {
        const icon = document.createElement('canvas');
        icon.width = icon.height = 64;
        icon.getContext('2d').drawImage(picture, 0, 0, 64, 64);
        photo.append(icon);
      } else photo.textContent = p.instance ?? '?';
      photo.onpointerdown = pause;
      photo.onclick = () => {
        pause();
        pendingPhoto = { source, index, instance: p.instance };
        el('portrait').click();
      };
      row.append(photo);
      const pct = (value) => (value == null ? '—' : value.toFixed(1) + '%');
      const status = p.hp === null && p.state === 'occlusion' ? '遮挡' : pct(p.hp);
      const values = [
        p.named ? p.label : p.label + (p.side === 'board' ? ' · 我' : ' · 敌'),
        at,
        status,
        pct(p.mana),
      ];
      values.forEach((value, j) => {
        const editable = j === 0 && p.instance != null;
        const span = document.createElement(editable ? 'button' : 'span');
        if (editable) {
          span.className = 'cast-name';
          span.type = 'button';
          span.title = '校对 ' + p.instance + ' 号棋子 · ' + value;
          span.onpointerdown = pause;
          span.onclick = () => chooseHero(p);
        }
        span.textContent = value;
        row.append(span);
      });
      row.title =
        p.cell === null
          ? address(p.from) + ' → ' + address(p.to) + '，中间位置未知'
          : (p.side === 'board' ? '我方' : '对方') +
            '棋子，位于' +
            at +
            (p.uncertain ? '，位置或身份待核对' : '');
      return row;
    });
    el('units').replaceChildren(...nodes);
    if (!nodes.length) el('units').textContent = '暂时没有可定位的棋子';
  }
  function paint(ms) {
    const snap = animation.at(ms, el('smooth').checked);
    elapsed = snap.ms;
    GridPainter.draw(context, animation, snap, portraits());
    el('clock').textContent = stamp(elapsed, 2) + ' / ' + stamp(animation.duration, 2);
    el('seek').value = elapsed;
    el('seek').setAttribute('aria-valuetext', stamp(elapsed, 2));
    el('prev').disabled = elapsed === 0;
    el('next').disabled = elapsed >= animation.duration;
    if (snap.index !== lastIndex) {
      showPieces(snap);
      lastIndex = snap.index;
    }
  }
  function pause() {
    if (handle != null) clearTimeout(handle);
    handle = null;
    el('play-icon').setAttribute('href', '#start');
    el('play').setAttribute('aria-label', '播放');
  }
  function play() {
    if (!animation) return;
    if (handle != null) {
      pause();
      return;
    }
    if (elapsed >= animation.duration) paint(0);
    let previous = performance.now(),
      cursor = elapsed;
    el('play-icon').setAttribute('href', '#stop');
    el('play').setAttribute('aria-label', '暂停');
    // Some embedded viewers suppress animation-frame callbacks even when
    // visible. A monotonic clock avoids a frozen first frame and timer drift.
    const tick = () => {
      if (handle == null) return;
      const now = performance.now();
      cursor += Math.max(0, now - previous) * Number(el('speed').value);
      previous = now;
      paint(cursor);
      if (elapsed >= animation.duration) {
        pause();
        return;
      }
      handle = setTimeout(tick, 32);
    };
    handle = setTimeout(tick, 16);
  }
  function step(direction) {
    pause();
    const frames = animation.frames;
    const frame = direction < 0 ? frames.findLast((f) => f.ms < elapsed) : frames.find((f) => f.ms > elapsed);
    paint(frame?.ms ?? (direction < 0 ? 0 : animation.duration));
  }

  function presentation(data, i) {
    relabel();
    const roster = data.roster.map((row, n) => {
      const p = source.points?.[i]?.[n];
      return p ? { ...row, hero: p.hero, items: p.items } : row;
    });
    const view = GridPortraits.resolve(roster, library, source.photos?.[i], source.edits?.[i]);
    return [view, GridAnimation.prepare({ ...data, roster: view.roster }, names)];
  }
  function updateHint() {
    const hasMana = animation.frames.some((f) => f.ms > 0 && f.pieces.some((p) => p.mana != null));
    const sources = [...display.sources.values()];
    const labels = ['图标库', '录像截取', '手动换图']
      .map((s) => {
        const count = sources.filter((x) => x === s).length;
        return count ? s + ' ' + count : '';
      })
      .filter(Boolean);
    el('art-bind').textContent =
      (!el('faces').checked
        ? '头像已隐藏'
        : labels.length
          ? labels.join(' · ')
          : library.defaults?.size
            ? '正在加载内置头像…'
            : '导入棋子头像') + '  ›';
    el('hint').textContent =
      (animation.partial ? '仅显示可见片段。' : '') +
      (!hasMana ? '这份轨迹缺少战中蓝量。' : '') +
      '点棋子名校对，点头像单独换图。虚线边框表示待核对，横杠表示读数缺失。';
  }
  function refreshDisplay() {
    [display, animation] = presentation(trace, index);
    clearResult();
    updateHint();
    renderChoices();
    lastIndex = -1;
    paint(elapsed);
  }
  function show(data, i) {
    const [view, next] = presentation(data, i);
    pause();
    clearResult();
    display = view;
    animation = next;
    trace = data;
    index = i;
    el('home').hidden = true;
    el('studio').hidden = false;
    el('kind').textContent = source.kind;
    el('source').textContent = source.title;
    el('source').title = source.title;
    const multi = source.parts.length > 1;
    el('segment').hidden = el('segment-label').hidden = !multi;
    el('segment').replaceChildren(
      ...source.parts.map((p, k) => {
        const name = p.stage || '片段 ' + (k + 1);
        return new Option(name + '   ·   ' + stamp(p.start) + ' – ' + stamp(p.end), k, false, k === i);
      })
    );
    const range = stamp(data.start_ms, 2) + ' – ' + stamp(data.start_ms + animation.duration, 2);
    el('range').textContent = (animation.partial ? '可见片段' : '原片') + '  ' + range;
    el('samples').textContent = animation.frames.length + ' 帧';
    updateHint();
    renderChoices();
    el('seek').max = animation.duration;
    lastIndex = -1;
    paint(0);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) play();
  }
  function numeric(docs, kind, title) {
    const parts = docs.map((d) => ({ stage: d.stage, start: d.start_ms, end: d.start_ms + d.duration_ms }));
    source = { kind, title, parts, docs };
    show(docs[0], 0);
  }
  function demo() {
    release();
    numeric([reader.trace(roundExample, roundExample.result, true)], '数值示例', '2-1 对战回放');
  }
  function load(file, isDemo = false) {
    if (!file || job) return;
    release();
    run('正在打开文件', async (signal) => {
      if (/\.json$/i.test(file.name)) {
        if (file.size > 64 * 1024 * 1024) throw Error('轨迹文件过大，请先按回合导出再打开。');
        let input;
        try {
          input = JSON.parse(await file.text());
        } catch {
          throw Error('无法解析 JSON，请选择导出的实战数据。');
        }
        signal.throwIfAborted();
        numeric(GridAnimation.traces(input), '实战数据', file.name);
        return;
      }
      if (!file.type.startsWith('video/') && !/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.name))
        throw Error('请选择对局录像或实战数据 JSON。');
      const video = await decode(file, signal);
      try {
        const scan = await reader.scan(video.duration, video.read, { signal, progress, firstMs: video.firstMs });
        const parts = scan.segments;
        if (!parts.length)
          throw Error(
            '没有找到双方同时出现的连续血条。请检查录像是否包含横屏对战画面，或换一段更清晰的片段。'
          );
        const docs = [], openings = [],
          photos = [];
        for (let i = 0; i < parts.length; i++) {
          try {
            docs[i] = await reader.extract(scan, i, video.read, extractOptions(video, signal, openings, i));
          } catch (error) {
            if (error.name === 'AbortError' || i === parts.length - 1) throw error;
            continue;
          }
          photos[i] = await collectPhotos(docs[i], video, signal);
          source = {
            kind: isDemo ? '自制测试片' : '本地录像',
            title: file.name,
            parts,
            scan,
            docs,
            openings,
            file,
            photos,
          };
          show(docs[i], i);
          break;
        }
      } finally {
        video.close();
      }
    });
  }
  function selectRound() {
    const choice = Number(el('segment').value);
    el('segment').value = index;
    run('打开回合', async (signal) => {
      if (!source.docs[choice]) {
        const video = await decode(source.file, signal);
        try {
          const data = await reader.extract(source.scan, choice, video.read, extractOptions(video, signal, source.openings, choice));
          source.photos[choice] = await collectPhotos(data, video, signal);
          source.docs[choice] = data;
        } finally {
          video.close();
        }
      }
      show(source.docs[choice], choice);
    });
  }
  const filename = () => '网格回放-' + (animation.stage || '片段') + '-' + trace.start_ms;
  function exportGif() {
    run('准备生成 GIF', async (signal) => {
      await Promise.all([bundledReady, icons.ready]);
      signal.throwIfAborted();
      if (trace) refreshDisplay();
      clearResult();
      const canvas = document.createElement('canvas');
      canvas.width = GridAnimation.width;
      canvas.height = GridAnimation.height;
      const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
      const bytes = await GridGif.render(ctx, animation, GridPainter, {
        smooth: el('smooth').checked,
        progress,
        signal,
        portraits: portraits(),
      });
      resultURL = URL.createObjectURL(new Blob([bytes], { type: 'image/gif' }));
      const link = el('again');
      link.href = resultURL;
      link.download = filename() + '.gif';
      el('size').textContent = '已生成 · ' + (bytes.length / 1048576).toFixed(2) + ' MB';
      el('done').hidden = false;
      link.click();
    });
  }
  function saveTrace(data, suffix = '') {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename() + suffix + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  el('json').onclick = () => saveTrace(trace);
  el('reviewed-json').onclick = () => {
    const roster = trace.roster.map((row, i) => {
      const { hero, items } = source.points[index][i];
      return { ...row, hero, items };
    });
    saveTrace({ ...trace, roster }, '-校对');
  };
  el('file').onchange = (e) => {
    load(e.target.files[0]);
    e.target.value = '';
  };
  el('portrait').onchange = (e) => {
    const pick = pendingPhoto,
      file = e.target.files[0];
    pendingPhoto = null;
    e.target.value = '';
    if (!file || !pick || pick.source !== source || pick.index !== index) return;
    run('读取本地头像', async (signal) => {
      const canvas = await GridPortraits.fromFile(file);
      signal.throwIfAborted();
      editInstance(pick.instance, { photo: canvas });
    });
  };
  el('choose').onclick = el('replace').onclick = () => el('file').click();
  el('example').onclick = demo;
  el('remove').onclick = release;
  el('segment').onchange = selectRound;
  el('play').onclick = el('board').onclick = play;
  el('prev').onclick = () => step(-1);
  el('next').onclick = () => step(1);
  el('seek').oninput = (e) => {
    pause();
    paint(Number(e.target.value));
  };
  el('smooth').onchange = el('faces').onchange = () => {
    clearResult();
    updateHint();
    renderChoices();
    lastIndex = -1;
    paint(elapsed);
  };
  el('export').onclick = exportGif;
  el('cancel').onclick = () => job?.abort();
  document.addEventListener('keydown', (e) => {
    if (el('cast').open || icons.isOpen()) return;
    if (e.key === 'Escape') job?.abort();
    if (job || !animation || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input,select,button,a'))
      return;
    if (e.key === ' ' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (e.key === ' ') play();
      else step(e.key === 'ArrowLeft' ? -1 : 1);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause();
  });
  let depth = 0;
  const files = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  document.addEventListener('dragenter', (e) => {
    if (!files(e) || icons.isOpen() || el('cast').open) return;
    e.preventDefault();
    depth++;
    if (!job) el('drag').hidden = false;
  });
  document.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) el('drag').hidden = true;
  });
  document.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (files(e)) e.dataTransfer.dropEffect = job ? 'none' : 'copy';
  });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    el('drag').hidden = true;
    if (job || el('cast').open || icons.isOpen()) return;
    const list = e.dataTransfer?.files;
    if (list?.length && Array.from(list).every((f) => /\.(zip|png|jpe?g|webp)$/i.test(f.name)))
      openIcons(Array.from(list));
    else if (list?.length === 1) load(list[0]);
    else report('请一次拖入一个本地录像或实战数据文件。');
  });
  if (gridCatalog.demo) {
    const testClip = () => {
      const bytes = Uint8Array.from(atob(gridCatalog.demo), (c) => c.charCodeAt(0));
      load(new File([bytes], '头像与双条测试.mp4', { type: 'video/mp4' }), true);
    };
    el('test-clip').hidden = false;
    el('test-clip').onclick = testClip;
    if (location.hash === '#test-clip') testClip();
  }
  if (location.hash === '#example' || location.hash === '#demo') demo();
})();
