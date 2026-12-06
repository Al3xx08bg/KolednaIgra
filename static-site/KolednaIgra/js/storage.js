// =====================================================================
// storage.js — "сървърът" на статичната версия.
// Всичко (профили, монети, магазин, рекорди) се пази в браузъра (localStorage).
// Няма истински сървър, затова:
//   - профилите са само на това устройство и в този браузър;
//   - няма приятели, чат, групи, multiplayer и плащания.
// Тук са и цените в магазина (CATALOG) и наградите от игрите (REWARDS).
// =====================================================================
window.KStore = (function () {
    // Ключовете са с префикс по папката на сайта, за да не се смесват
    // с други сайтове на същия хостинг (те са на същия домейн).
    const NS = 'koledna:' + location.pathname.replace(/index\.html?$/i, '').replace(/\/+$/, '') + ':';
    return {
        get: k => { try { return localStorage.getItem(NS + k); } catch { return null; } },
        set: (k, v) => { try { localStorage.setItem(NS + k, v); } catch { } },
        remove: k => { try { localStorage.removeItem(NS + k); } catch { } },
    };
})();

window.LocalApi = (function () {
    'use strict';

    // ================= МАГАЗИН =================
    // [id, категория, валута, цена, рядкост, стойност]
    const ITEMS = [
        ['av_santa', 'avatar', 'coins', 0, 'common', '🎅'],
        ['av_elf', 'avatar', 'coins', 150, 'common', '🧝'],
        ['av_snowman', 'avatar', 'coins', 150, 'common', '⛄'],
        ['av_reindeer', 'avatar', 'coins', 300, 'rare', '🦌'],
        ['av_ginger', 'avatar', 'coins', 300, 'rare', '🍪'],
        ['av_penguin', 'avatar', 'coins', 500, 'rare', '🐧'],
        ['av_polar', 'avatar', 'coins', 700, 'super', '🧸'],
        ['av_fox', 'avatar', 'coins', 900, 'super', '🦊'],
        ['av_mrsclaus', 'avatar', 'gems', 30, 'epic', '🤶'],
        ['av_angel', 'avatar', 'gems', 40, 'epic', '👼'],
        ['av_unicorn', 'avatar', 'gems', 70, 'legendary', '🦄'],
        ['av_dragon', 'avatar', 'gems', 90, 'legendary', '🐉'],
        ['av_star', 'avatar', 'gems', 120, 'mythic', '🌟'],
        ['fr_basic', 'frame', 'coins', 0, 'common'],
        ['fr_green', 'frame', 'coins', 250, 'common'],
        ['fr_candy', 'frame', 'coins', 450, 'rare'],
        ['fr_holly', 'frame', 'coins', 800, 'super'],
        ['fr_ice', 'frame', 'gems', 50, 'epic'],
        ['fr_gold', 'frame', 'gems', 60, 'legendary'],
        ['fr_rainbow', 'frame', 'gems', 100, 'mythic'],
        ['nc_white', 'namecolor', 'coins', 0, 'common'],
        ['nc_red', 'namecolor', 'coins', 200, 'common'],
        ['nc_green', 'namecolor', 'coins', 200, 'common'],
        ['nc_ice', 'namecolor', 'coins', 400, 'rare'],
        ['nc_gold', 'namecolor', 'coins', 700, 'super'],
        ['nc_aurora', 'namecolor', 'gems', 45, 'epic'],
        ['nc_rainbow', 'namecolor', 'gems', 70, 'legendary'],
        ['ti_none', 'title', 'coins', 0, 'common'],
        ['ti_elf', 'title', 'coins', 300, 'common'],
        ['ti_snow', 'title', 'coins', 500, 'rare'],
        ['ti_cookie', 'title', 'coins', 650, 'rare'],
        ['ti_champ', 'title', 'gems', 40, 'epic'],
        ['ti_legend', 'title', 'gems', 90, 'legendary'],
        ['bg_snow', 'background', 'coins', 0, 'common'],
        ['bg_night', 'background', 'coins', 600, 'rare'],
        ['bg_forest', 'background', 'coins', 900, 'super'],
        ['bg_candy', 'background', 'coins', 1200, 'super'],
        ['bg_aurora', 'background', 'gems', 70, 'epic'],
        ['bg_gold', 'background', 'gems', 120, 'legendary'],
        ['ex_500', 'exchange', 'gems', 20, 'rare', '500'],
        ['ex_1500', 'exchange', 'gems', 50, 'epic', '1500'],
        ['ex_4000', 'exchange', 'gems', 120, 'legendary', '4000'],
    ].map(([id, cat, cur, price, rarity, value]) => ({ id, cat, cur, price, rarity, value: value || '' }));

    const DEFAULT_OWNED = ['av_santa', 'fr_basic', 'nc_white', 'ti_none', 'bg_snow'];
    const defaultEquipped = () => ({ avatar: 'av_santa', frame: 'fr_basic', namecolor: 'nc_white', title: 'ti_none', background: 'bg_snow' });
    const findItem = id => ITEMS.find(i => i.id === id);
    const emoji = id => (findItem(id) || {}).value || '🎅';

    // ================= НАГРАДИ ОТ ИГРИТЕ =================
    // rate: монети за 1 точка, cap: максимум монети от една игра
    const REWARDS = {
        gifts: { rate: 0.1, cap: 60 },
        snowball: { rate: 0.2, cap: 60 },
        memory: { rate: 0.06, cap: 50 },
        sleigh: { rate: 0.4, cap: 60 },
        runner: { rate: 0.05, cap: 60 },
        xo: { rate: 0.3, cap: 30 },
    };
    function baseCoins(game, score) {
        const r = REWARDS[game];
        if (!r) return 0;
        score = Math.max(0, Math.min(1000000, score | 0));
        return Math.min(r.cap, Math.floor(score * r.rate)) + 2;
    }
    function levelOf(xp) {
        let level = 1, need = 100;
        while (xp >= need) { xp -= need; level++; need = 100 + (level - 1) * 50; }
        return { level, cur: xp, need };
    }

    // ================= "БАЗА ДАННИ" =================
    function load() {
        try { return Object.assign({ users: [], tokens: {} }, JSON.parse(KStore.get('db')) || {}); }
        catch { return { users: [], tokens: {} }; }
    }
    let db = load();
    function save() { KStore.set('db', JSON.stringify(db)); }

    const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    function newNumber() {
        let n;
        do { n = 10000000 + Math.floor(Math.random() * 90000000); } while (db.users.some(u => u.number === n));
        return n;
    }
    const byName = n => db.users.find(u => u.username.toLowerCase() === String(n).toLowerCase());
    const todayStr = (d = new Date()) => d.toISOString().slice(0, 10);

    async function hash(pw, salt) {
        const text = salt + ':' + pw;
        if (window.crypto && crypto.subtle) {
            const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
            return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
        }
        // резервен вариант, ако сайтът е отворен през http://
        let h1 = 0x811c9dc5, h2 = 0x01000193;
        for (let i = 0; i < text.length; i++) { h1 = Math.imul(h1 ^ text.charCodeAt(i), 16777619); h2 = Math.imul(h2 + text.charCodeAt(i), 2246822519); }
        return 'f' + (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16);
    }

    function dailyAvailable(u) { return !u.lastDaily || u.lastDaily < todayStr(); }

    function viewMe(u) {
        const lv = levelOf(u.xp);
        return {
            id: u.id, number: u.number, username: u.username, bio: u.bio,
            avatar: emoji(u.equipped.avatar),
            coins: u.coins, gems: u.gems, xp: u.xp,
            level: lv.level, levelXp: lv.cur, levelNeed: lv.need,
            trophies: u.trophies, owned: u.owned.slice(), equipped: Object.assign({}, u.equipped),
            gamesPlayed: u.gamesPlayed, wins: u.wins, multiplayerGames: 0,
            totalCoinsEarned: u.totalCoinsEarned, best: Object.assign({}, u.best),
            createdAt: u.createdAt, dailyAvailable: dailyAvailable(u), dailyStreak: u.dailyStreak,
        };
    }
    function viewPublic(u) {
        return {
            id: u.id, number: u.number, username: u.username, bio: u.bio,
            avatar: emoji(u.equipped.avatar), equipped: Object.assign({}, u.equipped),
            trophies: u.trophies, level: levelOf(u.xp).level, online: false,
        };
    }

    class Err extends Error { constructor(code) { super(code); this.code = code; } }
    const USERNAME_RX = /^[\p{L}\p{N}_.\-]{3,16}$/u;
    const runs = {};

    function issueToken(u) { const tk = uid(); db.tokens[tk] = u.id; return tk; }
    function revokeAll(u) { for (const k in db.tokens) if (db.tokens[k] === u.id) delete db.tokens[k]; }

    // ================= "API" =================
    async function request(method, url, body, token) {
        db = load(); // друг раздел на браузъра може да е променил данните
        body = body || {};
        const path = url.split('?')[0];
        const route = method + ' ' + path;

        if (route === 'POST /api/register') {
            const name = String(body.username || '').trim();
            const pw = String(body.password || '');
            if (!USERNAME_RX.test(name)) throw new Err('bad_username');
            if (pw.length < 6 || pw.length > 64) throw new Err('bad_password');
            if (byName(name)) throw new Err('username_taken');
            const salt = uid();
            const u = {
                id: uid(), number: newNumber(), username: name, bio: '',
                salt, passwordHash: await hash(pw, salt),
                coins: 150, gems: 15, xp: 0, trophies: 0,
                owned: DEFAULT_OWNED.slice(), equipped: defaultEquipped(),
                gamesPlayed: 0, wins: 0, totalCoinsEarned: 0, best: {},
                createdAt: new Date().toISOString(), lastDaily: null, dailyStreak: 0,
            };
            db.users.push(u);
            const token = issueToken(u);
            save();
            return { token, me: viewMe(u) };
        }
        if (route === 'POST /api/login') {
            const u = byName(String(body.username || '').trim());
            if (!u || await hash(String(body.password || ''), u.salt) !== u.passwordHash) throw new Err('bad_login');
            const token = issueToken(u);
            save();
            return { token, me: viewMe(u) };
        }
        if (route === 'GET /api/shop') return { items: ITEMS, gemPacks: [], paymentMode: 'unconfigured', currency: 'eur' };

        // всичко надолу изисква вход
        const u = db.users.find(x => x.id === db.tokens[token]);
        if (!u) throw new Err('unauthorized');

        switch (route) {
            case 'POST /api/logout':
                delete db.tokens[token]; save();
                return { ok: true };
            case 'GET /api/me':
                return viewMe(u);
            case 'PUT /api/me': {
                if (body.username != null) {
                    const name = String(body.username).trim();
                    if (!USERNAME_RX.test(name)) throw new Err('bad_username');
                    const other = byName(name);
                    if (other && other.id !== u.id) throw new Err('username_taken');
                    u.username = name;
                }
                if (body.bio != null) {
                    const bio = String(body.bio).trim();
                    if (bio.length > 120) throw new Err('bio_too_long');
                    u.bio = bio;
                }
                if (body.avatar != null) {
                    const it = findItem(body.avatar);
                    if (!it || it.cat !== 'avatar' || !u.owned.includes(it.id)) throw new Err('not_owned');
                    u.equipped.avatar = it.id;
                }
                save();
                return viewMe(u);
            }
            case 'POST /api/me/password': {
                if (await hash(String(body.oldPassword || ''), u.salt) !== u.passwordHash) throw new Err('wrong_password');
                const pw = String(body.newPassword || '');
                if (pw.length < 6 || pw.length > 64) throw new Err('bad_password');
                u.salt = uid();
                u.passwordHash = await hash(pw, u.salt);
                revokeAll(u);
                const tk = issueToken(u);
                save();
                return { token: tk };
            }
            case 'DELETE /api/me': {
                if (await hash(String(body.password || ''), u.salt) !== u.passwordHash) throw new Err('wrong_password');
                revokeAll(u);
                db.users = db.users.filter(x => x.id !== u.id);
                save();
                return { ok: true };
            }
            case 'POST /api/daily': {
                if (!dailyAvailable(u)) throw new Err('daily_taken');
                const y = new Date(); y.setDate(y.getDate() - 1);
                u.dailyStreak = u.lastDaily === todayStr(y) ? (u.dailyStreak % 7) + 1 : 1;
                u.lastDaily = todayStr();
                const coins = 30 + 10 * u.dailyStreak;
                const gems = u.dailyStreak === 7 ? 10 : 0;
                u.coins += coins; u.gems += gems;
                save();
                return { coins, gems, streak: u.dailyStreak, me: viewMe(u) };
            }
            case 'GET /api/leaderboard':
                return db.users.slice().sort((a, b) => b.trophies - a.trophies || b.xp - a.xp).slice(0, 50).map(viewPublic);
            case 'POST /api/shop/buy': {
                const it = findItem(body.itemId);
                if (!it) throw new Err('item_not_found');
                if (it.cat !== 'exchange' && u.owned.includes(it.id)) throw new Err('already_owned');
                if (it.cur === 'gems') { if (u.gems < it.price) throw new Err('not_enough_gems'); u.gems -= it.price; }
                else { if (u.coins < it.price) throw new Err('not_enough_coins'); u.coins -= it.price; }
                if (it.cat === 'exchange') u.coins += parseInt(it.value, 10);
                else { u.owned.push(it.id); u.equipped[it.cat] = it.id; }
                save();
                return viewMe(u);
            }
            case 'POST /api/shop/equip': {
                const it = findItem(body.itemId);
                if (!it || it.cat === 'exchange') throw new Err('item_not_found');
                if (!u.owned.includes(it.id)) throw new Err('not_owned');
                u.equipped[it.cat] = it.id;
                save();
                return viewMe(u);
            }
            case 'POST /api/game/start': {
                if (!REWARDS[body.game]) throw new Err('bad_game');
                const runId = uid();
                runs[runId] = { userId: u.id, game: body.game, start: Date.now() };
                return { runId, seed: 1 + Math.floor(Math.random() * 2147483646) };
            }
            case 'POST /api/game/finish': {
                const run = runs[body.runId];
                delete runs[body.runId];
                if (!run || run.userId !== u.id) throw new Err('bad_run');
                if (Date.now() - run.start < 3000) throw new Err('too_fast');
                const score = Math.max(0, body.score | 0);
                const cap = REWARDS[run.game].cap;
                const coins = baseCoins(run.game, score);
                const good = coins >= cap / 2;
                const win = run.game === 'xo' ? score >= 100 : good;
                const trophyDelta = score > 0 ? (good ? 2 : 1) : 0;
                const xp = 10 + Math.floor(coins / 2) + (win ? 10 : 0);
                const lvBefore = levelOf(u.xp).level;
                u.coins += coins; u.totalCoinsEarned += coins; u.xp += xp;
                u.trophies = Math.max(0, u.trophies + trophyDelta);
                u.gamesPlayed++;
                if (win) u.wins++;
                if (!(run.game in u.best) || score > u.best[run.game]) u.best[run.game] = score;
                const lvAfter = levelOf(u.xp).level;
                let levelGems = 0;
                if (lvAfter > lvBefore) { levelGems = 5 * (lvAfter - lvBefore); u.gems += levelGems; }
                save();
                return {
                    reward: { coins, baseCoins: coins, friendBonus: false, xp, trophies: trophyDelta, levelUp: lvAfter > lvBefore ? lvAfter : 0, levelGems, best: u.best[run.game] },
                    me: viewMe(u),
                };
            }
        }
        const m = path.match(/^\/api\/users\/(\d+)$/);
        if (method === 'GET' && m) {
            const o = db.users.find(x => x.number === +m[1]);
            if (!o) throw new Err('user_not_found');
            return { user: viewPublic(o), gamesPlayed: o.gamesPlayed, wins: o.wins, createdAt: o.createdAt };
        }
        throw new Err('server_error');
    }

    return { request };
})();
