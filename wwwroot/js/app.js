(function () {
    'use strict';
    const t = I18N.t;
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => [...r.querySelectorAll(s)];
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = n => Number(n || 0).toLocaleString('en-US').replace(/,/g, ' ');
    const cls = id => String(id || '').replace(/_/g, '-');
    const LOCALES = { bg: 'bg-BG', ru: 'ru-RU', en: 'en-GB' };
    const dateStr = d => new Date(d).toLocaleDateString(LOCALES[I18N.lang()] || 'en-GB');
    const timeStr = d => new Date(d).toLocaleTimeString(LOCALES[I18N.lang()] || 'en-GB', { hour: '2-digit', minute: '2-digit' });

    // ================= SETTINGS =================
    function guessLang() {
        const l = (navigator.language || 'bg').slice(0, 2);
        return ['bg', 'ru', 'en'].includes(l) ? l : 'bg';
    }
    const DEFAULTS = { music: true, musicVol: 0.4, sound: true, soundVol: 0.7, lang: guessLang(), snow: true, chatNotify: true, confirmExit: true };
    let S = Object.assign({}, DEFAULTS, safeJson(localStorage.getItem('ki_settings')));
    function safeJson(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }
    function saveSettings() {
        localStorage.setItem('ki_settings', JSON.stringify(S));
        Sound.configure(S);
    }

    // ================= STATE =================
    const A = {
        token: localStorage.getItem('ki_token'),
        me: null,
        shop: null,
        friends: { friends: [], incoming: [], outgoing: [] },
        groups: [],
        game: localStorage.getItem('ki_game') || 'gifts',
        sideOpen: false,
        sideTab: 'profile',
        chatConv: null,
        groupView: null,
        msgs: {},
        unread: {},
        typing: {},
        ws: null,
        wsRetry: 0,
        cur: null,
        outgoingInvite: null,
        lastOpponent: null,
    };

    // ================= API =================
    class ApiError extends Error { constructor(code) { super(code); this.code = code; } }
    async function api(method, url, body) {
        let r;
        try {
            r = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json', ...(A.token ? { Authorization: 'Bearer ' + A.token } : {}) },
                body: body !== undefined ? JSON.stringify(body) : undefined,
            });
        } catch { throw new ApiError('network'); }
        let data = null;
        try { data = await r.json(); } catch { }
        if (!r.ok) {
            const code = (data && data.error) || 'server_error';
            if (r.status === 401 && code === 'unauthorized') { logoutLocal(); }
            throw new ApiError(code);
        }
        return data;
    }
    const errText = e => t('err.' + (e && e.code ? e.code : 'server_error'));

    // ================= UI HELPERS =================
    function toast(text, kind = '', onClick) {
        const el = document.createElement('div');
        el.className = 'toast ' + kind;
        el.textContent = text;
        if (onClick) el.addEventListener('click', onClick);
        $('#toasts').appendChild(el);
        setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, 3200);
    }

    const modals = {};
    function openModal({ id = 'm' + Math.random(), title = '', body = '', foot = '', size = '', onClose, closable = true } = {}) {
        closeModal(id);
        const back = document.createElement('div');
        back.className = 'modal-back';
        back.innerHTML = `<div class="modal panel ${size}">
            <div class="modal-head"><h2>${title}</h2>${closable ? '<button class="btn3d btn-red icon-btn sm" data-x>✕</button>' : ''}</div>
            <div class="modal-body">${body}</div>
            ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
        </div>`;
        $('#modal-root').appendChild(back);
        const m = { id, el: back, onClose, close: () => closeModal(id) };
        modals[id] = m;
        if (closable) {
            back.querySelector('[data-x]').addEventListener('click', () => { Sound.play('close'); closeModal(id); });
            back.addEventListener('pointerdown', e => { if (e.target === back) closeModal(id); });
        }
        Sound.play('open');
        return m;
    }
    function closeModal(id) {
        const m = modals[id];
        if (!m) return;
        delete modals[id];
        m.el.remove();
        if (m.onClose) m.onClose();
    }
    function closeAllModals() { Object.keys(modals).forEach(closeModal); }

    function confirmBox(text, { ok = t('common.yes'), cancel = t('common.cancel'), danger = false } = {}) {
        return new Promise(res => {
            let done = false;
            const m = openModal({
                id: 'confirm', title: t('common.confirm'), size: '',
                body: `<div class="modal-text">${esc(text)}</div>`,
                foot: `<button class="btn3d btn-gray" data-no>${esc(cancel)}</button><button class="btn3d ${danger ? 'btn-red' : 'btn-green'}" data-yes>${esc(ok)}</button>`,
                onClose: () => { if (!done) res(false); },
            });
            m.el.querySelector('[data-yes]').onclick = () => { done = true; m.close(); res(true); };
            m.el.querySelector('[data-no]').onclick = () => { done = true; m.close(); res(false); };
        });
    }

    function frameCls(u) { return cls((u.equipped && u.equipped.frame) || 'fr_basic'); }
    function ncCls(u) { return cls((u.equipped && u.equipped.namecolor) || 'nc_white'); }
    function avaHtml(u, size = 56, online) {
        const dot = online === undefined ? '' : `<i class="dot ${online ? 'on' : ''}"></i>`;
        return `<div class="ava ${frameCls(u)}" style="--s:${size}px">${esc(u.avatar || '🎅')}${dot}</div>`;
    }
    function nameHtml(u) { return `<span class="${ncCls(u)}">${esc(u.username || t('common.deletedUser'))}</span>`; }
    function titleText(u) {
        const ti = u.equipped && u.equipped.title;
        return ti && ti !== 'ti_none' ? t('item.' + ti) : '';
    }

    function flyTo(emoji, targetSel, fromEl) {
        const target = $(targetSel);
        if (!target) return;
        const tr = target.getBoundingClientRect();
        const fr = fromEl ? fromEl.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
        for (let i = 0; i < 6; i++) {
            const f = document.createElement('div');
            f.className = 'fly'; f.innerHTML = emoji;
            f.style.left = (fr.left + fr.width / 2 + (Math.random() - .5) * 80) + 'px';
            f.style.top = (fr.top + fr.height / 2 + (Math.random() - .5) * 60) + 'px';
            document.body.appendChild(f);
            setTimeout(() => {
                f.style.transform = `translate(${tr.left - parseFloat(f.style.left)}px, ${tr.top - parseFloat(f.style.top)}px) scale(.5)`;
                f.style.opacity = '.2';
            }, 30 + i * 60);
            setTimeout(() => f.remove(), 1100 + i * 60);
        }
    }

    // ================= I18N APPLY =================
    function applyI18n() {
        I18N.set(S.lang);
        document.documentElement.lang = S.lang;
        document.title = t('app.title');
        $$('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
        $$('[data-i18n-title]').forEach(el => { el.title = t(el.dataset.i18nTitle); });
        $$('[data-i18n-ph]').forEach(el => { el.placeholder = t(el.dataset.i18nPh); });
        renderLangRow($('#auth-lang'));
        if (A.me) { renderLobby(); if (A.sideOpen) renderSide(); }
    }

    function renderLangRow(el) {
        if (!el) return;
        el.innerHTML = I18N.langs.map(l => `<button class="lang-btn ${S.lang === l.id ? 'active' : ''}" data-lang="${l.id}">${l.name}</button>`).join('');
        $$('[data-lang]', el).forEach(b => b.onclick = () => { S.lang = b.dataset.lang; saveSettings(); applyI18n(); Sound.play('click'); });
    }

    // ================= SNOW =================
    const snow = (function () {
        const cv = $('#snow'), ctx = cv.getContext('2d');
        let flakes = [], running = false;
        function resize() {
            cv.width = innerWidth; cv.height = innerHeight;
            const n = Math.round(innerWidth * innerHeight / 9000);
            flakes = Array.from({ length: Math.min(220, n) }, () => mk(true));
        }
        function mk(any) { return { x: Math.random() * innerWidth, y: any ? Math.random() * innerHeight : -10, r: Math.random() * 3 + 1, s: Math.random() * 40 + 25, w: Math.random() * 6.28 }; }
        let last = performance.now();
        function frame(now) {
            if (!running) return;
            const dt = Math.min(0.05, (now - last) / 1000); last = now;
            ctx.clearRect(0, 0, cv.width, cv.height);
            ctx.fillStyle = 'rgba(255,255,255,.85)';
            ctx.beginPath();
            for (const f of flakes) {
                f.y += f.s * dt; f.w += dt; f.x += Math.sin(f.w) * 15 * dt;
                if (f.y > cv.height + 5) Object.assign(f, mk(false));
                ctx.moveTo(f.x, f.y); ctx.arc(f.x, f.y, f.r, 0, 6.283);
            }
            ctx.fill();
            requestAnimationFrame(frame);
        }
        window.addEventListener('resize', resize);
        resize();
        return {
            set(on) {
                if (on && !running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
                if (!on) { running = false; ctx.clearRect(0, 0, cv.width, cv.height); }
            },
        };
    })();

    // ================= AUTH =================
    let authMode = 'login';
    function setAuthMode(m) {
        authMode = m;
        $$('[data-auth-tab]').forEach(b => b.classList.toggle('active', b.dataset.authTab === m));
        $('#auth-pass2-wrap').hidden = m !== 'register';
        $('#auth-hint').hidden = m !== 'register';
        const sub = $('#auth-submit');
        sub.dataset.i18n = m === 'login' ? 'auth.login' : 'auth.createAccount';
        sub.textContent = t(sub.dataset.i18n);
        $('#auth-pass').autocomplete = m === 'login' ? 'current-password' : 'new-password';
        $('#auth-error').textContent = '';
    }
    function showAuth() {
        $('#lobby').classList.add('hidden');
        $('#game-screen').classList.add('hidden');
        $('#auth').classList.remove('hidden');
        closeSide(true);
        setAuthMode(authMode);
    }

    async function submitAuth(e) {
        e.preventDefault();
        const username = $('#auth-user').value.trim();
        const password = $('#auth-pass').value;
        const err = $('#auth-error');
        err.textContent = '';
        if (authMode === 'register' && password !== $('#auth-pass2').value) { err.textContent = t('err.password_mismatch'); return; }
        const btn = $('#auth-submit');
        btn.disabled = true;
        try {
            const r = await api('POST', authMode === 'login' ? '/api/login' : '/api/register', { username, password });
            A.token = r.token;
            localStorage.setItem('ki_token', r.token);
            A.me = r.me;
            $('#auth-pass').value = ''; $('#auth-pass2').value = '';
            enterLobby();
            if (authMode === 'register') welcomeModal();
        } catch (ex) {
            err.textContent = errText(ex);
            Sound.play('bad');
        } finally { btn.disabled = false; }
    }

    function welcomeModal() {
        const m = openModal({
            id: 'welcome', title: t('welcome.title'),
            body: `<div class="result-big">
                <div style="font-size:80px">🎄</div>
                <div class="modal-text">${esc(t('welcome.text', { name: A.me.username }))}</div>
                <div class="res-score" style="margin-top:14px">${t('welcome.yourId')}</div>
                <div class="p-id" style="font-size:30px">#${A.me.number}</div>
                <p class="muted">${t('welcome.idHint')}</p>
                <div class="reward-row"><div class="reward"><span><i class="coin"></i></span><b>${fmt(A.me.coins)}</b></div><div class="reward"><span>💎</span><b>${fmt(A.me.gems)}</b></div></div>
            </div>`,
            foot: `<button class="btn3d btn-yellow btn-big" data-go>${t('welcome.go')}</button>`,
        });
        m.el.querySelector('[data-go]').onclick = () => m.close();
    }

    async function logout() {
        try { await api('POST', '/api/logout'); } catch { }
        logoutLocal();
    }
    function logoutLocal() {
        A.token = null; A.me = null;
        localStorage.removeItem('ki_token');
        if (A.ws) { const w = A.ws; A.ws = null; w.close(); }
        if (A.cur) destroyGame();
        A.msgs = {}; A.unread = {}; A.chatConv = null; A.groupView = null;
        closeAllModals();
        showAuth();
    }

    // ================= LOBBY =================
    function enterLobby() {
        $('#auth').classList.add('hidden');
        $('#lobby').classList.remove('hidden');
        renderLobby();
        connectWS();
        loadFriends(); loadGroups(); loadShop();
        handleCheckoutReturn();
    }

    // Back from Stripe: /?checkout=success&session_id=cs_... or /?checkout=cancel
    async function handleCheckoutReturn() {
        const q = new URLSearchParams(location.search);
        const state = q.get('checkout');
        if (!state) return;
        const sessionId = q.get('session_id');
        history.replaceState(null, '', location.pathname);
        if (state === 'cancel') { toast(t('shop.payCancelled'), 'err'); return; }
        if (state !== 'success' || !sessionId) return;
        // the webhook usually credits first; verify asks Stripe directly as a backup
        for (let i = 0; i < 6; i++) {
            try {
                const r = await api('POST', '/api/gems/verify', { sessionId });
                if (r.status === 'completed') {
                    setMe(r.me);
                    if (!A.creditedSessions) A.creditedSessions = new Set();
                    if (!A.creditedSessions.has(sessionId) && Date.now() - (A.lastGemToast || 0) > 15000) {
                        A.creditedSessions.add(sessionId);
                        Sound.play('gem'); flyTo('💎', '.cur-gems');
                        toast(t('shop.paySuccess', { n: fmt(r.gems) }), 'gold');
                    }
                    return;
                }
            } catch (e) { toast(errText(e), 'err'); return; }
            await new Promise(res => setTimeout(res, 2000));
        }
        toast(t('shop.payPending'));
    }

    function setMe(me) {
        const old = A.me;
        A.me = me;
        if (old) {
            if (me.coins > old.coins) bump('.cur-coins');
            if (me.gems > old.gems) bump('.cur-gems');
        }
        renderLobby();
        if (A.sideOpen && A.sideTab === 'profile') renderSide();
    }
    function bump(sel) { const el = $(sel); if (!el) return; el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }

    function renderLobby() {
        const me = A.me;
        if (!me) return;
        document.body.className = cls(me.equipped.background || 'bg_snow');
        $('#coins').textContent = fmt(me.coins);
        $('#gems').textContent = fmt(me.gems);
        $('#trophies').textContent = fmt(me.trophies);
        $('#player-badge').innerHTML = `${avaHtml(me, 52)}
            <div class="pb-info">
                <div class="pb-name">${nameHtml(me)}</div>
                <div class="pb-level"><div class="lvl-star">${me.level}</div><div class="xp-bar"><i style="width:${Math.round(me.levelXp / me.levelNeed * 100)}%"></i></div></div>
            </div>`;
        $('#stage-title').textContent = titleText(me);
        $('#stage-name').innerHTML = nameHtml(me);
        $('#hero').textContent = me.avatar;
        const g = Games.get(A.game) || Games.list[0];
        const mc = $('#mode-card');
        mc.style.setProperty('--gc', g.color);
        mc.innerHTML = `<span class="mc-ico">${g.icon}</span><span class="mc-txt"><small>${t('play.selected')}</small><b class="otxt">${t('game.' + g.id + '.name')}</b></span><span class="mc-change">${t('play.change')}</span>`;
        $('#daily-badge').classList.toggle('hidden', !me.dailyAvailable);
        renderCountdown();
        renderBadges();
    }

    function renderCountdown() {
        const now = new Date();
        let xmas = new Date(now.getFullYear(), 11, 25);
        const el = $('#countdown');
        if (now.getMonth() === 11 && (now.getDate() === 25 || now.getDate() === 26)) { el.textContent = '🎄 ' + t('countdown.today'); return; }
        if (now > xmas) xmas = new Date(now.getFullYear() + 1, 11, 25);
        const days = Math.ceil((xmas - now) / 86400000);
        el.textContent = '🎅 ' + t('countdown.days', { n: days });
    }

    function renderBadges() {
        const unread = Object.values(A.unread).reduce((a, b) => a + b, 0);
        const inc = A.friends.incoming.length;
        const setB = (sel, n) => { const el = $(sel); if (!el) return; el.textContent = n > 99 ? '99+' : n; el.classList.toggle('hidden', !n); };
        setB('#chat-badge', unread);
        setB('#friends-badge', inc);
        setB('#menu-badge', unread + inc);
        $$('.side-tab').forEach(b => {
            const n = b.dataset.tab === 'chat' ? unread : b.dataset.tab === 'friends' ? inc : 0;
            let bd = b.querySelector('.badge');
            if (n) { if (!bd) { bd = document.createElement('span'); bd.className = 'badge'; b.appendChild(bd); } bd.textContent = n; }
            else if (bd) bd.remove();
        });
    }

    async function loadFriends() {
        try { A.friends = await api('GET', '/api/friends'); } catch { }
        renderBadges();
        if (A.sideOpen && ['friends', 'chat', 'groups'].includes(A.sideTab)) renderSide();
        if (modals.friendPick) friendPicker();
    }
    async function loadGroups() {
        try { A.groups = await api('GET', '/api/groups'); } catch { }
        if (A.groupView && !A.groups.find(g => g.id === A.groupView)) A.groupView = null;
        if (A.chatConv && A.chatConv.startsWith('g:') && !A.groups.find(g => 'g:' + g.id === A.chatConv)) A.chatConv = null;
        if (A.sideOpen && ['groups', 'chat'].includes(A.sideTab)) renderSide();
    }
    async function loadShop() {
        if (A.shop) return;
        try { A.shop = await api('GET', '/api/shop'); } catch { }
    }

    // ================= SIDE PANEL =================
    const TABS = [
        { id: 'profile', ico: '👤' }, { id: 'friends', ico: '👥' }, { id: 'chat', ico: '💬' },
        { id: 'groups', ico: '🏠' }, { id: 'settings', ico: '⚙️' },
    ];
    function openSide(tab) {
        if (tab) A.sideTab = tab;
        A.sideOpen = true;
        $('#side-panel').classList.add('open');
        $('#side-panel').setAttribute('aria-hidden', 'false');
        $('#side-overlay').classList.remove('hidden');
        Sound.play('open');
        renderSide();
    }
    function closeSide(silent) {
        if (!A.sideOpen) return;
        A.sideOpen = false;
        $('#side-panel').classList.remove('open');
        $('#side-panel').setAttribute('aria-hidden', 'true');
        $('#side-overlay').classList.add('hidden');
        if (!silent) Sound.play('close');
    }
    function renderSide() {
        $('#side-tabs').innerHTML = TABS.map(tb => `<button class="side-tab ${A.sideTab === tb.id ? 'active' : ''}" data-tab="${tb.id}"><span>${tb.ico}</span><em>${t('menu.' + tb.id)}</em></button>`).join('');
        $$('.side-tab').forEach(b => b.onclick = () => { A.sideTab = b.dataset.tab; Sound.play('click'); renderSide(); });
        const c = $('#side-content');
        const fn = { profile: sideProfile, friends: sideFriends, chat: sideChat, groups: sideGroups, settings: sideSettings }[A.sideTab];
        c.innerHTML = '';
        c.style.height = '';
        fn(c);
        renderBadges();
    }

    // ---------- PROFILE ----------
    function sideProfile(c) {
        const me = A.me;
        if (!A.shop) loadShop().then(() => { if (A.sideOpen && A.sideTab === 'profile' && A.shop) renderSide(); });
        const best = Games.list.map(g => `<div class="stat"><small>${g.icon} ${t('game.' + g.id + '.name')}</small><b>${fmt(me.best[g.id] || 0)}</b></div>`).join('');
        const avatars = (A.shop ? A.shop.items : []).filter(i => i.cat === 'avatar' && me.owned.includes(i.id));
        c.innerHTML = `
        <div class="sec card">
            <div class="profile-head">
                ${avaHtml(me, 92)}
                <div class="grow">
                    <div class="p-title">${esc(titleText(me))}</div>
                    <div class="p-name">${nameHtml(me)}</div>
                    <div class="p-id">#${me.number} <button class="btn3d btn-blue btn-sm" data-act="copyId">${t('common.copy')}</button></div>
                </div>
            </div>
            ${me.bio ? `<p class="muted" style="margin:10px 0 0">${esc(me.bio)}</p>` : ''}
            <div class="row" style="margin-top:12px"><div class="lvl-star">${me.level}</div><div class="xp-bar"><i style="width:${Math.round(me.levelXp / me.levelNeed * 100)}%"></i></div><span class="muted small">${me.levelXp}/${me.levelNeed} XP</span></div>
        </div>
        <div class="sec">
            <h3 class="sec-title">📊 ${t('profile.stats')}</h3>
            <div class="stats">
                <div class="stat"><small>🏆 ${t('profile.trophies')}</small><b>${fmt(me.trophies)}</b></div>
                <div class="stat"><small><i class="coin"></i> ${t('profile.coinsEarned')}</small><b>${fmt(me.totalCoinsEarned)}</b></div>
                <div class="stat"><small>🎮 ${t('profile.games')}</small><b>${fmt(me.gamesPlayed)}</b></div>
                <div class="stat"><small>🥇 ${t('profile.wins')}</small><b>${fmt(me.wins)}</b></div>
                <div class="stat"><small>👥 ${t('profile.mpGames')}</small><b>${fmt(me.multiplayerGames)}</b></div>
                <div class="stat"><small>📅 ${t('profile.since')}</small><b style="font-size:16px">${dateStr(me.createdAt)}</b></div>
            </div>
            <h3 class="sec-title" style="margin-top:14px">⭐ ${t('profile.best')}</h3>
            <div class="stats">${best}</div>
        </div>
        <div class="sec card">
            <h3 class="sec-title">✏️ ${t('profile.edit')}</h3>
            <label class="field"><span>${t('auth.username')}</span><input id="pf-name" maxlength="16" value="${esc(me.username)}"></label>
            <label class="field"><span>${t('profile.bio')}</span><textarea id="pf-bio" maxlength="120" placeholder="${esc(t('profile.bioPh'))}">${esc(me.bio)}</textarea></label>
            <div class="field"><span>${t('profile.avatar')}</span>
                <div class="ava-pick">${avatars.map(a => `<div class="ava ${frameCls(me)} ${me.equipped.avatar === a.id ? 'sel' : ''}" data-ava="${a.id}">${a.value}</div>`).join('')}</div>
                <p class="muted small">${t('profile.moreAvatars')}</p>
            </div>
            <div class="form-error" id="pf-err"></div>
            <button class="btn3d btn-green w100" data-act="saveProfile">💾 ${t('common.save')}</button>
        </div>
        <div class="sec card">
            <h3 class="sec-title">🔒 ${t('profile.changePass')}</h3>
            <label class="field"><span>${t('profile.oldPass')}</span><input type="password" id="pw-old" autocomplete="current-password"></label>
            <label class="field"><span>${t('profile.newPass')}</span><input type="password" id="pw-new" autocomplete="new-password"></label>
            <label class="field"><span>${t('auth.password2')}</span><input type="password" id="pw-new2" autocomplete="new-password"></label>
            <div class="form-error" id="pw-err"></div>
            <button class="btn3d btn-blue w100" data-act="changePass">${t('profile.changePass')}</button>
        </div>
        <div class="sec card" style="border-color:#c41f2c">
            <h3 class="sec-title">⚠️ ${t('profile.danger')}</h3>
            <div class="row wrap">
                <button class="btn3d btn-gray grow" data-act="logout">🚪 ${t('profile.logout')}</button>
                <button class="btn3d btn-red grow" data-act="deleteAcc">🗑️ ${t('profile.delete')}</button>
            </div>
        </div>`;
        let pickedAva = me.equipped.avatar;
        $$('[data-ava]', c).forEach(el => el.onclick = () => {
            pickedAva = el.dataset.ava;
            $$('[data-ava]', c).forEach(x => x.classList.toggle('sel', x === el));
            Sound.play('click');
        });
        bindActs(c, {
            copyId: () => { navigator.clipboard?.writeText(String(me.number)); toast(t('common.copied'), 'ok'); },
            saveProfile: async () => {
                try {
                    const r = await api('PUT', '/api/me', { username: $('#pf-name').value.trim(), bio: $('#pf-bio').value, avatar: pickedAva });
                    setMe(r); toast(t('profile.saved'), 'ok'); Sound.play('buy');
                } catch (e) { $('#pf-err').textContent = errText(e); Sound.play('bad'); }
            },
            changePass: async () => {
                const n1 = $('#pw-new').value, n2 = $('#pw-new2').value;
                if (n1 !== n2) { $('#pw-err').textContent = t('err.password_mismatch'); return; }
                try {
                    const r = await api('POST', '/api/me/password', { oldPassword: $('#pw-old').value, newPassword: n1 });
                    A.token = r.token; localStorage.setItem('ki_token', r.token);
                    if (A.ws) { const w = A.ws; A.ws = null; w.close(); connectWS(); }
                    toast(t('profile.passChanged'), 'ok'); renderSide();
                } catch (e) { $('#pw-err').textContent = errText(e); Sound.play('bad'); }
            },
            logout: async () => { if (await confirmBox(t('profile.logoutQ'))) logout(); },
            deleteAcc: deleteAccount,
        });
    }

    function deleteAccount() {
        const m = openModal({
            id: 'delete', title: '🗑️ ' + t('profile.delete'),
            body: `<div class="modal-text">${t('profile.deleteWarn')}</div>
                <label class="field"><span>${t('auth.password')}</span><input type="password" id="del-pass" autocomplete="current-password"></label>
                <div class="form-error" id="del-err"></div>`,
            foot: `<button class="btn3d btn-gray" data-no>${t('common.cancel')}</button><button class="btn3d btn-red" data-yes>${t('profile.deleteForever')}</button>`,
        });
        m.el.querySelector('[data-no]').onclick = () => m.close();
        m.el.querySelector('[data-yes]').onclick = async () => {
            try {
                await api('DELETE', '/api/me', { password: $('#del-pass').value });
                m.close();
                logoutLocal();
                toast(t('profile.deleted'), 'ok');
            } catch (e) { $('#del-err').textContent = errText(e); Sound.play('bad'); }
        };
    }

    function bindActs(root, map) {
        $$('[data-act]', root).forEach(el => {
            const fn = map[el.dataset.act];
            if (fn) el.addEventListener('click', ev => { ev.stopPropagation(); Sound.play('click'); fn(el, ev); });
        });
    }

    // ---------- FRIENDS ----------
    function friendRow(f, actions) {
        return `<div class="list-item">
            <div data-profile="${f.number}" style="cursor:pointer">${avaHtml(f, 46, f.online)}</div>
            <div class="li-main" data-profile="${f.number}" style="cursor:pointer">
                <div class="li-name ellip">${nameHtml(f)}</div>
                <div class="li-sub">🏆 ${fmt(f.trophies)} · ${t('common.level')} ${f.level} · ${f.online ? '<span style="color:#56e36b">' + t('common.online') + '</span>' : t('common.offline')}</div>
            </div>
            <div class="li-actions">${actions}</div>
        </div>`;
    }

    function sideFriends(c) {
        const F = A.friends;
        const sorted = F.friends.slice().sort((a, b) => (b.online - a.online) || a.username.localeCompare(b.username));
        c.innerHTML = `
        <div class="sec card">
            <h3 class="sec-title">🆔 ${t('friends.yourId')}</h3>
            <div class="row between"><div class="p-id" style="font-size:24px;margin:0">#${A.me.number}</div><button class="btn3d btn-blue btn-sm" data-act="copyId">${t('common.copy')}</button></div>
            <p class="muted small" style="margin:8px 0 0">${t('friends.idHint')}</p>
        </div>
        <div class="sec card">
            <h3 class="sec-title">➕ ${t('friends.add')}</h3>
            <div class="row"><input id="add-num" inputmode="numeric" maxlength="9" placeholder="${t('friends.addPh')}"><button class="btn3d btn-green" data-act="addFriend">${t('friends.send')}</button></div>
        </div>
        ${F.incoming.length ? `<div class="sec"><h3 class="sec-title">📨 ${t('friends.requests')} (${F.incoming.length})</h3>
            ${F.incoming.map(f => friendRow(f, `<button class="btn3d btn-green btn-sm" data-act="accept" data-id="${f.id}">✔</button><button class="btn3d btn-red btn-sm" data-act="decline" data-id="${f.id}">✕</button>`)).join('')}</div>` : ''}
        <div class="sec"><h3 class="sec-title">👥 ${t('friends.list')} (${F.friends.length})</h3>
            ${sorted.length ? sorted.map(f => friendRow(f, `
                <button class="btn3d btn-blue btn-sm" data-act="chat" data-id="${f.id}" title="${t('menu.chat')}">💬</button>
                <button class="btn3d btn-yellow btn-sm" data-act="invite" data-id="${f.id}" title="${t('play.withFriend')}" ${f.online ? '' : 'disabled'}>🎮</button>
                <button class="btn3d btn-red btn-sm" data-act="remove" data-id="${f.id}" title="${t('friends.remove')}">🗑️</button>`)).join('')
                : `<div class="empty"><span>⛄</span>${t('friends.none')}</div>`}
        </div>
        ${F.outgoing.length ? `<div class="sec"><h3 class="sec-title">⏳ ${t('friends.pending')}</h3>
            ${F.outgoing.map(f => friendRow(f, `<button class="btn3d btn-gray btn-sm" data-act="cancelReq" data-id="${f.id}">${t('common.cancel')}</button>`)).join('')}</div>` : ''}`;
        const byId = id => F.friends.concat(F.incoming, F.outgoing).find(x => x.id === id);
        bindActs(c, {
            copyId: () => { navigator.clipboard?.writeText(String(A.me.number)); toast(t('common.copied'), 'ok'); },
            addFriend: async () => {
                const n = parseInt(($('#add-num').value || '').replace(/\D/g, ''), 10);
                if (!n) { toast(t('err.user_not_found'), 'err'); return; }
                try {
                    const r = await api('POST', '/api/friends/request', { number: n });
                    toast(r.result === 'accepted' ? t('friends.nowFriends') : t('friends.sent'), 'ok');
                    loadFriends();
                } catch (e) { toast(errText(e), 'err'); Sound.play('bad'); }
            },
            accept: async el => { try { await api('POST', '/api/friends/accept', { userId: el.dataset.id }); Sound.play('coin'); toast(t('friends.nowFriends'), 'ok'); loadFriends(); } catch (e) { toast(errText(e), 'err'); } },
            decline: async el => { try { await api('POST', '/api/friends/decline', { userId: el.dataset.id }); loadFriends(); } catch (e) { toast(errText(e), 'err'); } },
            cancelReq: async el => { try { await api('POST', '/api/friends/decline', { userId: el.dataset.id }); loadFriends(); } catch (e) { toast(errText(e), 'err'); } },
            remove: async el => {
                const f = byId(el.dataset.id);
                if (!(await confirmBox(t('friends.removeQ', { name: f ? f.username : '' }), { danger: true, ok: t('friends.remove') }))) return;
                try { await api('POST', '/api/friends/remove', { userId: el.dataset.id }); loadFriends(); } catch (e) { toast(errText(e), 'err'); }
            },
            chat: el => openChat('dm:' + el.dataset.id),
            invite: el => gamePicker({ inviteTo: el.dataset.id }),
        });
        bindProfileLinks(c);
    }

    function bindProfileLinks(root) {
        $$('[data-profile]', root).forEach(el => el.addEventListener('click', () => viewProfile(+el.dataset.profile)));
    }

    async function viewProfile(number) {
        if (number === A.me.number) { openSide('profile'); return; }
        try {
            const r = await api('GET', '/api/users/' + number);
            const u = r.user;
            const isFriend = A.friends.friends.some(f => f.id === u.id);
            const m = openModal({
                id: 'profile', title: t('profile.player'),
                body: `<div class="profile-head">${avaHtml(u, 92, u.online)}<div class="grow">
                        <div class="p-title">${esc(titleText(u))}</div><div class="p-name">${nameHtml(u)}</div><div class="p-id">#${u.number}</div></div></div>
                    ${u.bio ? `<p class="muted">${esc(u.bio)}</p>` : ''}
                    <div class="stats" style="margin-top:12px">
                        <div class="stat"><small>🏆 ${t('profile.trophies')}</small><b>${fmt(u.trophies)}</b></div>
                        <div class="stat"><small>⭐ ${t('common.level')}</small><b>${u.level}</b></div>
                        <div class="stat"><small>🎮 ${t('profile.games')}</small><b>${fmt(r.gamesPlayed)}</b></div>
                        <div class="stat"><small>🥇 ${t('profile.wins')}</small><b>${fmt(r.wins)}</b></div>
                    </div>`,
                foot: isFriend
                    ? `<button class="btn3d btn-blue" data-chat>💬 ${t('menu.chat')}</button><button class="btn3d btn-yellow" data-inv ${u.online ? '' : 'disabled'}>🎮 ${t('play.withFriend')}</button>`
                    : `<button class="btn3d btn-green" data-add>➕ ${t('friends.add')}</button>`,
            });
            const q = s => m.el.querySelector(s);
            if (q('[data-chat]')) q('[data-chat]').onclick = () => { m.close(); openChat('dm:' + u.id); };
            if (q('[data-inv]')) q('[data-inv]').onclick = () => { m.close(); gamePicker({ inviteTo: u.id }); };
            if (q('[data-add]')) q('[data-add]').onclick = async () => {
                try { const x = await api('POST', '/api/friends/request', { number: u.number }); toast(x.result === 'accepted' ? t('friends.nowFriends') : t('friends.sent'), 'ok'); m.close(); loadFriends(); }
                catch (e) { toast(errText(e), 'err'); }
            };
        } catch (e) { toast(errText(e), 'err'); }
    }

    // ---------- CHAT ----------
    function convInfo(conv) {
        if (conv.startsWith('dm:')) {
            const f = A.friends.friends.find(x => x.id === conv.slice(3));
            return f ? { name: nameHtml(f), plain: f.username, ava: avaHtml(f, 46, f.online), friend: f } : null;
        }
        const g = A.groups.find(x => 'g:' + x.id === conv);
        return g ? { name: esc(g.name), plain: g.name, ava: `<div class="ava" style="--s:46px">${esc(g.icon)}</div>`, group: g } : null;
    }

    function openChat(conv) {
        A.chatConv = conv;
        A.unread[conv] = 0;
        openSide('chat');
    }

    function sideChat(c) {
        if (A.chatConv && convInfo(A.chatConv)) return chatView(c, A.chatConv);
        A.chatConv = null;
        const convs = A.friends.friends.map(f => 'dm:' + f.id).concat(A.groups.map(g => 'g:' + g.id));
        convs.sort((a, b) => (A.unread[b] || 0) - (A.unread[a] || 0));
        c.innerHTML = `<div class="sec"><h3 class="sec-title">💬 ${t('chat.title')}</h3>
            ${convs.length ? convs.map(cv => {
            const i = convInfo(cv);
            const n = A.unread[cv] || 0;
            return `<div class="list-item" data-conv="${cv}" style="cursor:pointer">${i.ava}<div class="li-main"><div class="li-name ellip">${i.name}</div>
                    <div class="li-sub">${i.group ? '🏠 ' + t('chat.group') + ' · ' + i.group.members.length + ' ' + t('groups.members') : '👤 ' + t('chat.private')}</div></div>
                    ${n ? `<span class="badge" style="position:static">${n}</span>` : ''}</div>`;
        }).join('') : `<div class="empty"><span>💬</span>${t('chat.none')}</div>`}</div>`;
        $$('[data-conv]', c).forEach(el => el.onclick = () => { Sound.play('click'); openChat(el.dataset.conv); });
    }

    async function chatView(c, conv) {
        const info = convInfo(conv);
        c.innerHTML = `<div class="chat-view">
            <div class="chat-head">
                <button class="btn3d btn-gray btn-sm" data-act="back">◀</button>
                ${info.ava}<div class="grow"><div class="li-name ellip">${info.name}</div>
                <div class="li-sub">${info.group ? info.group.members.length + ' ' + t('groups.members') : (info.friend.online ? t('common.online') : t('common.offline'))}</div></div>
                ${info.friend ? `<button class="btn3d btn-yellow btn-sm" data-act="inv" ${info.friend.online ? '' : 'disabled'}>🎮</button>` : `<button class="btn3d btn-blue btn-sm" data-act="ginfo">⚙️</button>`}
            </div>
            <div class="chat-msgs" id="chat-msgs"><div class="empty"><span>⏳</span></div></div>
            <div class="typing" id="typing"></div>
            <form class="chat-input" id="chat-form"><input id="chat-text" maxlength="500" autocomplete="off" placeholder="${t('chat.placeholder')}"><button class="btn3d btn-green" type="submit">➤</button></form>
        </div>`;
        c.style.height = '100%';
        bindActs(c, {
            back: () => { A.chatConv = null; c.style.height = ''; renderSide(); },
            inv: () => gamePicker({ inviteTo: info.friend.id }),
            ginfo: () => { A.groupView = info.group.id; A.sideTab = 'groups'; c.style.height = ''; renderSide(); },
        });
        let lastTyping = 0;
        const input = $('#chat-text');
        input.addEventListener('input', () => {
            if (Date.now() - lastTyping > 2500) { lastTyping = Date.now(); wsSend({ t: 'typing', conv }, true); }
        });
        $('#chat-form').onsubmit = e => {
            e.preventDefault();
            const text = input.value.trim();
            if (!text) return;
            if (wsSend({ t: 'chat', conv, text })) input.value = '';
        };
        if (!A.msgs[conv]) {
            try { A.msgs[conv] = await api('GET', '/api/messages?conv=' + encodeURIComponent(conv)); }
            catch (e) { A.msgs[conv] = []; toast(errText(e), 'err'); }
        }
        if (A.chatConv !== conv || A.sideTab !== 'chat') return;
        renderMsgs();
        setTimeout(() => input.focus(), 50);
    }

    function sysText(text) {
        const [kind, a, b] = text.slice(1).split('|');
        return t('sys.' + kind, { a: a || '', b: b || '' });
    }
    function msgHtml(m) {
        if (m.from === 'system') return `<div class="msg-sys">${esc(sysText(m.text))}</div>`;
        const mine = m.from === A.me.id;
        const u = { avatar: m.fromAvatar, username: m.fromName, equipped: { namecolor: m.fromColor } };
        return `<div class="msg ${mine ? 'mine' : ''}">${avaHtml(u, 34)}<div class="msg-bubble">${!mine && m.conv.startsWith('g:') ? `<small>${esc(m.fromName || t('common.deletedUser'))}</small>` : ''}${esc(m.text)}<time>${timeStr(m.time)}</time></div></div>`;
    }
    function renderMsgs() {
        const box = $('#chat-msgs');
        if (!box) return;
        const list = A.msgs[A.chatConv] || [];
        box.innerHTML = list.length ? list.map(msgHtml).join('') : `<div class="empty"><span>👋</span>${t('chat.empty')}</div>`;
        box.scrollTop = box.scrollHeight;
    }

    function onChat(msg) {
        const conv = msg.conv;
        if (A.msgs[conv]) A.msgs[conv].push(msg);
        const viewing = A.sideOpen && A.sideTab === 'chat' && A.chatConv === conv;
        if (viewing) {
            const box = $('#chat-msgs');
            if (box) {
                if (box.querySelector('.empty')) box.innerHTML = '';
                box.insertAdjacentHTML('beforeend', msgHtml(msg));
                box.scrollTop = box.scrollHeight;
            }
            const ty = $('#typing'); if (ty) ty.textContent = '';
        } else if (msg.from !== A.me.id) {
            A.unread[conv] = (A.unread[conv] || 0) + 1;
            renderBadges();
            if (A.sideOpen && A.sideTab === 'chat' && !A.chatConv) renderSide();
            if (S.chatNotify && !A.cur) {
                const info = convInfo(conv);
                Sound.play('msg');
                toast(`💬 ${msg.fromName}${info && info.group ? ' (' + info.plain + ')' : ''}: ${msg.text.slice(0, 60)}`, '', () => openChat(conv));
            }
        }
    }

    // ---------- GROUPS ----------
    const GROUP_ICONS = ['🎄', '🎅', '⛄', '🎁', '❄️', '🦌', '🔔', '⭐', '🍪', '🕯️', '🧦', '🍭'];
    function sideGroups(c) {
        if (A.groupView) {
            const g = A.groups.find(x => x.id === A.groupView);
            if (g) return groupDetail(c, g);
            A.groupView = null;
        }
        let icon = '🎄';
        c.innerHTML = `
        <div class="sec card">
            <h3 class="sec-title">➕ ${t('groups.create')}</h3>
            <label class="field"><span>${t('groups.name')}</span><input id="g-name" maxlength="30" placeholder="${t('groups.namePh')}"></label>
            <div class="field"><span>${t('groups.icon')}</span><div class="ava-pick" id="g-icons">${GROUP_ICONS.map(i => `<div class="ava ${i === icon ? 'sel' : ''}" style="--s:44px" data-icon="${i}">${i}</div>`).join('')}</div></div>
            <button class="btn3d btn-green w100" data-act="create">${t('groups.createBtn')}</button>
        </div>
        <div class="sec"><h3 class="sec-title">🏠 ${t('groups.mine')} (${A.groups.length})</h3>
            ${A.groups.length ? A.groups.map(g => `<div class="list-item" data-g="${g.id}" style="cursor:pointer">
                <div class="ava" style="--s:46px">${esc(g.icon)}</div>
                <div class="li-main"><div class="li-name ellip">${esc(g.name)} ${roleBadge(g, A.me.id)}</div><div class="li-sub">${g.members.length} ${t('groups.members')} · ${g.members.filter(m => m.online).length} ${t('common.online')}</div></div>
                <button class="btn3d btn-blue btn-sm" data-chatg="${g.id}">💬</button></div>`).join('')
                : `<div class="empty"><span>🏠</span>${t('groups.none')}</div>`}
        </div>`;
        $$('[data-icon]', c).forEach(el => el.onclick = () => { icon = el.dataset.icon; $$('[data-icon]', c).forEach(x => x.classList.toggle('sel', x === el)); Sound.play('click'); });
        $$('[data-g]', c).forEach(el => el.onclick = () => { A.groupView = el.dataset.g; Sound.play('click'); renderSide(); });
        $$('[data-chatg]', c).forEach(el => el.onclick = e => { e.stopPropagation(); openChat('g:' + el.dataset.chatg); });
        bindActs(c, {
            create: async () => {
                try {
                    const g = await api('POST', '/api/groups', { name: $('#g-name').value, icon });
                    toast(t('groups.created'), 'ok'); Sound.play('buy');
                    A.groupView = g.id;
                    await loadGroups();
                } catch (e) { toast(errText(e), 'err'); Sound.play('bad'); }
            },
        });
    }

    function roleBadge(g, uid) {
        if (g.owner === uid) return `<span class="role owner">${t('groups.owner')}</span>`;
        if (g.admins.includes(uid)) return `<span class="role admin">${t('groups.admin')}</span>`;
        return '';
    }

    function groupDetail(c, g) {
        const me = A.me.id;
        const isOwner = g.owner === me;
        const isAdmin = isOwner || g.admins.includes(me);
        const candidates = A.friends.friends.filter(f => !g.members.some(m => m.id === f.id));
        const members = g.members.slice().sort((a, b) => (b.id === g.owner) - (a.id === g.owner) || g.admins.includes(b.id) - g.admins.includes(a.id));
        c.innerHTML = `
        <div class="sec card">
            <div class="row"><button class="btn3d btn-gray btn-sm" data-act="back">◀</button>
                <div class="ava" style="--s:64px">${esc(g.icon)}</div>
                <div class="grow"><div class="p-name ellip">${esc(g.name)}</div><div class="muted small">${g.members.length}/50 ${t('groups.members')} · ${dateStr(g.createdAt)}</div></div></div>
            <div class="row wrap" style="margin-top:12px">
                <button class="btn3d btn-blue grow" data-act="chat">💬 ${t('groups.openChat')}</button>
                <button class="btn3d btn-gray grow" data-act="leave">🚪 ${t('groups.leave')}</button>
            </div>
        </div>
        ${isAdmin ? `<div class="sec card">
            <h3 class="sec-title">⚙️ ${t('groups.manage')}</h3>
            <label class="field"><span>${t('groups.name')}</span><div class="row"><input id="gd-name" maxlength="30" value="${esc(g.name)}"><button class="btn3d btn-green btn-sm" data-act="rename">💾</button></div></label>
            <div class="field"><span>${t('groups.icon')}</span><div class="ava-pick">${GROUP_ICONS.map(i => `<div class="ava ${i === g.icon ? 'sel' : ''}" style="--s:40px" data-icon="${i}">${i}</div>`).join('')}</div></div>
            <div class="field"><span>${t('groups.addMember')}</span>
                ${candidates.length ? `<div class="row"><select id="gd-add">${candidates.map(f => `<option value="${f.id}">${esc(f.username)} #${f.number}</option>`).join('')}</select><button class="btn3d btn-green btn-sm" data-act="add">➕</button></div>`
                    : `<p class="muted small">${t('groups.noCandidates')}</p>`}
            </div>
            ${isOwner ? `<button class="btn3d btn-red w100" data-act="del">🗑️ ${t('groups.delete')}</button>` : ''}
        </div>` : ''}
        <div class="sec"><h3 class="sec-title">👥 ${t('groups.membersTitle')}</h3>
            ${members.map(m => {
            const privileged = m.id === g.owner || g.admins.includes(m.id);
            let acts = '';
            if (m.id !== me) {
                if (isOwner) {
                    acts += g.admins.includes(m.id)
                        ? `<button class="btn3d btn-gray btn-sm" data-act="demote" data-id="${m.id}" title="${t('groups.demote')}">⬇️</button>`
                        : `<button class="btn3d btn-purple btn-sm" data-act="promote" data-id="${m.id}" title="${t('groups.promote')}">⬆️</button>`;
                    acts += `<button class="btn3d btn-yellow btn-sm" data-act="owner" data-id="${m.id}" title="${t('groups.transfer')}">👑</button>`;
                }
                if (isOwner || (isAdmin && !privileged)) acts += `<button class="btn3d btn-red btn-sm" data-act="kick" data-id="${m.id}" title="${t('groups.kick')}">✕</button>`;
            }
            return `<div class="list-item"><div data-profile="${m.number}" style="cursor:pointer">${avaHtml(m, 42, m.online)}</div>
                    <div class="li-main"><div class="li-name ellip">${nameHtml(m)} ${roleBadge(g, m.id)}</div><div class="li-sub">#${m.number} · 🏆 ${fmt(m.trophies)}</div></div>
                    <div class="li-actions">${acts}</div></div>`;
        }).join('')}
        </div>`;
        const name = id => (g.members.find(m => m.id === id) || {}).username || '';
        $$('[data-icon]', c).forEach(el => el.onclick = async () => {
            try { await api('PUT', '/api/groups/' + g.id, { icon: el.dataset.icon }); Sound.play('click'); } catch (e) { toast(errText(e), 'err'); }
        });
        bindActs(c, {
            back: () => { A.groupView = null; renderSide(); },
            chat: () => openChat('g:' + g.id),
            leave: async () => {
                if (!(await confirmBox(t('groups.leaveQ', { name: g.name }), { danger: true, ok: t('groups.leave') }))) return;
                try { await api('DELETE', `/api/groups/${g.id}/members/${me}`); A.groupView = null; loadGroups(); } catch (e) { toast(errText(e), 'err'); }
            },
            rename: async () => { try { await api('PUT', '/api/groups/' + g.id, { name: $('#gd-name').value }); toast(t('common.saved'), 'ok'); } catch (e) { toast(errText(e), 'err'); } },
            add: async () => { try { await api('POST', `/api/groups/${g.id}/members`, { userId: $('#gd-add').value }); Sound.play('coin'); } catch (e) { toast(errText(e), 'err'); } },
            del: async () => {
                if (!(await confirmBox(t('groups.deleteQ', { name: g.name }), { danger: true, ok: t('groups.delete') }))) return;
                try { await api('DELETE', '/api/groups/' + g.id); A.groupView = null; loadGroups(); } catch (e) { toast(errText(e), 'err'); }
            },
            kick: async el => {
                if (!(await confirmBox(t('groups.kickQ', { name: name(el.dataset.id) }), { danger: true, ok: t('groups.kick') }))) return;
                try { await api('DELETE', `/api/groups/${g.id}/members/${el.dataset.id}`); } catch (e) { toast(errText(e), 'err'); }
            },
            promote: async el => { try { await api('POST', `/api/groups/${g.id}/role`, { userId: el.dataset.id, admin: true }); } catch (e) { toast(errText(e), 'err'); } },
            demote: async el => { try { await api('POST', `/api/groups/${g.id}/role`, { userId: el.dataset.id, admin: false }); } catch (e) { toast(errText(e), 'err'); } },
            owner: async el => {
                if (!(await confirmBox(t('groups.transferQ', { name: name(el.dataset.id) }), { ok: t('groups.transfer') }))) return;
                try { await api('POST', `/api/groups/${g.id}/owner`, { userId: el.dataset.id }); } catch (e) { toast(errText(e), 'err'); }
            },
        });
        bindProfileLinks(c);
    }

    // ---------- SETTINGS ----------
    function sideSettings(c) {
        const tg = (key) => `<button class="toggle ${S[key] ? 'on' : ''}" data-toggle="${key}"></button>`;
        c.innerHTML = `
        <div class="sec"><h3 class="sec-title">🔊 ${t('settings.audio')}</h3>
            <div class="set-row"><b>🎵 ${t('settings.music')}</b><div class="row"><input type="range" min="0" max="1" step="0.05" value="${S.musicVol}" data-range="musicVol">${tg('music')}</div></div>
            <div class="set-row"><b>🔔 ${t('settings.sound')}</b><div class="row"><input type="range" min="0" max="1" step="0.05" value="${S.soundVol}" data-range="soundVol">${tg('sound')}</div></div>
            <div class="set-row"><b>💬 ${t('settings.chatNotify')}</b>${tg('chatNotify')}</div>
        </div>
        <div class="sec"><h3 class="sec-title">🌍 ${t('settings.language')}</h3>
            <div class="seg">${I18N.langs.map(l => `<button class="seg-btn ${S.lang === l.id ? 'active' : ''}" data-setlang="${l.id}">${l.name}</button>`).join('')}</div>
        </div>
        <div class="sec"><h3 class="sec-title">🎨 ${t('settings.graphics')}</h3>
            <div class="set-row"><b>❄️ ${t('settings.snow')}</b>${tg('snow')}</div>
            <div class="set-row"><b>🚪 ${t('settings.confirmExit')}</b>${tg('confirmExit')}</div>
        </div>
        <div class="sec"><h3 class="sec-title">👤 ${t('settings.account')}</h3>
            <div class="row wrap">
                <button class="btn3d btn-blue grow" data-act="profile">✏️ ${t('profile.edit')}</button>
                <button class="btn3d btn-gray grow" data-act="logout">🚪 ${t('profile.logout')}</button>
            </div>
        </div>
        <div class="sec card">
            <h3 class="sec-title">❓ ${t('settings.help')}</h3>
            <p class="muted small" style="margin:0 0 6px">${t('settings.helpText')}</p>
            <div class="row wrap"><button class="btn3d btn-gray btn-sm" data-act="reset">♻️ ${t('settings.reset')}</button></div>
            <p class="muted small" style="margin:10px 0 0">🎄 ${t('app.title')} v1.0 · ${t('settings.musicCredit')}</p>
        </div>`;
        $$('[data-toggle]', c).forEach(el => el.onclick = () => {
            const k = el.dataset.toggle;
            S[k] = !S[k];
            el.classList.toggle('on', S[k]);
            saveSettings();
            if (k === 'snow') snow.set(S.snow);
            Sound.play('click');
        });
        $$('[data-range]', c).forEach(el => el.oninput = () => { S[el.dataset.range] = +el.value; saveSettings(); });
        $$('[data-range="soundVol"]', c).forEach(el => el.onchange = () => Sound.play('coin'));
        $$('[data-setlang]', c).forEach(el => el.onclick = () => { S.lang = el.dataset.setlang; saveSettings(); applyI18n(); Sound.play('click'); });
        bindActs(c, {
            profile: () => { A.sideTab = 'profile'; renderSide(); },
            logout: async () => { if (await confirmBox(t('profile.logoutQ'))) logout(); },
            reset: () => { S = Object.assign({}, DEFAULTS, { lang: S.lang }); saveSettings(); snow.set(S.snow); renderSide(); toast(t('common.saved'), 'ok'); },
        });
    }

    // ================= GAME PICKER / FRIEND PICKER =================
    function gamePicker({ inviteTo } = {}) {
        const friend = inviteTo && A.friends.friends.find(f => f.id === inviteTo);
        const m = openModal({
            id: 'games', size: 'mid',
            title: inviteTo ? `🎮 ${t('invite.chooseGame')}` : `🎮 ${t('play.chooseGame')}`,
            body: `${friend ? `<p class="modal-text" style="margin-top:0">${t('invite.playWith', { name: esc(friend.username) })} <b style="color:#ffd21f">+15% <i class="coin"></i></b></p>` : ''}
                <div class="games-grid">${Games.list.map((g, i) => `<button class="game-tile ${!inviteTo && A.game === g.id ? 'sel' : ''}" style="--gc:${g.color};animation:popin .3s ${i * 0.05}s backwards" data-game="${g.id}">
                <h3>${t('game.' + g.id + '.name')}</h3><p>${t('game.' + g.id + '.desc')}</p><span class="gt-ico">${g.icon}</span>
                <span class="gt-best">⭐ ${fmt(A.me.best[g.id] || 0)}</span></button>`).join('')}</div>`,
        });
        $$('[data-game]', m.el).forEach(b => b.onclick = () => {
            Sound.play('click');
            if (inviteTo) { m.close(); sendInvite(inviteTo, b.dataset.game); return; }
            A.game = b.dataset.game;
            localStorage.setItem('ki_game', A.game);
            m.close();
            renderLobby();
            $('#hero').classList.remove('hop'); void $('#hero').offsetWidth; $('#hero').classList.add('hop');
        });
    }

    function friendPicker() {
        const list = A.friends.friends.slice().sort((a, b) => b.online - a.online);
        const g = Games.get(A.game);
        const m = openModal({
            id: 'friendPick', title: `👥 ${t('play.withFriend')}`,
            body: `<p class="modal-text" style="margin-top:0">${g.icon} ${t('game.' + g.id + '.name')} · <b style="color:#ffd21f">${t('invite.bonus')}</b></p>
                ${list.length ? list.map(f => friendRow(f, `<button class="btn3d btn-yellow btn-sm" data-inv="${f.id}" ${f.online ? '' : 'disabled'}>${t('invite.invite')}</button>`)).join('')
                    : `<div class="empty"><span>⛄</span>${t('friends.none')}</div><button class="btn3d btn-green w100" data-addf>➕ ${t('friends.add')}</button>`}`,
        });
        $$('[data-inv]', m.el).forEach(b => b.onclick = () => { m.close(); sendInvite(b.dataset.inv, A.game); });
        const af = m.el.querySelector('[data-addf]');
        if (af) af.onclick = () => { m.close(); openSide('friends'); };
    }

    // ================= INVITES =================
    function sendInvite(friendId, game) {
        if (wsSend({ t: 'invite', to: friendId, game })) A.lastOpponent = friendId;
    }

    function onWs(msg) {
        switch (msg.t) {
            case 'chat': onChat(msg.msg); break;
            case 'typing': {
                A.typing[msg.conv] = Date.now();
                if (A.chatConv === msg.conv) {
                    const ty = $('#typing');
                    if (ty) { ty.textContent = t('chat.typing', { name: msg.name }); setTimeout(() => { if (Date.now() - A.typing[msg.conv] >= 2900 && $('#typing')) $('#typing').textContent = ''; }, 3000); }
                }
                break;
            }
            case 'presence': {
                const f = A.friends.friends.find(x => x.id === msg.userId);
                if (f) {
                    f.online = msg.online;
                    A.groups.forEach(g => g.members.forEach(mm => { if (mm.id === msg.userId) mm.online = msg.online; }));
                    if (msg.online) toast(`🟢 ${t('friends.cameOnline', { name: f.username })}`);
                    if (A.sideOpen && ['friends', 'chat', 'groups'].includes(A.sideTab) && !(A.sideTab === 'chat' && A.chatConv)) renderSide();
                }
                break;
            }
            case 'friends': loadFriends(); break;
            case 'friendRequest': Sound.play('msg'); toast(`📨 ${t('friends.newRequest', { name: msg.from })}`, 'gold', () => openSide('friends')); loadFriends(); break;
            case 'friendAccepted': Sound.play('coin'); toast(`🤝 ${t('friends.accepted', { name: msg.by })}`, 'ok'); loadFriends(); break;
            case 'groups': loadGroups(); break;
            case 'inviteSent': {
                A.outgoingInvite = msg.matchId;
                const m = openModal({
                    id: 'waitInvite', title: '⏳ ' + t('invite.waiting'), closable: false,
                    body: `<div class="result-big"><div class="vs"><div class="side">${avaHtml(A.me, 70)}<b>${nameHtml(A.me)}</b></div><div class="vs-x">VS</div><div class="side">${avaHtml(msg.to, 70)}<b>${nameHtml(msg.to)}</b></div></div>
                        <p class="modal-text">${Games.get(msg.game).icon} ${t('game.' + msg.game + '.name')}</p><p class="muted">${t('invite.waitingFor', { name: esc(msg.to.username) })}</p></div>`,
                    foot: `<button class="btn3d btn-red" data-c>${t('common.cancel')}</button>`,
                });
                m.el.querySelector('[data-c]').onclick = () => { wsSend({ t: 'cancel', matchId: msg.matchId }); A.outgoingInvite = null; m.close(); };
                break;
            }
            case 'inviteFail': closeModal('waitInvite'); toast(t('invite.fail.' + msg.reason), 'err'); break;
            case 'inviteDeclined': closeModal('waitInvite'); Sound.play('bad'); toast(t('invite.declined', { name: msg.by }), 'err'); break;
            case 'invite': {
                if (A.cur) { wsSend({ t: 'decline', matchId: msg.matchId }, true); return; }
                Sound.play('invite');
                let sec = 30;
                const m = openModal({
                    id: 'inv-' + msg.matchId, title: '🎮 ' + t('invite.title'), closable: false,
                    body: `<div class="result-big">${avaHtml(msg.from, 80)}<p class="modal-text">${t('invite.text', { name: esc(msg.from.username), game: t('game.' + msg.game + '.name') })}</p>
                        <div style="font-size:60px">${Games.get(msg.game).icon}</div><p class="muted">${t('invite.bonus')} · <span data-sec>${sec}</span>s</p></div>`,
                    foot: `<button class="btn3d btn-red" data-no>${t('invite.decline')}</button><button class="btn3d btn-green btn-big" data-yes>${t('invite.accept')}</button>`,
                });
                const timer = setInterval(() => {
                    sec--; const s = m.el.querySelector('[data-sec]'); if (s) s.textContent = sec;
                    if (sec <= 0) { clearInterval(timer); wsSend({ t: 'decline', matchId: msg.matchId }, true); m.close(); }
                }, 1000);
                m.onClose = () => clearInterval(timer);
                m.el.querySelector('[data-no]').onclick = () => { wsSend({ t: 'decline', matchId: msg.matchId }); m.close(); };
                m.el.querySelector('[data-yes]').onclick = () => { A.lastOpponent = msg.from.id; wsSend({ t: 'accept', matchId: msg.matchId }); m.close(); };
                break;
            }
            case 'inviteCancelled': if (modals['inv-' + msg.matchId]) { closeModal('inv-' + msg.matchId); toast(t('invite.cancelled'), 'err'); } break;
            case 'matchStart':
                closeModal('waitInvite');
                A.outgoingInvite = null;
                A.lastOpponent = msg.opponent.id;
                startGame(msg.game, { seed: msg.seed, mp: true, matchId: msg.matchId, role: msg.role, opponent: msg.opponent });
                break;
            case 'oppScore':
            case 'oppDone':
                if (A.cur && A.cur.cfg.matchId === msg.matchId) {
                    A.cur.oppScore = msg.score;
                    if (msg.t === 'oppDone') A.cur.oppDone = true;
                    renderOpp();
                }
                break;
            case 'oppLeft': if (A.cur && A.cur.cfg.matchId === msg.matchId) { toast(t('mp.oppLeft'), 'err'); A.cur.oppDone = true; renderOpp(); } break;
            case 'xoState': if (A.cur && A.cur.cfg.matchId === msg.matchId && A.cur.inst && A.cur.inst.onServer) A.cur.inst.onServer(msg); break;
            case 'matchResult': onMatchResult(msg); break;
            case 'gemsCredited': {
                // pushed by the server when the Stripe webhook confirms a payment
                A.lastGemToast = Date.now();
                setMe(msg.me);
                Sound.play('gem'); flyTo('💎', '.cur-gems');
                toast(t('shop.paySuccess', { n: fmt(msg.gems) }), 'gold');
                if (modals.shop) renderShop();
                break;
            }
        }
    }

    // ================= WEBSOCKET =================
    function connectWS() {
        if (!A.token || A.ws) return;
        const proto = location.protocol === 'https:' ? 'wss' : 'ws';
        const ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(A.token)}`);
        A.ws = ws;
        ws.onopen = () => { A.wsRetry = 0; };
        ws.onmessage = e => { try { onWs(JSON.parse(e.data)); } catch (err) { console.error(err); } };
        ws.onclose = () => {
            if (A.ws !== ws) return;
            A.ws = null;
            if (A.token) setTimeout(connectWS, Math.min(10000, 1000 * (++A.wsRetry)));
        };
    }
    function wsSend(obj, silent) {
        if (A.ws && A.ws.readyState === 1) { A.ws.send(JSON.stringify(obj)); return true; }
        if (!silent) toast(t('err.offline'), 'err');
        return false;
    }

    // ================= GAMEPLAY =================
    async function startSolo(gameId) {
        try {
            const r = await api('POST', '/api/game/start', { game: gameId });
            startGame(gameId, { seed: r.seed, runId: r.runId, mp: false });
        } catch (e) { toast(errText(e), 'err'); }
    }

    function startGame(gameId, cfg) {
        if (A.cur) destroyGame();
        closeSide(true);
        closeAllModals();
        // keyboard games use Space — make sure it can't re-press a focused lobby button
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        const g = Games.get(gameId);
        A.cur = { gameId, cfg, score: 0, ended: false, inst: null, oppScore: 0, oppDone: false, sendTimer: null, result: null };
        $('#game-screen').classList.remove('hidden');
        $('#hud-title').textContent = `${g.icon} ${t('game.' + gameId + '.name')}`;
        $('#hud-score').textContent = '0';
        $('#hud-timer').textContent = '-';
        $('#hud-timer-box').classList.remove('hidden');
        $('#hud-info').textContent = '';
        $('#game-area').innerHTML = '';
        $('#hud-opp').classList.toggle('hidden', !cfg.mp);
        renderOpp();
        const ov = $('#game-overlay');
        ov.classList.remove('hidden');
        let n = 3;
        const cur = A.cur;
        const step = () => {
            if (A.cur !== cur) return;
            if (n > 0) { ov.innerHTML = `<div class="count-num">${n}</div><div class="wait-txt">${esc(t('game.' + gameId + '.help'))}</div>`; Sound.play('count'); n--; setTimeout(step, 800); }
            else { ov.innerHTML = `<div class="count-num">${t('hud.go')}</div>`; Sound.play('go'); setTimeout(() => { if (A.cur === cur) { ov.classList.add('hidden'); launch(cur); } }, 450); }
        };
        step();
    }

    function launch(cur) {
        const opts = {
            seed: cur.cfg.seed,
            mp: cur.cfg.mp,
            role: cur.cfg.role,
            t,
            sfx: name => Sound.play(name),
            score: n => {
                cur.score = n;
                $('#hud-score').textContent = fmt(n);
                if (cur.cfg.mp && cur.gameId !== 'xo' && !cur.sendTimer) {
                    cur.sendTimer = setTimeout(() => { cur.sendTimer = null; if (!cur.ended) wsSend({ t: 'score', matchId: cur.cfg.matchId, score: cur.score }, true); }, 350);
                }
            },
            end: n => gameEnded(cur, n),
            timer: s => { $('#hud-timer-box').classList.toggle('hidden', s == null); if (s != null) $('#hud-timer').textContent = s; },
            info: s => { $('#hud-info').textContent = s; },
            send: m => wsSend(Object.assign({ matchId: cur.cfg.matchId }, m)),
        };
        cur.inst = Games.create(cur.gameId, $('#game-area'), opts);
    }

    function renderOpp() {
        const cur = A.cur;
        const box = $('#hud-opp');
        if (!cur || !cur.cfg.mp) return;
        const o = cur.cfg.opponent;
        box.innerHTML = `${avaHtml(o, 38)}<div><small>${nameHtml(o)} ${cur.oppDone ? '✔' : ''}</small><b>${cur.gameId === 'xo' ? '🎄' : fmt(cur.oppScore)}</b></div>`;
    }

    async function gameEnded(cur, score) {
        if (cur.ended || A.cur !== cur) return;
        cur.ended = true;
        cur.score = score;
        $('#hud-score').textContent = fmt(score);
        const ov = $('#game-overlay');
        if (cur.cfg.mp) {
            if (cur.gameId !== 'xo') wsSend({ t: 'done', matchId: cur.cfg.matchId, score });
            if (!cur.result) {
                ov.classList.remove('hidden');
                ov.innerHTML = `<div class="wait-txt">⏳ ${t('mp.waitingOpp')}</div><div class="muted">${t('hud.score')}: ${fmt(score)}</div>`;
            }
            return;
        }
        ov.classList.remove('hidden');
        ov.innerHTML = `<div class="wait-txt">⏳</div>`;
        try {
            const r = await api('POST', '/api/game/finish', { runId: cur.cfg.runId, score });
            setMe(r.me);
            showResult({ solo: true, game: cur.gameId, score, reward: r.reward });
        } catch (e) {
            toast(errText(e), 'err');
            exitGame(true);
        }
    }

    function onMatchResult(msg) {
        const cur = A.cur;
        if (cur && cur.cfg.matchId === msg.matchId) cur.result = msg;
        setMe(msg.me);
        showResult({ solo: false, game: msg.game, score: msg.myScore, opp: msg.oppScore, outcome: msg.outcome, reward: msg.reward, opponent: cur && cur.cfg.opponent });
    }

    function showResult(r) {
        const ov = $('#game-overlay');
        ov.classList.add('hidden');
        if (A.cur && A.cur.inst) { try { A.cur.inst.destroy(); } catch { } A.cur.inst = null; }
        const rw = r.reward;
        let title, titleCls = '';
        if (r.solo) { title = r.score >= (A.me.best[r.game] || 0) && r.score > 0 && rw.best === r.score ? t('res.newBest') : t('res.gameOver'); titleCls = 'win'; }
        else { title = t('res.' + r.outcome); titleCls = r.outcome; }
        Sound.play(r.solo || r.outcome === 'win' ? 'win' : r.outcome === 'draw' ? 'coin' : 'lose');
        const opp = r.opponent;
        const m = openModal({
            id: 'result', closable: false, title: `${Games.get(r.game).icon} ${t('game.' + r.game + '.name')}`,
            body: `<div class="result-big">
                <h2 class="res-title ${titleCls}">${title}</h2>
                ${r.solo ? `<div class="res-score">${t('hud.score')}: ${fmt(r.score)} · ${t('res.best')}: ${fmt(rw.best)}</div>`
                    : `<div class="vs"><div class="side">${avaHtml(A.me, 70)}<b>${fmt(r.score)}</b></div><div class="vs-x">VS</div><div class="side">${opp ? avaHtml(opp, 70) : ''}<b>${fmt(r.opp)}</b></div></div>`}
                <div class="reward-row">
                    <div class="reward" style="animation-delay:.1s"><span><i class="coin"></i></span><b>+${rw.coins}</b>${rw.friendBonus ? `<small>+15% ${t('res.friendBonus')}</small>` : ''}</div>
                    <div class="reward" style="animation-delay:.2s"><span>⭐</span><b>+${rw.xp}</b><small>XP</small></div>
                    <div class="reward" style="animation-delay:.3s"><span>🏆</span><b>${rw.trophies >= 0 ? '+' : ''}${rw.trophies}</b></div>
                    ${rw.levelUp ? `<div class="reward" style="animation-delay:.4s"><span>🎉</span><b>${t('common.level')} ${rw.levelUp}</b><small>+${rw.levelGems} 💎</small></div>` : ''}
                </div>
            </div>`,
            foot: `<button class="btn3d btn-gray" data-lobby>🏠 ${t('res.lobby')}</button><button class="btn3d btn-yellow btn-big" data-again>🔁 ${r.solo ? t('res.again') : t('res.rematch')}</button>`,
        });
        setTimeout(() => flyTo('<i class="coin"></i>', '.cur-coins', m.el.querySelector('.reward')), 400);
        m.el.querySelector('[data-lobby]').onclick = () => { m.close(); exitGame(true); };
        m.el.querySelector('[data-again]').onclick = () => {
            m.close();
            exitGame(true);
            if (r.solo) startSolo(r.game);
            else if (A.lastOpponent) sendInvite(A.lastOpponent, r.game);
        };
    }

    function destroyGame() {
        const cur = A.cur;
        if (!cur) return;
        if (cur.inst) { try { cur.inst.destroy(); } catch { } }
        clearTimeout(cur.sendTimer);
        A.cur = null;
        $('#game-area').innerHTML = '';
        $('#game-overlay').classList.add('hidden');
    }

    async function exitGame(force) {
        const cur = A.cur;
        if (!cur) { $('#game-screen').classList.add('hidden'); return; }
        if (!force && !cur.ended && S.confirmExit) {
            if (!(await confirmBox(cur.cfg.mp ? t('mp.leaveQ') : t('game.leaveQ'), { danger: true, ok: t('common.leave') }))) return;
        }
        if (cur.cfg.mp && !cur.result) wsSend({ t: 'forfeit', matchId: cur.cfg.matchId }, true);
        destroyGame();
        $('#game-screen').classList.add('hidden');
        renderLobby();
    }

    // ================= SHOP =================
    let shopTab = 'featured';
    async function openShop(tab) {
        await loadShop();
        if (!A.shop) { toast(t('err.network'), 'err'); return; }
        if (tab) shopTab = tab;
        const m = openModal({ id: 'shop', size: 'wide', title: '🛒 ' + t('shop.title'), body: `<div class="shop-layout"><div class="shop-tabs" id="shop-tabs"></div><div class="shop-grid" id="shop-grid"></div></div>` });
        m.el.querySelector('.modal-head h2').insertAdjacentHTML('afterend', `<div class="currencies" style="margin-left:auto;margin-right:20px"><div class="cur"><span class="cur-ico"><i class="coin"></i></span><b id="shop-coins"></b></div><div class="cur"><span class="cur-ico">💎</span><b id="shop-gems"></b></div></div>`);
        renderShop();
    }
    const SHOP_TABS = ['featured', 'avatar', 'frame', 'namecolor', 'title', 'background', 'exchange', 'gems'];
    function featured() {
        const d = new Date();
        let seed = d.getFullYear() * 1000 + d.getMonth() * 40 + d.getDate();
        const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
        const pool = A.shop.items.filter(i => i.cat !== 'exchange' && i.price > 0).sort(() => rnd() - 0.5);
        const gemItems = pool.filter(i => i.cur === 'gems').slice(0, 3);
        const coinItems = pool.filter(i => i.cur === 'coins').slice(0, 5);
        return gemItems.concat(coinItems);
    }
    function renderShop() {
        const me = A.me;
        if (!$('#shop-grid')) return;
        $('#shop-coins').textContent = fmt(me.coins);
        $('#shop-gems').textContent = fmt(me.gems);
        $('#shop-tabs').innerHTML = SHOP_TABS.map(tb => `<button class="shop-tab ${tb === 'gems' ? 'gem' : ''} ${shopTab === tb ? 'active' : ''}" data-st="${tb}">${t('shop.tab.' + tb)}</button>`).join('');
        $$('[data-st]').forEach(b => b.onclick = () => { shopTab = b.dataset.st; Sound.play('click'); renderShop(); });
        const grid = $('#shop-grid');
        if (shopTab === 'gems') {
            grid.innerHTML = A.shop.gemPacks.map((p, i) => `<div class="item pack r-${['rare', 'epic', 'legendary', 'mythic'][i] || 'epic'}" style="animation-delay:${i * .05}s">
                ${p.bonus ? `<span class="bonus">+${p.bonus} ${t('shop.bonus')}</span>` : ''}
                <span class="rar">${t('shop.gemPack')}</span>
                <div class="preview"><span class="big-emoji">${p.icon}</span></div>
                <h4>💎 ${fmt(p.gems + p.bonus)}</h4>
                <button class="btn3d btn-green" data-pack="${p.id}" ${A.shop.paymentMode === 'unconfigured' ? 'disabled' : ''}>${money(p.price)}</button></div>`).join('')
                + `<div style="grid-column:1/-1" class="demo-note">${payNote()}</div>`;
            $$('[data-pack]', grid).forEach(b => b.onclick = () => buyGems(b.dataset.pack));
            return;
        }
        const items = shopTab === 'featured' ? featured() : A.shop.items.filter(i => i.cat === shopTab);
        grid.innerHTML = items.map((it, i) => itemCard(it, i)).join('') || `<div class="empty"><span>🎁</span></div>`;
        $$('[data-buy]', grid).forEach(b => b.onclick = () => buyItem(b.dataset.buy));
        $$('[data-equip]', grid).forEach(b => b.onclick = () => equipItem(b.dataset.equip));
    }
    function itemPreview(it) {
        const me = A.me;
        switch (it.cat) {
            case 'avatar': return `<span class="big-emoji">${it.value}</span>`;
            case 'frame': return `<div class="ava ${cls(it.id)}" style="--s:84px">${me.avatar}</div>`;
            case 'namecolor': return `<span class="name-prev ${cls(it.id)}">${esc(me.username)}</span>`;
            case 'title': return `<span class="title-prev">${it.id === 'ti_none' ? '—' : esc(t('item.' + it.id))}</span>`;
            case 'background': return `<div class="bg-prev ${cls(it.id)}"></div>`;
            case 'exchange': return `<span class="big-emoji">💰</span>`;
        }
        return '';
    }
    function itemCard(it, i) {
        const me = A.me;
        const owned = me.owned.includes(it.id);
        const equipped = me.equipped[it.cat] === it.id;
        const name = it.cat === 'exchange' ? `💰 ${fmt(+it.value)}` : t('item.' + it.id);
        let btn;
        if (it.cat === 'exchange') btn = `<button class="btn3d btn-purple" data-buy="${it.id}">💎 ${it.price}</button>`;
        else if (equipped) btn = `<div class="owned-tag">✔ ${t('shop.equipped')}</div>`;
        else if (owned) btn = `<button class="btn3d btn-blue" data-equip="${it.id}">${t('shop.equip')}</button>`;
        else if (it.cur === 'gems') btn = `<button class="btn3d btn-purple" data-buy="${it.id}">💎 ${fmt(it.price)}</button>`;
        else btn = `<button class="btn3d btn-yellow" data-buy="${it.id}"><i class="coin"></i> ${fmt(it.price)}</button>`;
        return `<div class="item r-${it.rarity}" style="animation-delay:${i * .04}s">
            <span class="rar">${t('rarity.' + it.rarity)}${it.cat !== 'exchange' && shopTab === 'featured' ? ' · ' + t('shop.tab.' + it.cat) : ''}</span>
            <div class="preview">${itemPreview(it)}</div>
            <h4>${esc(name)}</h4>${btn}</div>`;
    }
    async function buyItem(id) {
        const it = A.shop.items.find(x => x.id === id);
        const price = (it.cur === 'gems' ? '💎 ' : '💰 ') + fmt(it.price);
        const name = it.cat === 'exchange' ? `💰 ${fmt(+it.value)}` : t('item.' + it.id);
        const have = it.cur === 'gems' ? A.me.gems : A.me.coins;
        if (have < it.price) {
            Sound.play('bad');
            if (it.cur === 'gems') { if (await confirmBox(t('shop.needGems'), { ok: t('shop.getGems') })) { shopTab = 'gems'; renderShop(); } }
            else toast(t('err.not_enough_coins'), 'err');
            return;
        }
        if (!(await confirmBox(t('shop.buyQ', { name, price }), { ok: t('shop.buy') }))) return;
        try {
            const me = await api('POST', '/api/shop/buy', { itemId: id });
            setMe(me);
            Sound.play('buy');
            toast(`🎉 ${t('shop.bought', { name })}`, 'gold');
            renderShop();
        } catch (e) { toast(errText(e), 'err'); Sound.play('bad'); }
    }
    async function equipItem(id) {
        try { setMe(await api('POST', '/api/shop/equip', { itemId: id })); Sound.play('pop'); renderShop(); }
        catch (e) { toast(errText(e), 'err'); }
    }
    const CUR_SYMBOL = { eur: '€', usd: '$', gbp: '£', bgn: 'лв.' };
    function money(v) {
        const c = (A.shop && A.shop.currency) || 'eur';
        const sym = CUR_SYMBOL[c] || c.toUpperCase();
        return c === 'usd' || c === 'gbp' ? sym + v.toFixed(2) : v.toFixed(2) + ' ' + sym;
    }
    function payNote() {
        const mode = A.shop && A.shop.paymentMode;
        if (mode === 'stripe') return '🔒 ' + t('shop.securePay');
        if (mode === 'unconfigured') return '⚠️ ' + t('shop.notConfigured');
        return 'ℹ️ ' + t('shop.demoNote');
    }

    async function buyGems(packId) {
        const p = A.shop.gemPacks.find(x => x.id === packId);
        const stripe = A.shop.paymentMode === 'stripe';
        const m = openModal({
            id: 'checkout', title: '💎 ' + t('shop.checkout'),
            body: `<div class="result-big"><div style="font-size:70px">${p.icon}</div>
                <div class="res-score">💎 ${fmt(p.gems)}${p.bonus ? ` + ${fmt(p.bonus)} ${t('shop.bonus')}` : ''}</div>
                <div class="p-id" style="font-size:28px">${money(p.price)}</div>
                <div class="demo-note" style="margin-top:14px">${payNote()}</div></div>`,
            foot: `<button class="btn3d btn-gray" data-no>${t('common.cancel')}</button><button class="btn3d btn-green btn-big" data-yes ${A.shop.paymentMode === 'unconfigured' ? 'disabled' : ''}>${stripe ? '💳 ' : ''}${t('shop.pay')}</button>`,
        });
        m.el.querySelector('[data-no]').onclick = () => m.close();
        m.el.querySelector('[data-yes]').onclick = async (ev) => {
            if (stripe) {
                ev.currentTarget.disabled = true;
                ev.currentTarget.textContent = t('shop.redirecting');
                try {
                    const r = await api('POST', '/api/gems/checkout', { packId, lang: S.lang });
                    location.href = r.url; // Stripe-hosted payment page
                } catch (e) { toast(errText(e), 'err'); m.close(); }
                return;
            }
            try {
                const r = await api('POST', '/api/gems/buy', { packId });
                m.close();
                setMe(r.me);
                Sound.play('gem');
                flyTo('💎', '.cur-gems');
                toast(`💎 +${fmt(r.gems)}`, 'gold');
                renderShop();
            } catch (e) { toast(errText(e), 'err'); }
        };
    }

    // ================= DAILY / LEADERBOARD =================
    function openDaily() {
        const me = A.me;
        const streak = me.dailyAvailable ? (me.dailyStreak % 7) : me.dailyStreak;
        const todayIdx = me.dailyAvailable ? streak + 1 : -1;
        const days = Array.from({ length: 7 }, (_, i) => {
            const d = i + 1;
            const cls2 = d === todayIdx ? 'today' : d <= streak ? 'done' : '';
            return `<div class="day ${cls2}"><b>${t('daily.day', { n: d })}</b><span>${d === 7 ? '💎' : '<i class="coin"></i>'}</span><small>${30 + 10 * d}${d === 7 ? ' +10💎' : ''}</small></div>`;
        }).join('');
        const m = openModal({
            id: 'daily', title: '🎁 ' + t('daily.title'), size: 'mid',
            body: `<p class="modal-text" style="margin-top:0">${t('daily.text')}</p><div class="daily-track">${days}</div>`,
            foot: me.dailyAvailable ? `<button class="btn3d btn-yellow btn-big" data-claim>${t('daily.claim')}</button>` : `<div class="muted">${t('daily.comeBack')}</div>`,
        });
        const c = m.el.querySelector('[data-claim]');
        if (c) c.onclick = async () => {
            try {
                const r = await api('POST', '/api/daily');
                m.close();
                setMe(r.me);
                Sound.play('win');
                flyTo('<i class="coin"></i>', '.cur-coins', $('#daily-btn'));
                toast(`🎁 +${r.coins} 💰${r.gems ? ` +${r.gems} 💎` : ''}`, 'gold');
            } catch (e) { toast(errText(e), 'err'); }
        };
    }

    async function openLeaderboard(scope = 'global') {
        let list = [];
        try { list = await api('GET', '/api/leaderboard?scope=' + scope); } catch (e) { toast(errText(e), 'err'); return; }
        const medal = i => ['🥇', '🥈', '🥉'][i] || (i + 1);
        const m = openModal({
            id: 'lb', title: '🏆 ' + t('lb.title'), size: 'mid',
            body: `<div class="seg" style="margin-bottom:12px"><button class="seg-btn ${scope === 'global' ? 'active' : ''}" data-sc="global">🌍 ${t('lb.global')}</button><button class="seg-btn ${scope === 'friends' ? 'active' : ''}" data-sc="friends">👥 ${t('lb.friends')}</button></div>
                ${list.map((u, i) => `<div class="lb-row ${u.id === A.me.id ? 'me' : ''}" data-profile="${u.number}" style="cursor:pointer"><div class="lb-pos">${medal(i)}</div>${avaHtml(u, 42, u.online)}
                    <div class="li-main"><div class="li-name ellip">${nameHtml(u)}</div><div class="li-sub">${t('common.level')} ${u.level} · #${u.number}</div></div><div class="lb-tro">🏆 ${fmt(u.trophies)}</div></div>`).join('')}`,
        });
        $$('[data-sc]', m.el).forEach(b => b.onclick = () => { Sound.play('click'); openLeaderboard(b.dataset.sc); });
        $$('[data-profile]', m.el).forEach(el => el.onclick = () => { m.close(); viewProfile(+el.dataset.profile); });
    }

    // ================= STATIC BINDINGS =================
    function bindStatic() {
        $$('[data-auth-tab]').forEach(b => b.onclick = () => { setAuthMode(b.dataset.authTab); Sound.play('click'); });
        $('#auth-form').addEventListener('submit', submitAuth);
        $('#menu-toggle').onclick = () => A.sideOpen ? closeSide() : openSide();
        $('#player-badge').onclick = () => openSide('profile');
        $('#side-close').onclick = () => closeSide();
        $('#side-overlay').onclick = () => closeSide();
        $$('[data-open-tab]').forEach(b => b.onclick = () => openSide(b.dataset.openTab));
        $('#leaderboard-btn').onclick = () => { Sound.play('click'); openLeaderboard(); };
        $('#daily-btn').onclick = () => openDaily();
        $('#mode-card').onclick = () => gamePicker();
        $('#play-btn').onclick = () => { Sound.play('click'); startSolo(A.game); };
        $('#play-friend-btn').onclick = () => friendPicker();
        $('#shop-btn').onclick = () => openShop();
        $('#buy-gems-btn').onclick = () => openShop('gems');
        $('#game-exit').onclick = () => exitGame(false);
        $('#hero').onclick = () => { const h = $('#hero'); h.classList.remove('hop'); void h.offsetWidth; h.classList.add('hop'); Sound.play('jump'); };
        document.addEventListener('keydown', e => {
            if (e.key !== 'Escape') return;
            const ids = Object.keys(modals);
            if (ids.length) { const last = modals[ids[ids.length - 1]]; if (last.el.querySelector('[data-x]')) closeModal(last.id); }
            else if (A.sideOpen) closeSide();
        });
        setInterval(renderCountdown, 60000);
    }

    // ================= BOOT =================
    async function boot() {
        bindStatic();
        Sound.configure(S);
        snow.set(S.snow);
        applyI18n();
        if (A.token) {
            try { A.me = await api('GET', '/api/me'); enterLobby(); return; }
            catch { }
        }
        showAuth();
    }
    boot();
})();
