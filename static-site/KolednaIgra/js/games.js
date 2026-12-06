// Six Christmas mini games. Each game: create(area, opts) -> { destroy(), onServer?(msg) }
// opts: { seed, mp, role, t(key), sfx(name), score(n), end(score), timer(sec|null), info(text), send(msg) }
window.Games = (function () {
    const list = [
        { id: 'gifts', icon: '🎁', color: '#e74c3c' },
        { id: 'snowball', icon: '⛄', color: '#2f9bff' },
        { id: 'memory', icon: '🃏', color: '#a95cff' },
        { id: 'sleigh', icon: '🛷', color: '#ff8c1a' },
        { id: 'runner', icon: '🦌', color: '#1c9a35' },
        { id: 'xo', icon: '❄️', color: '#0bb5c9' },
    ];

    // ---------- helpers ----------
    function rng(seed) {
        let a = seed >>> 0;
        return function () {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            let t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }

    const EMOJI_FONT = '"Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';
    const cache = {};
    function emo(ch, size) {
        const k = ch + '|' + size;
        if (cache[k]) return cache[k];
        const c = document.createElement('canvas');
        const s = Math.ceil(size * 1.35);
        c.width = c.height = s;
        const x = c.getContext('2d');
        x.font = `${size}px ${EMOJI_FONT}`;
        x.textAlign = 'center'; x.textBaseline = 'middle';
        x.fillText(ch, s / 2, s / 2 + size * 0.06);
        return (cache[k] = c);
    }
    function drawEmo(ctx, ch, x, y, size, flip = false, rot = 0) {
        const c = emo(ch, size);
        ctx.save(); ctx.translate(x, y);
        if (rot) ctx.rotate(rot);
        if (flip) ctx.scale(-1, 1);
        ctx.drawImage(c, -c.width / 2, -c.height / 2);
        ctx.restore();
    }

    function makeCanvas(area, W = 800, H = 500) {
        const cv = document.createElement('canvas');
        cv.width = W; cv.height = H; cv.className = 'game-canvas';
        area.appendChild(cv);
        const ctx = cv.getContext('2d');
        function fit() {
            const r = area.getBoundingClientRect();
            const s = Math.min((r.width - 28) / W, (r.height - 28) / H);
            cv.style.width = Math.max(100, W * s) + 'px';
            cv.style.height = Math.max(60, H * s) + 'px';
        }
        fit();
        window.addEventListener('resize', fit);
        function local(e) {
            const r = cv.getBoundingClientRect();
            return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
        }
        return { cv, ctx, W, H, local, dispose: () => window.removeEventListener('resize', fit) };
    }

    function loop(fn) {
        let last = performance.now(), alive = true;
        function f(now) {
            if (!alive) return;
            const dt = Math.min(0.05, (now - last) / 1000);
            last = now;
            fn(dt);
            if (alive) requestAnimationFrame(f);
        }
        requestAnimationFrame(f);
        return () => { alive = false; };
    }

    function keys(map) {
        const down = e => { if (map[e.code]) { e.preventDefault(); map[e.code](true); } };
        const up = e => { if (map[e.code]) map[e.code](false); };
        window.addEventListener('keydown', down);
        window.addEventListener('keyup', up);
        return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
    }

    function skyBg(ctx, W, H, top = '#0b1f55', bottom = '#2f6fd1') {
        const g = ctx.createLinearGradient(0, 0, 0, H);
        g.addColorStop(0, top); g.addColorStop(1, bottom);
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }

    function makeStars(r, n, W, H) {
        return Array.from({ length: n }, () => ({ x: r() * W, y: r() * H * 0.6, s: r() * 2 + 0.5, p: r() * 6 }));
    }
    function drawStars(ctx, stars, time) {
        stars.forEach(s => {
            ctx.globalAlpha = 0.5 + 0.5 * Math.sin(time * 2 + s.p);
            ctx.fillStyle = '#fff';
            ctx.fillRect(s.x, s.y, s.s, s.s);
        });
        ctx.globalAlpha = 1;
    }

    function popText(arr, x, y, text, color) { arr.push({ x, y, text, color, life: 0.8 }); }
    function drawPops(ctx, arr, dt) {
        for (let i = arr.length - 1; i >= 0; i--) {
            const p = arr[i];
            p.life -= dt; p.y -= 50 * dt;
            if (p.life <= 0) { arr.splice(i, 1); continue; }
            ctx.globalAlpha = Math.min(1, p.life * 2);
            ctx.font = '28px "Lilita One", "Arial Black", sans-serif';
            ctx.textAlign = 'center';
            ctx.lineWidth = 6; ctx.strokeStyle = '#10131f';
            ctx.strokeText(p.text, p.x, p.y);
            ctx.fillStyle = p.color; ctx.fillText(p.text, p.x, p.y);
        }
        ctx.globalAlpha = 1;
    }

    // =====================================================
    // 1) GIFT CATCHER
    // =====================================================
    function gifts(area, o) {
        const { ctx, cv, W, H, local, dispose } = makeCanvas(area);
        const r = rng(o.seed);
        const stars = makeStars(r, 60, W, H);
        let score = 0, lives = 3, time = 45, elapsed = 0, spawnT = 0, ended = false;
        const p = { x: W / 2, tx: W / 2, w: 110 };
        const items = [], pops = [];
        let left = false, right = false;
        const types = [
            { e: '🎁', pts: 10, w: 0.55 }, { e: '🍬', pts: 5, w: 0.15 }, { e: '⭐', pts: 25, w: 0.08 },
            { e: 'coal', pts: -15, w: 0.22 },
        ];
        function pick() { let x = r(), acc = 0; for (const t of types) { acc += t.w; if (x < acc) return t; } return types[0]; }

        const move = e => { p.tx = local(e).x; };
        cv.addEventListener('pointermove', move);
        cv.addEventListener('pointerdown', move);
        const unkey = keys({ ArrowLeft: v => left = v, KeyA: v => left = v, ArrowRight: v => right = v, KeyD: v => right = v });

        o.info('❤️❤️❤️');
        const stop = loop(dt => {
            if (ended) return;
            elapsed += dt; time -= dt;
            o.timer(Math.ceil(Math.max(0, time)));
            if (left) p.tx = p.x - 600 * dt;
            if (right) p.tx = p.x + 600 * dt;
            p.x += (p.tx - p.x) * Math.min(1, dt * 14);
            p.x = Math.max(50, Math.min(W - 50, p.x));

            spawnT -= dt;
            if (spawnT <= 0) {
                spawnT = Math.max(0.28, 0.85 - elapsed * 0.012);
                const t = pick();
                items.push({ x: 40 + r() * (W - 80), y: -30, vy: 150 + r() * 80 + elapsed * 5, t, rot: (r() - 0.5) * 2 });
            }

            skyBg(ctx, W, H, '#081a4a', '#2b5fc0');
            drawStars(ctx, stars, elapsed);
            ctx.fillStyle = '#fffbe0'; ctx.beginPath(); ctx.arc(690, 80, 36, 0, 7); ctx.fill();
            ctx.fillStyle = '#eaf6ff'; ctx.fillRect(0, H - 40, W, 40);
            ctx.fillStyle = '#cfe6fb'; ctx.fillRect(0, H - 40, W, 6);

            for (let i = items.length - 1; i >= 0; i--) {
                const it = items[i];
                it.y += it.vy * dt; it.rot += dt;
                if (it.t.e === 'coal') {
                    ctx.save(); ctx.translate(it.x, it.y); ctx.rotate(it.rot);
                    ctx.fillStyle = '#1b1b1f'; ctx.beginPath();
                    ctx.moveTo(-20, -6); ctx.lineTo(-8, -20); ctx.lineTo(14, -16); ctx.lineTo(22, 4); ctx.lineTo(8, 20); ctx.lineTo(-16, 14); ctx.closePath(); ctx.fill();
                    ctx.fillStyle = '#5a5a66'; ctx.fillRect(-6, -10, 6, 4); ctx.fillStyle = '#ff6a00'; ctx.fillRect(6, 4, 4, 4);
                    ctx.restore();
                } else drawEmo(ctx, it.t.e, it.x, it.y, 44, false, Math.sin(it.rot) * 0.3);
                if (it.y > H - 95 && it.y < H - 40 && Math.abs(it.x - p.x) < p.w / 2 + 10) {
                    items.splice(i, 1);
                    if (it.t.pts > 0) { score += it.t.pts; o.sfx('coin'); popText(pops, it.x, it.y, '+' + it.t.pts, '#ffd21f'); }
                    else {
                        lives--; o.sfx('bad'); popText(pops, it.x, it.y, '💥', '#ff4b4b');
                        o.info('❤️'.repeat(Math.max(0, lives)) + '🖤'.repeat(3 - Math.max(0, lives)));
                    }
                    o.score(score);
                    continue;
                }
                if (it.y > H + 40) items.splice(i, 1);
            }
            drawEmo(ctx, '🛷', p.x, H - 62, 78, true);
            drawEmo(ctx, '🎅', p.x + 8, H - 98, 44);
            drawPops(ctx, pops, dt);

            if (time <= 0 || lives <= 0) { ended = true; o.end(score); }
        });
        return { destroy() { stop(); unkey(); dispose(); } };
    }

    // =====================================================
    // 2) SNOWBALL STRIKE (whack style, DOM)
    // =====================================================
    function snowball(area, o) {
        const r = rng(o.seed);
        const wrap = document.createElement('div');
        wrap.className = 'whack';
        area.appendChild(wrap);
        const holes = Array.from({ length: 9 }, (_, i) => {
            const h = document.createElement('div');
            h.className = 'hole';
            h.innerHTML = '<span class="pop"></span>';
            wrap.appendChild(h);
            return { el: h, up: false, type: null, timer: null, i };
        });
        let score = 0, time = 30, ended = false, nextT = null;
        const types = [{ e: '⛄', pts: 10, w: 0.55, stay: 1.0 }, { e: '☃️', pts: 20, w: 0.2, stay: 0.65 }, { e: '🎅', pts: -15, w: 0.25, stay: 1.1 }];
        function pick() { let x = r(), acc = 0; for (const t of types) { acc += t.w; if (x < acc) return t; } return types[0]; }

        function hide(h) { h.up = false; h.el.classList.remove('up'); clearTimeout(h.timer); }
        function spawn() {
            if (ended) return;
            const free = holes.filter(h => !h.up);
            if (free.length) {
                const h = free[Math.floor(r() * free.length)];
                const t = pick();
                h.type = t; h.up = true;
                h.el.classList.remove('hit');
                h.el.querySelector('.pop').textContent = t.e;
                h.el.classList.add('up');
                const speed = Math.max(0.55, 1 - (30 - time) * 0.015);
                h.timer = setTimeout(() => hide(h), t.stay * 1000 * speed);
            }
            const delay = Math.max(320, 800 - (30 - time) * 16) * (0.7 + r() * 0.6);
            nextT = setTimeout(spawn, delay);
        }
        holes.forEach(h => h.el.addEventListener('pointerdown', () => {
            if (!h.up || ended) return;
            const t = h.type;
            hide(h);
            h.el.classList.add('hit');
            score = Math.max(0, score + t.pts);
            o.sfx(t.pts > 0 ? 'hit' : 'bad');
            const s = document.createElement('div');
            s.className = 'splat';
            s.textContent = (t.pts > 0 ? '+' : '') + t.pts;
            s.style.color = t.pts > 0 ? '#ffd21f' : '#ff6b6b';
            h.el.appendChild(s);
            setTimeout(() => s.remove(), 600);
            o.score(score);
        }));
        o.info('⛄ +10  ☃️ +20  🎅 -15');
        spawn();
        const tick = setInterval(() => {
            time--; o.timer(time);
            if (time <= 0 && !ended) { ended = true; holes.forEach(hide); o.end(score); }
        }, 1000);
        o.timer(time);
        return { destroy() { ended = true; clearInterval(tick); clearTimeout(nextT); holes.forEach(h => clearTimeout(h.timer)); } };
    }

    // =====================================================
    // 3) CHRISTMAS MEMORY
    // =====================================================
    function memory(area, o) {
        const r = rng(o.seed);
        const set = ['🎄', '🎅', '🎁', '⛄', '🦌', '🔔', '⭐', '🍪'];
        const deck = set.concat(set);
        for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
        const grid = document.createElement('div');
        grid.className = 'mem';
        area.appendChild(grid);
        let open = [], lock = false, moves = 0, pairs = 0, time = 90, elapsed = 0, ended = false;
        const cards = deck.map((e, i) => {
            const c = document.createElement('div');
            c.className = 'mcard';
            c.innerHTML = `<div class="mcard-in"><div class="mface back"></div><div class="mface front">${e}</div></div>`;
            c.style.animation = `popin .3s ${i * 0.03}s backwards`;
            grid.appendChild(c);
            const card = { el: c, e, done: false };
            c.addEventListener('pointerdown', () => flip(card));
            return card;
        });
        function calc() { return Math.max(100, 1200 - moves * 20 - elapsed * 6); }
        function flip(card) {
            if (lock || ended || card.done || open.includes(card)) return;
            card.el.classList.add('flip');
            o.sfx('flip');
            open.push(card);
            if (open.length === 2) {
                moves++;
                o.info(o.t('hud.moves') + ': ' + moves);
                const [a, b] = open;
                if (a.e === b.e) {
                    a.done = b.done = true;
                    a.el.classList.add('ok'); b.el.classList.add('ok');
                    open = []; pairs++;
                    o.sfx('match');
                    o.score(pairs * 50);
                    if (pairs === 8) { ended = true; const s = calc(); o.score(s); setTimeout(() => o.end(s), 500); }
                } else {
                    lock = true;
                    a.el.classList.add('bad'); b.el.classList.add('bad');
                    setTimeout(() => {
                        a.el.classList.remove('flip', 'bad'); b.el.classList.remove('flip', 'bad');
                        open = []; lock = false;
                    }, 750);
                }
            }
        }
        o.info(o.t('hud.moves') + ': 0');
        o.timer(time);
        const tick = setInterval(() => {
            if (ended) return;
            time--; elapsed++;
            o.timer(time);
            if (time <= 0) { ended = true; const s = pairs * 40; o.score(s); o.end(s); }
        }, 1000);
        return { destroy() { ended = true; clearInterval(tick); cards.length = 0; } };
    }

    // =====================================================
    // 4) SLEIGH FLIGHT (flappy style)
    // =====================================================
    function sleigh(area, o) {
        const { ctx, cv, W, H, dispose } = makeCanvas(area);
        const r = rng(o.seed);
        const stars = makeStars(r, 70, W, H);
        const b = { x: 170, y: H / 2, vy: 0 };
        const obs = [], pops = [];
        let score = 0, dist = 0, ended = false, t = 0, speed = 210, nextObs = 0, started = false;
        const houses = Array.from({ length: 8 }, (_, i) => ({ x: i * 120, h: 40 + r() * 50 }));
        function flap() { if (ended) return; started = true; b.vy = -400; o.sfx('flap'); }
        cv.addEventListener('pointerdown', flap);
        const unkey = keys({ Space: v => v && flap(), ArrowUp: v => v && flap(), KeyW: v => v && flap() });
        o.timer(null);
        o.info(o.t('hud.tapToFly'));

        const stop = loop(dt => {
            if (ended) return;
            t += dt;
            speed = 210 + t * 4;
            if (started) { b.vy += 1250 * dt; b.y += b.vy * dt; }
            else b.y = H / 2 + Math.sin(t * 3) * 10; // hover until the first tap
            dist += speed * dt;
            if (started) nextObs -= speed * dt;
            if (started && nextObs <= 0) {
                nextObs = 290;
                const gap = Math.max(140, 200 - t * 1.5);
                const gy = 90 + r() * (H - 180 - gap);
                obs.push({ x: W + 40, top: gy, bot: gy + gap, w: 66, passed: false, gift: r() < 0.35 });
            }
            skyBg(ctx, W, H, '#050f33', '#1d4fa8');
            drawStars(ctx, stars, t);
            ctx.fillStyle = '#fffbe0'; ctx.beginPath(); ctx.arc(640, 90, 44, 0, 7); ctx.fill();
            // far houses parallax
            houses.forEach(hh => {
                hh.x -= speed * 0.25 * dt;
                if (hh.x < -120) { hh.x += 960; hh.h = 40 + r() * 50; }
                ctx.fillStyle = '#0b1d4a'; ctx.fillRect(hh.x, H - hh.h - 20, 100, hh.h);
                ctx.fillStyle = '#ffd66b'; ctx.fillRect(hh.x + 20, H - hh.h, 14, 14); ctx.fillRect(hh.x + 60, H - hh.h, 14, 14);
            });
            for (let i = obs.length - 1; i >= 0; i--) {
                const ob = obs[i];
                ob.x -= speed * dt;
                // icicle column (top)
                const g1 = ctx.createLinearGradient(ob.x, 0, ob.x + ob.w, 0);
                g1.addColorStop(0, '#bdf1ff'); g1.addColorStop(1, '#5ab7e8');
                ctx.fillStyle = g1; ctx.strokeStyle = '#10131f'; ctx.lineWidth = 4;
                ctx.fillRect(ob.x, -10, ob.w, ob.top + 10); ctx.strokeRect(ob.x, -10, ob.w, ob.top + 10);
                ctx.beginPath();
                for (let k = 0; k < 3; k++) { const kx = ob.x + 6 + k * 20; ctx.moveTo(kx, ob.top); ctx.lineTo(kx + 8, ob.top + 18); ctx.lineTo(kx + 16, ob.top); }
                ctx.fillStyle = '#e8fbff'; ctx.fill();
                // chimney (bottom)
                ctx.fillStyle = '#b8402b';
                ctx.fillRect(ob.x, ob.bot, ob.w, H - ob.bot); ctx.strokeRect(ob.x, ob.bot, ob.w, H - ob.bot + 10);
                ctx.fillStyle = '#8a2c1c';
                for (let yy = ob.bot + 14; yy < H; yy += 22) { ctx.fillRect(ob.x + ((yy / 22) % 2 ? 6 : 26), yy, 24, 8); }
                ctx.fillStyle = '#fff'; ctx.fillRect(ob.x - 8, ob.bot - 6, ob.w + 16, 14); ctx.strokeRect(ob.x - 8, ob.bot - 6, ob.w + 16, 14);
                if (!ob.passed && ob.x + ob.w < b.x) {
                    ob.passed = true; score += 10; o.score(score); o.sfx('coin');
                    popText(pops, b.x, b.y - 40, '+10', '#ffd21f');
                }
                // collision
                const bx = b.x - 22, by = b.y - 16, bw = 44, bh = 30;
                if (bx + bw > ob.x && bx < ob.x + ob.w && (by < ob.top || by + bh > ob.bot)) crash();
                if (ob.x < -100) obs.splice(i, 1);
            }
            if (b.y > H - 10 || b.y < -40) crash();
            const rot = Math.max(-0.5, Math.min(0.7, b.vy / 700));
            drawEmo(ctx, '🦌', b.x + 46, b.y - 4 + Math.sin(t * 12) * 2, 34, true, rot);
            drawEmo(ctx, '🛷', b.x, b.y, 52, true, rot);
            drawEmo(ctx, '🎅', b.x + 2, b.y - 22, 32, false, rot);
            drawPops(ctx, pops, dt);
        });
        function crash() { if (ended) return; ended = true; o.sfx('hit'); setTimeout(() => o.end(score), 400); }
        return { destroy() { ended = true; stop(); unkey(); dispose(); } };
    }

    // =====================================================
    // 5) REINDEER RUN (endless runner)
    // =====================================================
    function runner(area, o) {
        const { ctx, cv, W, H, dispose } = makeCanvas(area);
        const r = rng(o.seed);
        const stars = makeStars(r, 50, W, H);
        const GROUND = H - 70;
        const d = { x: 130, y: GROUND, vy: 0, jumps: 0 };
        const obs = [], pickups = [], pops = [];
        const trees = Array.from({ length: 7 }, (_, i) => ({ x: i * 140 + r() * 60, s: 50 + r() * 30 }));
        let speed = 330, dist = 0, bonus = 0, score = 0, t = 0, next = 400, ended = false;
        function jump() {
            if (ended || d.jumps >= 2) return;
            d.vy = d.jumps === 0 ? -720 : -620; d.jumps++;
            o.sfx('jump');
        }
        cv.addEventListener('pointerdown', jump);
        const unkey = keys({ Space: v => v && jump(), ArrowUp: v => v && jump(), KeyW: v => v && jump() });
        o.timer(null);
        o.info(o.t('hud.tapToJump'));
        const obsTypes = ['⛄', '🎁', 'stack'];
        const stop = loop(dt => {
            if (ended) return;
            t += dt;
            speed = 330 + t * 9;
            dist += speed * dt;
            d.vy += 2100 * dt; d.y += d.vy * dt;
            if (d.y >= GROUND) { d.y = GROUND; d.vy = 0; d.jumps = 0; }
            next -= speed * dt;
            if (next <= 0) {
                const e = obsTypes[Math.floor(r() * obsTypes.length)];
                const size = e === 'stack' ? 70 : 50;
                obs.push({ x: W + 40, e, size });
                if (r() < 0.45) pickups.push({ x: W + 40 + 120 + r() * 80, y: GROUND - 120 - r() * 80 });
                next = 300 + r() * 380 + Math.min(200, t * 3);
            }
            skyBg(ctx, W, H, '#0a1d52', '#5d8fe0');
            drawStars(ctx, stars, t);
            trees.forEach(tr => {
                tr.x -= speed * 0.35 * dt;
                if (tr.x < -60) tr.x += 1000;
                ctx.globalAlpha = 0.35;
                drawEmo(ctx, '🌲', tr.x, GROUND - tr.s / 2 - 6, tr.s * 0.8);
                ctx.globalAlpha = 1;
            });
            ctx.fillStyle = '#f2f9ff'; ctx.fillRect(0, GROUND + 26, W, H - GROUND);
            ctx.fillStyle = '#c4def5';
            for (let gx = -((dist * 1) % 60); gx < W; gx += 60) ctx.fillRect(gx, GROUND + 34, 30, 5);
            ctx.strokeStyle = '#10131f'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(0, GROUND + 26); ctx.lineTo(W, GROUND + 26); ctx.stroke();

            for (let i = pickups.length - 1; i >= 0; i--) {
                const pk = pickups[i];
                pk.x -= speed * dt;
                drawEmo(ctx, '⭐', pk.x, pk.y + Math.sin(t * 6 + i) * 6, 36);
                if (Math.abs(pk.x - d.x) < 40 && Math.abs(pk.y - (d.y - 10)) < 50) {
                    pickups.splice(i, 1); bonus += 50; o.sfx('coin');
                    popText(pops, pk.x, pk.y, '+50', '#ffd21f');
                    continue;
                }
                if (pk.x < -40) pickups.splice(i, 1);
            }
            for (let i = obs.length - 1; i >= 0; i--) {
                const ob = obs[i];
                ob.x -= speed * dt;
                if (ob.e === 'stack') {
                    drawEmo(ctx, '🎁', ob.x, GROUND + 4, 42);
                    drawEmo(ctx, '🎁', ob.x, GROUND - 34, 36);
                } else drawEmo(ctx, ob.e, ob.x, GROUND - ob.size / 2 + 22, ob.size);
                const hw = ob.size * 0.32;
                if (d.x + 24 > ob.x - hw && d.x - 24 < ob.x + hw && d.y + 10 > GROUND - ob.size * 0.75 + 22) crash();
                if (ob.x < -60) obs.splice(i, 1);
            }
            drawEmo(ctx, '🦌', d.x, d.y - 4 + (d.jumps ? 0 : Math.abs(Math.sin(t * 14)) * -4), 60, true);
            drawPops(ctx, pops, dt);
            const ns = Math.floor(dist / 10) + bonus;
            if (ns !== score) { score = ns; o.score(score); }
        });
        function crash() { if (ended) return; ended = true; o.sfx('hit'); setTimeout(() => o.end(score), 400); }
        return { destroy() { ended = true; stop(); unkey(); dispose(); } };
    }

    // =====================================================
    // 6) CHRISTMAS XO (tic-tac-toe) — vs bot or friend (server-authoritative)
    // =====================================================
    const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
    function winner(b) {
        for (const l of LINES) if (b[l[0]] && b[l[0]] === b[l[1]] && b[l[1]] === b[l[2]]) return { w: b[l[0]], line: l };
        return b.every(x => x) ? { w: 3, line: [] } : null;
    }
    function minimax(b, player) {
        const res = winner(b);
        if (res) return { s: res.w === 2 ? 10 : res.w === 1 ? -10 : 0 };
        let best = { s: player === 2 ? -99 : 99, i: -1 };
        for (let i = 0; i < 9; i++) {
            if (b[i]) continue;
            b[i] = player;
            const s = minimax(b, player === 2 ? 1 : 2).s;
            b[i] = 0;
            if (player === 2 ? s > best.s : s < best.s) best = { s, i };
        }
        return best;
    }
    function xo(area, o) {
        const SYM = { 1: '❄️', 2: '🎄' };
        const r = rng(o.seed);
        const me = o.mp ? (o.role === 'A' ? 1 : 2) : 1;
        let board = Array(9).fill(0), turn = 1, ended = false;
        const wrap = document.createElement('div');
        wrap.className = 'xo-wrap';
        wrap.innerHTML = `<div class="xo-status"></div><div class="xo"></div>`;
        area.appendChild(wrap);
        const status = wrap.querySelector('.xo-status');
        const grid = wrap.querySelector('.xo');
        const cells = Array.from({ length: 9 }, (_, i) => {
            const c = document.createElement('button');
            c.className = 'xo-cell';
            c.addEventListener('click', () => clickCell(i));
            grid.appendChild(c);
            return c;
        });
        o.timer(null);
        o.info(o.t('xo.you') + ' ' + SYM[me]);
        function render(win) {
            cells.forEach((c, i) => {
                c.innerHTML = board[i] ? `<span>${SYM[board[i]]}</span>` : '';
                c.disabled = ended || !!board[i] || turn !== me;
                c.classList.toggle('win', !!(win && win.line.includes(i)));
            });
            if (win) status.textContent = win.w === 3 ? o.t('xo.draw') : win.w === me ? o.t('xo.youWin') : o.t('xo.youLose');
            else status.textContent = turn === me ? o.t('xo.yourTurn') : (o.mp ? o.t('xo.oppTurn') : o.t('xo.botTurn'));
        }
        function finish(win) {
            ended = true;
            render(win);
            const s = win.w === 3 ? 40 : win.w === me ? 100 : 15;
            o.sfx(win.w === me ? 'win' : win.w === 3 ? 'pop' : 'lose');
            o.score(s);
            if (!o.mp) setTimeout(() => o.end(s), 1300);
        }
        function clickCell(i) {
            if (ended || board[i] || turn !== me) return;
            o.sfx('pop');
            if (o.mp) { o.send({ t: 'xo', cell: i }); return; }
            board[i] = 1; turn = 2;
            const w = winner(board);
            if (w) return finish(w);
            render();
            setTimeout(botMove, 550);
        }
        function botMove() {
            if (ended) return;
            let i;
            const free = board.map((v, k) => v ? -1 : k).filter(k => k >= 0);
            if (r() < 0.3) i = free[Math.floor(r() * free.length)];
            else i = minimax(board.slice(), 2).i;
            board[i] = 2; turn = 1;
            o.sfx('pop');
            const w = winner(board);
            if (w) return finish(w);
            render();
        }
        render();
        return {
            destroy() { ended = true; },
            onServer(msg) {
                if (msg.t !== 'xoState') return;
                board = msg.board; turn = msg.turn;
                if (msg.winner) finish(winner(board) || { w: msg.winner, line: [] });
                else render();
            },
        };
    }

    const impl = { gifts, snowball, memory, sleigh, runner, xo };
    return {
        list,
        get: id => list.find(g => g.id === id),
        create(id, area, opts) { return impl[id](area, opts); },
    };
})();
