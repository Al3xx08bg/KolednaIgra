// Synthesized music & sound effects (WebAudio, no audio files needed).
// Music: "Jingle Bells" (J. Pierpont, 1857 — public domain).
window.Sound = (function () {
    let ctx = null, master, musicGain, sfxGain;
    let musicOn = false, musicTimer = null, nextNoteTime = 0, step = 0;
    const st = { music: true, musicVol: 0.4, sound: true, soundVol: 0.7 };

    const N = { C3: 130.81, D3: 146.83, E3: 164.81, F3: 174.61, G3: 196.0, A3: 220.0, B3: 246.94,
        C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, G4: 392.0, A4: 440.0, B4: 493.88,
        C5: 523.25, D5: 587.33, E5: 659.25, F5: 698.46, G5: 783.99, A5: 880.0, C6: 1046.5 };

    // [note, beats]
    const melody = [
        ['E5', 1], ['E5', 1], ['E5', 2], ['E5', 1], ['E5', 1], ['E5', 2], ['E5', 1], ['G5', 1], ['C5', 1.5], ['D5', .5], ['E5', 4],
        ['F5', 1], ['F5', 1], ['F5', 1.5], ['F5', .5], ['F5', 1], ['E5', 1], ['E5', 1], ['E5', .5], ['E5', .5], ['E5', 1], ['D5', 1], ['D5', 1], ['E5', 1], ['D5', 2], ['G5', 2],
        ['E5', 1], ['E5', 1], ['E5', 2], ['E5', 1], ['E5', 1], ['E5', 2], ['E5', 1], ['G5', 1], ['C5', 1.5], ['D5', .5], ['E5', 4],
        ['F5', 1], ['F5', 1], ['F5', 1.5], ['F5', .5], ['F5', 1], ['E5', 1], ['E5', 1], ['E5', .5], ['E5', .5], ['G5', 1], ['G5', 1], ['F5', 1], ['D5', 1], ['C5', 4],
    ];
    const bassBars = ['C3', 'C3', 'C3', 'C3', 'F3', 'C3', 'G3', 'G3', 'C3', 'C3', 'C3', 'C3', 'F3', 'C3', 'G3', 'C3'];
    const BPM = 132;
    const beat = 60 / BPM;

    // flatten into timed events
    const events = [];
    let tt = 0;
    melody.forEach(([n, b]) => { events.push({ t: tt, f: N[n], d: b * beat, kind: 'lead' }); tt += b; });
    const totalBeats = tt; // 64
    bassBars.forEach((n, i) => {
        events.push({ t: i * 4, f: N[n], d: beat * 1.6, kind: 'bass' });
        events.push({ t: i * 4 + 2, f: N[n] * 1.5, d: beat * 1.6, kind: 'bass' });
    });
    for (let b = 0; b < totalBeats; b++) if (b % 2 === 1) events.push({ t: b, kind: 'bell' });
    events.sort((a, b) => a.t - b.t);

    function ensure() {
        if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return true; }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        ctx = new AC();
        master = ctx.createGain(); master.gain.value = 1; master.connect(ctx.destination);
        musicGain = ctx.createGain(); musicGain.connect(master);
        sfxGain = ctx.createGain(); sfxGain.connect(master);
        applyVolumes();
        return true;
    }

    function applyVolumes() {
        if (!ctx) return;
        musicGain.gain.value = st.music ? st.musicVol * 0.35 : 0;
        sfxGain.gain.value = st.sound ? st.soundVol * 0.6 : 0;
    }

    function tone(dest, freq, start, dur, type = 'sine', vol = 0.3, attack = 0.01, glideTo = null) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(freq, start);
        if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, start + dur);
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(vol, start + attack);
        g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        o.connect(g); g.connect(dest);
        o.start(start); o.stop(start + dur + 0.05);
    }

    let noiseBuf = null;
    function noise(dest, start, dur, vol = 0.2, freq = 8000) {
        if (!noiseBuf) {
            noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
            const d = noiseBuf.getChannelData(0);
            for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }
        const s = ctx.createBufferSource(); s.buffer = noiseBuf;
        const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.5;
        const g = ctx.createGain();
        g.gain.setValueAtTime(vol, start);
        g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        s.connect(f); f.connect(g); g.connect(dest);
        s.start(start); s.stop(start + dur + 0.02);
    }

    // ---------- music scheduler ----------
    let loopStart = 0, evIndex = 0;
    function scheduler() {
        if (!musicOn || !ctx) return;
        const ahead = ctx.currentTime + 0.25;
        while (true) {
            if (evIndex >= events.length) { evIndex = 0; loopStart += totalBeats * beat; }
            const e = events[evIndex];
            const at = loopStart + e.t * beat;
            if (at > ahead) break;
            if (at >= ctx.currentTime - 0.05) {
                if (e.kind === 'lead') {
                    tone(musicGain, e.f, at, Math.min(e.d, 0.9), 'triangle', 0.22, 0.01);
                    tone(musicGain, e.f * 2, at, 0.25, 'sine', 0.05, 0.005);
                } else if (e.kind === 'bass') {
                    tone(musicGain, e.f, at, e.d, 'sine', 0.22, 0.02);
                } else {
                    noise(musicGain, at, 0.12, 0.08, 9000);
                    noise(musicGain, at + beat / 2, 0.08, 0.05, 10000);
                }
            }
            evIndex++;
        }
    }

    function startMusic() {
        if (!st.music || musicOn || !ensure()) return;
        musicOn = true;
        loopStart = ctx.currentTime + 0.1; evIndex = 0;
        musicTimer = setInterval(scheduler, 60);
    }
    function stopMusic() {
        musicOn = false;
        clearInterval(musicTimer);
    }

    // ---------- sound effects ----------
    const fx = {
        click: (t) => tone(sfxGain, 660, t, 0.07, 'square', 0.12, 0.003, 990),
        open: (t) => { tone(sfxGain, 440, t, 0.12, 'triangle', 0.2, 0.005, 880); },
        close: (t) => { tone(sfxGain, 700, t, 0.1, 'triangle', 0.18, 0.005, 350); },
        coin: (t) => { tone(sfxGain, 988, t, 0.08, 'square', 0.12); tone(sfxGain, 1319, t + 0.07, 0.18, 'square', 0.12); },
        gem: (t) => { [1319, 1568, 2093].forEach((f, i) => tone(sfxGain, f, t + i * 0.06, 0.2, 'sine', 0.2)); },
        pop: (t) => tone(sfxGain, 300, t, 0.1, 'sine', 0.35, 0.003, 900),
        hit: (t) => { noise(sfxGain, t, 0.12, 0.4, 2000); tone(sfxGain, 220, t, 0.12, 'square', 0.12, 0.003, 110); },
        bad: (t) => { tone(sfxGain, 300, t, 0.25, 'sawtooth', 0.15, 0.005, 120); },
        jump: (t) => tone(sfxGain, 330, t, 0.18, 'square', 0.1, 0.005, 760),
        flap: (t) => noise(sfxGain, t, 0.1, 0.25, 1200),
        flip: (t) => noise(sfxGain, t, 0.06, 0.3, 4000),
        match: (t) => { tone(sfxGain, 784, t, 0.1, 'triangle', 0.2); tone(sfxGain, 1175, t + 0.08, 0.2, 'triangle', 0.2); },
        msg: (t) => { tone(sfxGain, 880, t, 0.08, 'sine', 0.2); tone(sfxGain, 1320, t + 0.09, 0.12, 'sine', 0.2); },
        invite: (t) => { [784, 988, 1175, 1568].forEach((f, i) => tone(sfxGain, f, t + i * 0.1, 0.25, 'triangle', 0.2)); },
        count: (t) => tone(sfxGain, 600, t, 0.15, 'square', 0.12),
        go: (t) => tone(sfxGain, 1200, t, 0.35, 'square', 0.14),
        win: (t) => { [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(sfxGain, f, t + i * 0.11, 0.3, 'triangle', 0.22)); },
        lose: (t) => { [523, 466, 415, 349].forEach((f, i) => tone(sfxGain, f, t + i * 0.16, 0.3, 'triangle', 0.2)); },
        buy: (t) => { [659, 880, 1319].forEach((f, i) => tone(sfxGain, f, t + i * 0.07, 0.25, 'square', 0.12)); noise(sfxGain, t + 0.2, 0.3, 0.1, 9000); },
    };

    function play(name) {
        if (!st.sound || !ensure()) return;
        const f = fx[name];
        if (f) f(ctx.currentTime + 0.01);
    }

    function configure(s) {
        Object.assign(st, s);
        applyVolumes();
        if (st.music) { if (ctx) startMusic(); } else stopMusic();
    }

    // browsers require a user gesture before audio starts
    function unlock() {
        if (!ensure()) return;
        if (st.music) startMusic();
    }
    ['pointerdown', 'keydown'].forEach(ev => window.addEventListener(ev, unlock, { once: false, passive: true }));

    return { play, configure, startMusic, stopMusic };
})();
