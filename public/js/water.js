/* ============================================================
   Spotify Remaster — «Живая вода» на главном экране
   Canvas-анимация: бирюзовые шёлковые ленты и волны вокруг
   тёмного органического ядра, стаи светящихся частиц (пыль,
   боке, пузырьки, светлячки, искры), реакция на курсор и
   касания как на воде. Без зависимостей. Уважает
   prefers-reduced-motion и видимость вкладки.
   ============================================================ */
(function (global) {
  'use strict';

  const TAU = Math.PI * 2;
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, k) { return a + (b - a) * k; }

  function makeSprite(rgb, size) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d');
    const [r, g, b] = rgb;
    const grad = x.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(' + r + ',' + g + ',' + b + ',1)');
    grad.addColorStop(0.32, 'rgba(' + r + ',' + g + ',' + b + ',0.64)');
    grad.addColorStop(0.66, 'rgba(' + r + ',' + g + ',' + b + ',0.2)');
    grad.addColorStop(1, 'rgba(' + r + ',' + g + ',' + b + ',0)');
    x.fillStyle = grad;
    x.fillRect(0, 0, size, size);
    return c;
  }

  function init(canvas, host) {
    if (!canvas || !host) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    let reduce = false;
    try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* noop */ }

    const PALETTE = [
      [22, 224, 172], [18, 196, 160], [46, 240, 196],
      [10, 150, 128], [96, 250, 208], [14, 176, 142]
    ];
    const SPRITES = PALETTE.map((c) => makeSprite(c, 128));
    const DUST_COLORS = ['150,255,232', '214,255,247', '72,244,206', '116,226,255'];
    const SPRAY_COLORS = ['190,255,242', '86,250,216', '230,255,250', '128,235,255'];

    let W = 0, H = 0, scale = 1, cx = 0, cy = 0, R = 200;
    let raf = 0, last = 0, t = 0, time = 0;
    let energy = 0.25, targetEnergy = 0.25;
    let active = true, visible = true, destroyed = false;

    const blobs = [];
    const trail = [];
    const ripples = [];
    const spray = [];
    const dust = [];
    const bokeh = [];
    const bubbles = [];
    const fireflies = [];
    const pointer = { x: 0, y: 0, has: false, lastMove: 0 };
    const smooth = { x: 0, y: 0, kick: 0 };

    let lastTrailAt = 0;
    let lastRippleAt = 0;
    let rippleDist = 0;

    function rand(a, b) { return a + Math.random() * (b - a); }
    function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

    /* ---------- Частицы и «струи» ---------- */

    function buildBlobs() {
      blobs.length = 0;
      const add = (n, kind, radMin, radMax, sizeMin, sizeMax, speedMin, speedMax, alphaMin, alphaMax) => {
        for (let i = 0; i < n; i++) {
          blobs.push({
            kind,
            a0: (i / n) * TAU + rand(-0.3, 0.3),
            speed: rand(speedMin, speedMax) * (Math.random() < 0.2 ? -1 : 1),
            rad: rand(radMin, radMax),
            radAmp: rand(0.035, 0.085),
            lobes: Math.floor(rand(2, 5)),
            ph: rand(0, TAU),
            wob: rand(0.25, 0.7),
            size: rand(sizeMin, sizeMax),
            sizeWob: rand(0.1, 0.28),
            speedWob: rand(0.4, 1.2),
            sprite: Math.floor(rand(0, SPRITES.length)),
            alpha: rand(alphaMin, alphaMax),
            x: 0, y: 0, init: false
          });
        }
      };
      // Дальний ореол — большие мягкие пятна
      add(14, 'halo', 1.02, 1.42, 0.42, 0.8, 0.035, 0.075, 0.065, 0.125);
      // Основные «струи» вокруг ядра
      add(26, 'stream', 0.86, 1.12, 0.16, 0.36, 0.07, 0.17, 0.24, 0.42);
      // Яркие блики на гребнях волн
      add(20, 'spark', 0.9, 1.34, 0.04, 0.115, 0.11, 0.25, 0.34, 0.62);
    }

    function buildParticles() {
      dust.length = 0;
      bokeh.length = 0;
      bubbles.length = 0;
      fireflies.length = 0;
      spray.length = 0;

      const small = W < 760;
      const dens = small ? 0.62 : 1;

      const nDust = Math.round(150 * dens);
      for (let i = 0; i < nDust; i++) {
        dust.push({
          x: Math.random(), y: Math.random(),
          vx: rand(-0.011, 0.011), vy: rand(-0.014, 0.006),
          depth: rand(0.25, 1),
          r: rand(0.0018, 0.0064),
          alpha: rand(0.26, 0.86),
          tw: rand(0.7, 2.4), ph: rand(0, TAU),
          rgb: pick(DUST_COLORS),
          big: Math.random() < 0.14
        });
      }

      const nBokeh = Math.round(28 * dens);
      for (let i = 0; i < nBokeh; i++) {
        bokeh.push({
          x: Math.random(), y: Math.random(),
          vx: rand(-0.012, 0.012), vy: rand(-0.013, 0.004),
          depth: rand(0.45, 1),
          size: rand(0.032, 0.105),
          alpha: rand(0.07, 0.2),
          tw: rand(0.3, 0.9), ph: rand(0, TAU),
          sprite: Math.floor(rand(0, SPRITES.length))
        });
      }

      const nBubbles = Math.round(40 * dens);
      for (let i = 0; i < nBubbles; i++) {
        bubbles.push({
          x: Math.random(), y: Math.random() * 1.05,
          vy: rand(0.018, 0.062),
          r: rand(0.0038, 0.0135),
          wob: rand(0.004, 0.02),
          ws: rand(0.5, 1.7), ph: rand(0, TAU),
          alpha: rand(0.18, 0.52)
        });
      }

      const nFlies = Math.round(22 * dens);
      for (let i = 0; i < nFlies; i++) {
        const f = {
          ang: rand(0, TAU),
          rad: rand(0.9, 1.64),
          radAmp: rand(0.03, 0.1),
          speed: rand(0.055, 0.22) * (Math.random() < 0.3 ? -1 : 1),
          ph: rand(0, TAU),
          tw: rand(0.55, 1.5),
          size: rand(0.016, 0.048),
          sprite: Math.floor(rand(0, SPRITES.length)),
          x: 0, y: 0, px: 0, py: 0, init: false
        };
        fireflies.push(f);
      }
    }

    /* ---------- Размеры ---------- */

    function resize() {
      const rect = host.getBoundingClientRect();
      W = Math.max(200, Math.round(rect.width));
      H = Math.max(200, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      scale = dpr * 0.62; // рисуем в пониженном разрешении и растягиваем — мягко и быстро
      canvas.width = Math.max(1, Math.round(W * scale));
      canvas.height = Math.max(1, Math.round(H * scale));
      cx = W / 2;
      cy = H / 2;
      R = Math.min(W * 0.42, H * 0.43);
      if (!pointer.has) { pointer.x = cx; pointer.y = cy; }
      smooth.x = pointer.x;
      smooth.y = pointer.y;
      if (!dust.length) buildParticles();
      step(0.001);
      draw();
    }

    /* ---------- Всплески и след ---------- */

    function spawnTrail(x, y, kick) {
      if (trail.length > 44) trail.shift();
      trail.push({
        x: x + rand(-5, 5),
        y: y + rand(-5, 5),
        vx: rand(-0.35, 0.35),
        vy: rand(-0.35, 0.35),
        r: rand(0.05, 0.11) * R * (0.7 + kick * 0.8),
        life: 1,
        decay: rand(1.1, 1.8),
        sprite: Math.floor(rand(0, SPRITES.length))
      });
    }

    function spawnSpray(x, y, count, power) {
      for (let i = 0; i < count; i++) {
        if (spray.length >= 150) spray.shift();
        const ang = rand(0, TAU);
        const speed = rand(24, 118) * (0.45 + power * 0.95);
        spray.push({
          x, y,
          vx: Math.cos(ang) * speed,
          vy: Math.sin(ang) * speed - 10,
          life: 1,
          decay: rand(1.15, 2.3),
          r: rand(0.8, 2.6),
          rgb: pick(SPRAY_COLORS)
        });
      }
    }

    function spawnRipple(x, y, power) {
      if (ripples.length > 8) ripples.shift();
      ripples.push({
        x, y,
        r: 5 + R * 0.02,
        vr: rand(70, 124) * (0.7 + power * 0.6) * clamp(R / 340, 0.6, 1.3),
        life: 1,
        decay: rand(1.15, 1.55)
      });
    }

    function pointFromEvent(e) {
      const rect = host.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    function onPointerMove(e) {
      if (reduce) return;
      const p = pointFromEvent(e);
      const now = (window.performance && performance.now) ? performance.now() : Date.now();
      const prev = pointer.lastMove || (now - 16);
      const dt = Math.max(8, now - prev);
      const dx = p.x - pointer.x;
      const dy = p.y - pointer.y;
      const dist = Math.hypot(dx, dy);
      const speed = dist / dt; // px/ms
      pointer.x = p.x;
      pointer.y = p.y;
      pointer.lastMove = now;
      pointer.has = true;
      smooth.kick = clamp(Math.max(smooth.kick, speed * 0.9), 0, 1);
      rippleDist += dist;
      if (dist > 1.5 && now - lastTrailAt > 28) {
        lastTrailAt = now;
        spawnTrail(p.x, p.y, clamp(speed, 0, 1));
        if (Math.random() < 0.7) spawnSpray(p.x, p.y, 2, clamp(speed, 0, 1) * 0.75);
      }
      if (rippleDist > 80 && now - lastRippleAt > 150) {
        rippleDist = 0;
        lastRippleAt = now;
        spawnRipple(p.x, p.y, clamp(speed, 0, 1));
      }
    }

    function onPointerDown(e) {
      if (reduce) return;
      const p = pointFromEvent(e);
      pointer.x = p.x;
      pointer.y = p.y;
      pointer.has = true;
      smooth.kick = 1;
      spawnRipple(p.x, p.y, 1);
      spawnRipple(p.x, p.y, 0.6);
      spawnSpray(p.x, p.y, 26, 1);
      for (let i = 0; i < 8; i++) spawnTrail(p.x + rand(-12, 12), p.y + rand(-12, 12), 0.8);
    }

    /* ---------- Симуляция ---------- */

    function flyPosition(f, out) {
      const rad = R * (f.rad + Math.sin(time * 0.35 + f.ph) * f.radAmp);
      out.x = cx + Math.cos(f.ang) * rad * 1.1;
      out.y = cy + Math.sin(f.ang) * rad * 0.82 + Math.sin(time * f.tw + f.ph) * R * 0.035;
    }

    function step(dt) {
      // dt — в секундах
      time += dt;
      t += dt * (0.55 + energy * 0.9);
      smooth.kick *= Math.pow(0.06, dt);
      energy = lerp(energy, targetEnergy, clamp(dt * 2.2, 0, 1));
      smooth.x = lerp(smooth.x, pointer.x, clamp(dt * 9, 0, 1));
      smooth.y = lerp(smooth.y, pointer.y, clamp(dt * 9, 0, 1));

      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        const ang = b.a0 + t * b.speed * (0.6 + energy * 0.8);
        const rad = R * (b.rad + Math.sin(ang * b.lobes + b.ph + t * 0.32) * b.radAmp);
        let x = cx + Math.cos(ang) * rad * 1.08;
        let y = cy + Math.sin(ang) * rad * 0.84;
        // Реакция на курсор: отталкивание + лёгкое завихрение (как течение воды)
        if (!reduce && pointer.has) {
          const dx = x - smooth.x;
          const dy = y - smooth.y;
          const d = Math.hypot(dx, dy) || 1;
          const reach = R * (0.62 + b.size * 0.9);
          const fall = clamp(1 - d / reach, 0, 1);
          if (fall > 0.001) {
            const push = fall * fall * R * (0.15 + smooth.kick * 0.55) * (0.7 + energy * 0.5);
            const ux = dx / d;
            const uy = dy / d;
            x += ux * push - uy * push * 0.55;
            y += uy * push + ux * push * 0.55;
          }
        }
        if (!b.init) { b.x = x; b.y = y; b.init = true; }
        else {
          const k = clamp(dt * 7, 0, 1);
          b.x = lerp(b.x, x, k);
          b.y = lerp(b.y, y, k);
        }
      }

      // Пыль, боке, пузырьки
      for (let i = 0; i < dust.length; i++) {
        const d = dust[i];
        d.x += d.vx * dt * (0.8 + energy * 0.5);
        d.y += d.vy * dt * (0.8 + energy * 0.5);
        if (d.x < -0.03) d.x = 1.03; else if (d.x > 1.03) d.x = -0.03;
        if (d.y < -0.03) d.y = 1.03; else if (d.y > 1.03) d.y = -0.03;
      }
      for (let i = 0; i < bokeh.length; i++) {
        const b = bokeh[i];
        b.x += b.vx * dt * (0.7 + energy * 0.4);
        b.y += b.vy * dt * (0.7 + energy * 0.4);
        if (b.x < -0.08) b.x = 1.08; else if (b.x > 1.08) b.x = -0.08;
        if (b.y < -0.08) b.y = 1.08; else if (b.y > 1.08) b.y = -0.08;
      }
      for (let i = 0; i < bubbles.length; i++) {
        const b = bubbles[i];
        b.y -= b.vy * dt * (0.75 + energy * 0.65);
        if (b.y < -0.05) {
          b.y = 1.05;
          b.x = Math.random();
          b.vy = rand(0.018, 0.062);
          b.r = rand(0.0038, 0.0135);
        }
      }

      // Светлячки, кружащие вокруг ядра
      const flyOut = { x: 0, y: 0 };
      for (let i = 0; i < fireflies.length; i++) {
        const f = fireflies[i];
        if (!f.init) {
          flyPosition(f, flyOut);
          f.x = f.px = flyOut.x; f.y = f.py = flyOut.y;
          f.init = true;
        }
        f.px = f.x; f.py = f.y;
        f.ang += f.speed * dt * (0.55 + energy * 0.72);
        flyPosition(f, flyOut);
        const k = clamp(dt * 16, 0, 1);
        f.x = lerp(f.x, flyOut.x, k);
        f.y = lerp(f.y, flyOut.y, k);
      }

      for (let i = trail.length - 1; i >= 0; i--) {
        const p = trail[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.96;
        p.vy *= 0.96;
        p.life -= dt * p.decay;
        if (p.life <= 0) trail.splice(i, 1);
      }
      for (let i = spray.length - 1; i >= 0; i--) {
        const p = spray[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= Math.pow(0.12, dt);
        p.vy = p.vy * Math.pow(0.12, dt) + 34 * dt;
        p.life -= dt * p.decay;
        if (p.life <= 0) spray.splice(i, 1);
      }
      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        r.r += r.vr * dt;
        r.life -= dt * r.decay;
        if (r.life <= 0) ripples.splice(i, 1);
      }
    }

    /* ---------- Отрисовка ---------- */

    function drawBlob(sprite, x, y, radius, alpha) {
      if (alpha <= 0.002 || radius <= 0.5) return;
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
    }

    // Органический контур тёмного ядра / ленты
    function traceBlobPath(radScale, phase, amp, yScale) {
      const steps = 110;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const th = (i / steps) * TAU;
        const wob = 1 +
          amp * Math.sin(3 * th + t * 0.2 + phase) +
          amp * 0.52 * Math.sin(5 * th - t * 0.16 + phase * 1.7 + 0.8);
        const rad = R * radScale * wob;
        const x = cx + Math.cos(th) * rad;
        const y = cy + Math.sin(th) * rad * yScale;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }

    function traceRibbonArc(baseRad, phase, start, span) {
      const steps = Math.max(26, Math.ceil((span / TAU) * 96));
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const th = start + (i / steps) * span;
        const wob = 1 +
          0.075 * Math.sin(3 * th + t * 0.42 + phase) +
          0.036 * Math.sin(5 * th - t * 0.3 + phase * 1.6);
        const rad = R * baseRad * wob;
        const x = cx + Math.cos(th) * rad * 1.045 + Math.sin(2 * th + t * 0.18 + phase) * R * 0.035;
        const y = cy + Math.sin(th) * rad * 0.77 + Math.cos(3 * th - t * 0.14 + phase) * R * 0.018;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    }

    function strokeRibbonArc(baseRad, phase, start, span, width, alpha) {
      const gx0 = cx - R * baseRad * 1.1;
      const gy0 = cy - R * baseRad * 0.8;
      const gx1 = cx + R * baseRad * 1.1;
      const gy1 = cy + R * baseRad * 0.8;
      const grad = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
      grad.addColorStop(0, 'rgba(16,150,126,0)');
      grad.addColorStop(0.18, 'rgba(34,214,174,' + (alpha * 0.55).toFixed(3) + ')');
      grad.addColorStop(0.46, 'rgba(92,255,222,' + alpha.toFixed(3) + ')');
      grad.addColorStop(0.66, 'rgba(190,255,244,' + (alpha * 0.92).toFixed(3) + ')');
      grad.addColorStop(0.86, 'rgba(52,236,196,' + (alpha * 0.6).toFixed(3) + ')');
      grad.addColorStop(1, 'rgba(18,130,110,0)');
      ctx.strokeStyle = grad;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      traceRibbonArc(baseRad, phase, start, span);
      const passes = [[4.6, 0.12], [1.75, 0.28], [0.56, 0.58]];
      for (let p = 0; p < passes.length; p++) {
        ctx.globalAlpha = passes[p][1];
        ctx.lineWidth = Math.max(0.8, R * width * passes[p][0]);
        ctx.stroke();
      }
    }

    function drawRibbons() {
      // Четыре шёлковые ленты, «дышащие» вокруг ядра
      const ribbons = [
        { rad: 1.055, phase: 0.2, width: 0.017, alpha: 0.86, speed: 0.24, span: 3.7, offset: 0.45 },
        { rad: 1.18, phase: 1.7, width: 0.014, alpha: 0.66, speed: -0.18, span: 3.15, offset: 3.45 },
        { rad: 1.34, phase: 3.1, width: 0.021, alpha: 0.5, speed: 0.15, span: 3.9, offset: 2.3 },
        { rad: 1.53, phase: 4.6, width: 0.013, alpha: 0.38, speed: -0.12, span: 3.0, offset: 0.95 }
      ];
      for (let i = 0; i < ribbons.length; i++) {
        const rb = ribbons[i];
        const start = rb.offset + Math.sin(time * rb.speed + rb.phase) * 0.42;
        const pulse = 0.82 + 0.18 * Math.sin(time * (0.36 + i * 0.07) + rb.phase);
        const a = rb.alpha * pulse * (0.78 + energy * 0.3);
        strokeRibbonArc(rb.rad, rb.phase, start, rb.span, rb.width, a);
        // Короткий блик на противоположной стороне кольца
        const start2 = start + Math.PI * 0.92 + Math.sin(time * 0.2 + rb.phase) * 0.25;
        strokeRibbonArc(rb.rad + 0.008, rb.phase + 1.3, start2, 1.25, rb.width * 0.55, a * 0.62);
      }
    }

    function drawOrganicCore() {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;

      // Мягкая тень под ядром
      ctx.save();
      traceBlobPath(1.03, 0.4, 0.032, 0.775);
      ctx.fillStyle = 'rgba(1,4,3,0.55)';
      ctx.fill();
      ctx.restore();

      // Тёмное ядро с неровным краем
      traceBlobPath(0.985, 0, 0.03, 0.77);
      const og = ctx.createRadialGradient(cx, cy - R * 0.05, R * 0.08, cx, cy, R * 1.0);
      og.addColorStop(0, 'rgba(1,4,3,1)');
      og.addColorStop(0.58, 'rgba(1,4,3,0.995)');
      og.addColorStop(0.84, 'rgba(2,8,6,0.94)');
      og.addColorStop(1, 'rgba(2,8,6,0.7)');
      ctx.fillStyle = og;
      ctx.fill();

      // Тонкий стеклянный блик по верхней кромке
      ctx.globalCompositeOperation = 'lighter';
      ctx.save();
      traceBlobPath(0.985, 0, 0.03, 0.77);
      const rim = ctx.createLinearGradient(cx - R, cy - R * 0.8, cx + R, cy + R * 0.8);
      rim.addColorStop(0, 'rgba(120,255,230,0)');
      rim.addColorStop(0.3, 'rgba(140,255,236,0.22)');
      rim.addColorStop(0.55, 'rgba(220,255,250,0.1)');
      rim.addColorStop(0.8, 'rgba(70,240,205,0.18)');
      rim.addColorStop(1, 'rgba(40,160,140,0)');
      ctx.strokeStyle = rim;
      ctx.lineWidth = Math.max(1, R * 0.007);
      ctx.stroke();
      ctx.restore();
    }

    function drawParticles(layer) {
      if (layer === 'back') {
        // Крупное боке
        for (let i = 0; i < bokeh.length; i++) {
          const b = bokeh[i];
          const px = (pointer.x - cx) * 0.026 * b.depth;
          const py = (pointer.y - cy) * 0.026 * b.depth;
          const x = b.x * W + px;
          const y = b.y * H + py;
          const size = R * b.size * (1 + Math.sin(time * b.tw + b.ph) * 0.22);
          const a = b.alpha * (0.72 + 0.28 * Math.sin(time * b.tw * 1.3 + b.ph)) * (0.72 + energy * 0.36);
          drawBlob(SPRITES[b.sprite], x, y, size, a);
        }
        // Пыль и светящиеся точки
        for (let i = 0; i < dust.length; i++) {
          const d = dust[i];
          const px = (pointer.x - cx) * 0.05 * d.depth;
          const py = (pointer.y - cy) * 0.05 * d.depth;
          const x = d.x * W + px + Math.sin(time * 0.45 + d.ph) * 6 * d.depth;
          const y = d.y * H + py + Math.cos(time * 0.38 + d.ph * 1.3) * 5 * d.depth;
          const twinkle = 0.5 + 0.5 * Math.sin(time * d.tw + d.ph);
          const a = d.alpha * (0.32 + twinkle * 0.68) * (0.72 + energy * 0.38);
          const rad = d.r * R * (d.big ? 1.5 : 1) * (0.82 + twinkle * 0.4);
          if (d.big) {
            drawBlob(SPRITES[Math.floor(d.ph * 3) % SPRITES.length], x, y, rad * 3.4, a * 0.55);
          }
          ctx.globalAlpha = clamp(a, 0, 1);
          ctx.fillStyle = 'rgba(' + d.rgb + ',1)';
          ctx.beginPath();
          ctx.arc(x, y, Math.max(0.6, rad), 0, TAU);
          ctx.fill();
        }
        // Пузырьки, поднимающиеся снизу
        for (let i = 0; i < bubbles.length; i++) {
          const b = bubbles[i];
          const x = (b.x + Math.sin(time * b.ws + b.ph) * b.wob) * W;
          const y = b.y * H;
          const rad = Math.max(1, b.r * R);
          const edge = clamp(Math.min(b.y * 7, (1 - b.y) * 5 + 0.25), 0, 1);
          const a = b.alpha * edge * (0.8 + 0.2 * Math.sin(time * b.ws * 2 + b.ph));
          ctx.globalAlpha = 1;
          ctx.fillStyle = 'rgba(120,245,220,' + (a * 0.2).toFixed(3) + ')';
          ctx.beginPath();
          ctx.arc(x, y, rad, 0, TAU);
          ctx.fill();
          ctx.strokeStyle = 'rgba(185,255,242,' + a.toFixed(3) + ')';
          ctx.lineWidth = Math.max(0.8, rad * 0.26);
          ctx.beginPath();
          ctx.arc(x, y, rad, 0, TAU);
          ctx.stroke();
          ctx.fillStyle = 'rgba(235,255,250,' + (a * 0.85).toFixed(3) + ')';
          ctx.beginPath();
          ctx.arc(x - rad * 0.32, y - rad * 0.36, Math.max(0.5, rad * 0.2), 0, TAU);
          ctx.fill();
        }
      } else {
        // Светлячки с короткими светящимися хвостами
        for (let i = 0; i < fireflies.length; i++) {
          const f = fireflies[i];
          const twinkle = 0.55 + 0.45 * Math.sin(time * f.tw + f.ph);
          const size = R * f.size * (0.78 + twinkle * 0.45);
          const a = (0.42 + twinkle * 0.46) * (0.78 + energy * 0.3);
          const tail = 0.26 + energy * 0.12;
          const tx = lerp(f.x, f.px, tail);
          const ty = lerp(f.y, f.py, tail);
          const grad = ctx.createLinearGradient(tx, ty, f.x, f.y);
          grad.addColorStop(0, 'rgba(70,240,205,0)');
          grad.addColorStop(1, 'rgba(190,255,242,' + (a * 0.6).toFixed(3) + ')');
          ctx.globalAlpha = 1;
          ctx.strokeStyle = grad;
          ctx.lineWidth = Math.max(1, size * 0.42);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(f.x, f.y);
          ctx.stroke();
          drawBlob(SPRITES[f.sprite], f.x, f.y, size * 3.2, a * 0.72);
          drawBlob(SPRITES[(f.sprite + 3) % SPRITES.length], f.x, f.y, size * 1.15, a);
        }
      }
    }

    function draw() {
      if (!W || !H) return;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, W, H);

      // Глубокий чёрный фон с лёгким бирюзовым дыханием
      ctx.fillStyle = '#010403';
      ctx.fillRect(0, 0, W, H);
      const bloom = ctx.createRadialGradient(cx, cy, R * 0.45, cx, cy, R * 1.9);
      bloom.addColorStop(0, 'rgba(8,72,58,0.62)');
      bloom.addColorStop(0.45, 'rgba(5,38,31,0.4)');
      bloom.addColorStop(1, 'rgba(1,4,3,0)');
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, W, H);

      ctx.globalCompositeOperation = 'lighter';

      // Дальние ореолы
      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        if (b.kind !== 'halo') continue;
        const size = R * b.size * (1 + Math.sin(t * b.speedWob + b.ph) * b.sizeWob);
        drawBlob(SPRITES[b.sprite], b.x, b.y, size, b.alpha * (0.75 + energy * 0.35));
      }

      // Шёлковые ленты
      drawRibbons();

      // Струи
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        if (b.kind !== 'stream') continue;
        const size = R * b.size * (1 + Math.sin(t * b.speedWob + b.ph) * b.sizeWob);
        drawBlob(SPRITES[b.sprite], b.x, b.y, size, b.alpha * (0.8 + energy * 0.35));
      }

      // Светящийся след и брызги от курсора
      for (let i = 0; i < trail.length; i++) {
        const p = trail[i];
        drawBlob(SPRITES[p.sprite], p.x, p.y, p.r * (1.6 - p.life * 0.6), clamp(p.life, 0, 1) * 0.42);
      }
      ctx.lineCap = 'round';
      for (let i = 0; i < spray.length; i++) {
        const p = spray[i];
        const a = clamp(p.life, 0, 1) * 0.85;
        ctx.globalAlpha = 1;
        ctx.strokeStyle = 'rgba(' + p.rgb + ',' + a.toFixed(3) + ')';
        ctx.lineWidth = p.r;
        ctx.beginPath();
        ctx.moveTo(p.x - p.vx * 0.028, p.y - p.vy * 0.028);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }

      // Круги на воде
      for (let i = 0; i < ripples.length; i++) {
        const r = ripples[i];
        const a = clamp(r.life, 0, 1);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = 'rgba(120,250,215,' + (a * 0.5).toFixed(3) + ')';
        ctx.lineWidth = 1.6 + a * 1.6;
        ctx.beginPath();
        ctx.ellipse(r.x, r.y, r.r, r.r * 0.82, 0, 0, TAU);
        ctx.stroke();
      }

      // Яркие блики
      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        if (b.kind !== 'spark') continue;
        const size = R * b.size * (1 + Math.sin(t * b.speedWob * 1.4 + b.ph) * b.sizeWob);
        drawBlob(SPRITES[b.sprite], b.x, b.y, size, b.alpha * (0.85 + energy * 0.4));
      }

      // Светлячки
      drawParticles('front');

      // Дальний план частиц
      drawParticles('back');

      // Тёмное органическое ядро поверх потоков
      drawOrganicCore();

      // Виньетка к краям — герой мягко растворяется в фоне страницы
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      const vg = ctx.createRadialGradient(cx, cy, Math.min(W, H) * 0.42, cx, cy, Math.max(W, H) * 0.7);
      vg.addColorStop(0, 'rgba(1,4,3,0)');
      vg.addColorStop(0.72, 'rgba(1,4,3,0.34)');
      vg.addColorStop(1, 'rgba(1,4,3,0.9)');
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }

    function frame(now) {
      raf = 0;
      if (destroyed || !active || !visible) return;
      if (!last) last = now;
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      step(dt);
      draw();
      if (!reduce) raf = requestAnimationFrame(frame);
    }

    function start() {
      if (destroyed) return;
      if (reduce) { draw(); return; }
      if (raf || !active || !visible) return;
      last = 0;
      raf = requestAnimationFrame(frame);
    }

    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    }

    host.addEventListener('pointermove', onPointerMove, { passive: true });
    host.addEventListener('pointerdown', onPointerDown, { passive: true });

    let ro = null;
    if ('ResizeObserver' in window) {
      ro = new ResizeObserver(() => resize());
      ro.observe(host);
    } else {
      window.addEventListener('resize', resize);
    }

    let io = null;
    if ('IntersectionObserver' in window) {
      io = new IntersectionObserver((entries) => {
        visible = entries.some((en) => en.isIntersecting);
        if (visible) start(); else stop();
      }, { threshold: 0.02 });
      io.observe(host);
    }

    const onVisibility = () => { if (document.hidden) stop(); else start(); };
    document.addEventListener('visibilitychange', onVisibility);

    buildBlobs();
    resize();
    start();

    return {
      setEnergy(value) {
        targetEnergy = clamp(Number(value) || 0, 0, 1.5);
      },
      setActive(flag) {
        active = !!flag;
        if (active) start(); else stop();
      },
      destroy() {
        destroyed = true;
        stop();
        host.removeEventListener('pointermove', onPointerMove);
        host.removeEventListener('pointerdown', onPointerDown);
        document.removeEventListener('visibilitychange', onVisibility);
        if (ro) ro.disconnect();
        if (io) io.disconnect();
      }
    };
  }

  global.WaterFX = { init };
})(window);
