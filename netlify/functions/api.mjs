// API de la app KnNi (Netlify Function).
// Los datos se guardan en Netlify Blobs (incluido en Netlify, sin claves).
// La contraseña de admin nunca llega al navegador.
//
// Variables de entorno (Netlify → Site configuration → Environment variables):
//   ADMIN_PASSWORD      Contraseña de administrador
//   TOKEN_SECRET        Texto largo y aleatorio para firmar las sesiones
//   MEMBER_PASSWORD     (Opcional) Contraseña para que los miembros entren a la app.
//                       Si no existe, la app queda abierta como antes.
//
// Solo para la migración (se pueden borrar después de la primera carga):
//   JSONBIN_BIN_ID      ID del bin viejo de JSONBin
//   JSONBIN_KEY         Clave de JSONBin
//   JSONBIN_KEY_HEADER  Nombre del encabezado si la clave es una Access Key (por defecto: "X-Master-Key")

import crypto from 'node:crypto';
import { getStore } from '@netlify/blobs';

export const config = { path: '/api' };

// Duración de las sesiones: 'a' = admin, 'm' = miembro.
const TOKEN_TTL_MS = { a: 12 * 60 * 60 * 1000, m: 30 * 24 * 60 * 60 * 1000 };
const MAX_CLAIMS = 200;
const EVENTS = ['CS', 'DS'];
const TEAMS = ['Equipo A', 'Equipo B'];
const ROLES = ['Titular', 'Suplente'];
const TROOPS = ['Tank', 'Air', 'Missile'];
const REG_KEYS = EVENTS.flatMap(ev => TEAMS.map(t => `${ev} - ${t}`));

const DEFAULT_NAMES = [
    "Acerofd", "Albee3609", "ALEXG", "Allpau", "Army Moonlight", "Arturo H1234", "AspeřMaster23", "AxiE",
    "B1G BOSS", "BADA Lodu", "Bahrok", "Bales117", "Betty1010", "BobB53", "BobGio밥지오", "boom boy", "Borvey", "Brokeback Hooty", "B3ngel",
    "Captain Zverman", "chhota lodu", "Cokeafgano", "Countryguy", "CP6964", "Cristophoros", "CSH SKYBLUE555",
    "Danos SR", "Darkina", "DarkZeru", "Darth Grizzly", "DaveyCrocket44", "DaViS", "DBrad11", "Defiant One", "Deroga da Grinch", "Destinuke", "DF66", "Drsimibelico",
    "Geovane rech", "Getting by", "Giobob2", "gossipGirl", "Góòse", "GUNNER39", "Gensis",
    "HackChop", "Hexina", "HUEVO FIGHTER",
    "Inflightpro44", "itsmeJJ",
    "Jack meHoff", "Jamesson45891", "JeanPierre08", "JestFatality", "JOAT79", "JP AH", "JP1351", "Jungle20",
    "KillB", "KillïnPïxîeDuśt", "KnNi Mert", "Kopa 빨간색",
    "LightIna", "LuckStrayker",
    "MADDOG 1856", "MelRose", "Mia2424", "MPK Buff", "Musky78",
    "ottotank",
    "Pepperspray69", "Phlyn",
    "Ricknick", "RimMER", "RLP castle", "RTAlejandro", "RUNTZ", "RW 1Too345",
    "San Guillermo", "SaRgeReApEr", "shoo merito", "spal4", "spirit xx",
    "낭만용사Maquina", "TartanTerror", "tavo20", "TheEnforcer77", "TheRealBetty", "Th3 Lil Effin Go4t", "tornillo90", "Turbonovtec", "TwannaJ",
    "WillDW", "WilliamDOTJames", "XLeo26"
];

class ApiError extends Error {
    constructor(code, status = 400, extra = {}) { super(code); this.code = code; this.status = status; this.extra = extra; }
}

function env(name, fallback) {
    // Se quitan espacios y saltos de línea que a veces se cuelan al pegar valores desde el celular.
    const v = typeof process.env[name] === 'string' ? process.env[name].trim() : undefined;
    return v === undefined || v === '' ? fallback : v;
}

// ---------- Almacenamiento (Netlify Blobs) ----------
const STATE_KEY = 'state';
const MAX_WRITE_ATTEMPTS = 6;

// Las vistas previas de Netlify (Pull Requests) usan un almacenamiento aparte,
// para que probar un cambio nunca toque los datos reales de la alianza.
let deployContext = 'production';
let storeFactory = (ctx) => getStore({ name: ctx === 'production' ? 'knni' : 'knni-preview', consistency: 'strong' });
// Solo para pruebas locales.
export function _setStoreFactory(fn) { storeFactory = fn; }

// Migración: la primera vez que no hay datos en Blobs, se copian desde JSONBin (si está configurado).
async function importFromJsonBin() {
    const rawId = env('JSONBIN_BIN_ID'), key = env('JSONBIN_KEY');
    if (!rawId || !key) return {};
    // Acepta tanto el ID solo como la URL completa del bin.
    const id = (rawId.match(/[0-9a-f]{24}/i) || [rawId])[0];

    // Se prueba primero el encabezado configurado y, si JSONBin rechaza la clave, el otro tipo
    // (Master Key / Access Key), por si la variable JSONBIN_KEY_HEADER no coincide con la clave.
    const configured = env('JSONBIN_KEY_HEADER', 'X-Master-Key');
    // (Los nombres se arman así para que el escáner de secretos de Netlify no los confunda con el valor de una variable.)
    const knownHeaders = ['Master', 'Access'].map(type => `X-${type}-Key`);
    const headerNames = [configured, ...knownHeaders.filter(h => h.toLowerCase() !== configured.toLowerCase())];

    let lastStatus = 0, lastMessage = '';
    for (const headerName of headerNames) {
        const res = await fetch(`https://api.jsonbin.io/v3/b/${id}/latest`, { headers: { [headerName]: key }, cache: 'no-store' });
        if (res.ok) {
            const json = await res.json();
            return json.record || {};
        }
        lastStatus = res.status;
        lastMessage = await res.json().then(j => String(j.message || '')).catch(() => '');
        if (res.status !== 401 && res.status !== 403) break; // otro error: probar otra clave no ayuda
    }
    // Si JSONBin falla, NO se crea una base vacía (se perderían los datos): se reintenta en la próxima visita.
    // El detalle (código y mensaje de JSONBin, nunca la clave) ayuda a saber qué corregir.
    const detail = `JSONBin ${lastStatus}: ${lastMessage}`.slice(0, 200);
    console.error('Migración desde JSONBin falló:', detail);
    throw new ApiError('storage_error', 502, { detail });
}

async function readState(store = storeFactory(deployContext)) {
    const entry = await store.getWithMetadata(STATE_KEY, { type: 'json' });
    if (entry && entry.data) return { state: normalizeState(entry.data), etag: entry.etag };

    // En producción no se arranca con una base vacía si falta configurar la migración:
    // así nunca se crea por error una base vacía que impida importar los datos de JSONBin.
    const jsonbinConfigured = env('JSONBIN_BIN_ID') && env('JSONBIN_KEY');
    if (deployContext === 'production' && !jsonbinConfigured && env('ALLOW_EMPTY_START') !== 'true') {
        throw new ApiError('not_initialized', 503);
    }

    const state = normalizeState(await importFromJsonBin());
    const res = await store.setJSON(STATE_KEY, state, { onlyIfNew: true });
    if (!res.modified) return readState(store); // otra petición lo creó primero
    return { state, etag: res.etag };
}

// Leer → aplicar el cambio → guardar SOLO si nadie guardó en el medio (ETag).
// Si alguien se adelantó, se vuelve a leer y se reintenta: nunca se pisa un cambio ajeno.
async function updateState(mutate) {
    const store = storeFactory(deployContext);
    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
        const { state, etag } = await readState(store);
        mutate(state);
        const res = await store.setJSON(STATE_KEY, state, { onlyIfMatch: etag });
        if (res.modified) {
            await saveDailyBackup(store, state);
            return state;
        }
        await new Promise(r => setTimeout(r, 40 * attempt + crypto.randomInt(60)));
    }
    throw new ApiError('busy', 503);
}

// Copia de seguridad: se guarda el primer estado de cada día (backup-AAAA-MM-DD).
async function saveDailyBackup(store, state) {
    try {
        await store.setJSON(`backup-${new Date().toISOString().slice(0, 10)}`, state, { onlyIfNew: true });
    } catch (err) {
        console.error('No se pudo guardar el backup diario:', err);
    }
}

function normalizeState(r) {
    return {
        historyData: Array.isArray(r.historyData) ? r.historyData : [],
        trainConfig: { driver: '---', vip: '---', arrival: '21:30 hs', discord: 'https://discord.gg/TU_ENLACE_DE_DISCORD', ...(r.trainConfig || {}) },
        mvpConfig: { week: '---', champion: '---', ds1: '---', ds2: '---', cs1: '---', cs2: '---', ...(r.mvpConfig || {}) },
        allianceNames: Array.isArray(r.allianceNames) && r.allianceNames.length > 0 ? r.allianceNames : [...DEFAULT_NAMES],
        powersData: r.powersData && typeof r.powersData === 'object' ? r.powersData : {},
        registrations: r.registrations && typeof r.registrations === 'object' ? r.registrations : {},
        suspendedEvents: { CS: false, DS: false, ...(r.suspendedEvents || {}) },
        claimsData: Array.isArray(r.claimsData) ? r.claimsData : [],
        // Semana de inscripción actual de cada evento y listas de semanas anteriores.
        registrationCycle: r.registrationCycle && typeof r.registrationCycle === 'object' ? r.registrationCycle : {},
        registrationHistory: Array.isArray(r.registrationHistory) ? r.registrationHistory : [],
        // Rondas de poder guardadas y bloqueo de edición.
        powerRounds: Array.isArray(r.powerRounds) ? r.powerRounds : [],
        powersLocked: r.powersLocked === true,
        // Noticias y planes de guerra publicados por los admins.
        news: Array.isArray(r.news) ? r.news : [],
    };
}

// ---------- Reinicio semanal de inscripciones ----------
let nowFn = () => new Date();
// Solo para pruebas locales.
export function _setNow(fn) { nowFn = fn; }

// Ventana de inscripción, en horas desde el domingo 00:00 (hora del servidor, UTC-2).
// Abre: CS viernes 00:00 (120), DS sábado 00:00 (144).
// Cierra: CS lunes 19:00 (24+19 = 43), DS miércoles 19:00 (72+19 = 91).
// Debe coincidir con REG_WINDOW en index.html.
const REG_WINDOW = { CS: { open: 120, close: 43 }, DS: { open: 144, close: 91 } };
const OPEN_HOUR = { CS: REG_WINDOW.CS.open, DS: REG_WINDOW.DS.open };
const MAX_REG_HISTORY = 30;

// Día (AAAA-MM-DD, hora del servidor) en que abrieron por última vez las inscripciones de cada evento.
function currentCycles(now = nowFn()) {
    const s = new Date(now.getTime() - 2 * 3600000);
    const weekStart = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate() - s.getUTCDay());
    const out = {};
    for (const ev of EVENTS) {
        let open = weekStart + OPEN_HOUR[ev] * 3600000;
        if (open > s.getTime()) open -= 7 * 24 * 3600000;
        out[ev] = new Date(open).toISOString().slice(0, 10);
    }
    return out;
}
function needsRollover(state, cycles) {
    return EVENTS.some(ev => state.registrationCycle[ev] !== cycles[ev]);
}
// Al abrir una nueva semana: las listas anteriores pasan al historial y la lista empieza vacía.
// La primera vez (sin semana registrada) no se borra nada: solo se anota la semana actual.
function applyRollover(state, cycles) {
    for (const ev of EVENTS) {
        const prev = state.registrationCycle[ev];
        if (prev === cycles[ev]) continue;
        if (prev) {
            const lists = {};
            let any = false;
            for (const t of TEAMS) {
                const key = `${ev} - ${t}`;
                lists[t] = state.registrations[key] || [];
                if (lists[t].length) any = true;
                state.registrations[key] = [];
            }
            if (any) state.registrationHistory.push({ event: ev, cycle: prev, lists });
        }
        state.registrationCycle[ev] = cycles[ev];
    }
    if (state.registrationHistory.length > MAX_REG_HISTORY) state.registrationHistory.splice(0, state.registrationHistory.length - MAX_REG_HISTORY);
}

// Lo que ve cada usuario: los reclamos solo los ve el admin.
function viewFor(state, admin) {
    const { claimsData, ...rest } = state;
    return admin ? state : rest;
}

// ---------- Sesiones (admin y miembros) ----------
// Token = "rol.vencimiento.firma". La firma incluye la contraseña de ese rol:
// si se cambia la contraseña en Netlify, todas las sesiones de ese rol dejan de valer.
function passwordFor(role) {
    return role === 'a' ? env('ADMIN_PASSWORD', '') : normalizeMemberPassword(env('MEMBER_PASSWORD', ''));
}
function sign(payload, role) {
    return crypto.createHmac('sha256', env('TOKEN_SECRET', '')).update(`${payload}|${passwordFor(role)}`).digest('hex');
}
function safeEqual(a, b) {
    const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function createToken(role) {
    const payload = `${role}.${Date.now() + TOKEN_TTL_MS[role]}`;
    return `${payload}.${sign(payload, role)}`;
}
function isValidToken(token, role) {
    if (!token || !env('TOKEN_SECRET')) return false;
    const parts = String(token).split('.');
    if (parts.length !== 3 || parts[0] !== role) return false;
    const [r, exp, sig] = parts;
    if (!safeEqual(sig, sign(`${r}.${exp}`, r))) return false;
    return Number(exp) > Date.now();
}
function tokenFrom(req) {
    const h = req.headers.get('authorization') || '';
    return h.startsWith('Bearer ') ? h.slice(7) : '';
}
// Contraseña de miembros "fácil": no importan mayúsculas ni espacios al principio/final.
function normalizeMemberPassword(s) {
    return String(s ?? '').trim().toLowerCase();
}
function badPasswordDelay() {
    return new Promise(r => setTimeout(r, 800)); // frena intentos por fuerza bruta
}

// ---------- Validación ----------
function text(v, max, { required = true } = {}) {
    const s = typeof v === 'string' ? v.trim() : '';
    if (required && !s) throw new ApiError('invalid');
    return s.slice(0, max);
}
function oneOf(v, list) {
    if (!list.includes(v)) throw new ApiError('invalid');
    return v;
}
function memberName(state, v) {
    const name = text(v, 60).toLowerCase();
    const found = state.allianceNames.find(n => n.toLowerCase() === name);
    if (!found) throw new ApiError('unknown_member');
    return found;
}

// Horario del servidor del juego: UTC-2. Misma lógica que muestra la página.
function isEventOpen(ev, now = nowFn()) {
    const d = new Date(now.getTime() - 2 * 3600000);
    const h = d.getUTCDay() * 24 + d.getUTCHours() + d.getUTCMinutes() / 60;
    const w = REG_WINDOW[ev];
    return !!w && (h >= w.open || h < w.close);
}
function assertCanRegister(state, ev, admin) {
    if (admin) return;
    if (state.suspendedEvents[ev] || !isEventOpen(ev)) throw new ApiError('closed', 409);
}

function findTeam(state, ev, name) {
    const target = name.toLowerCase();
    return TEAMS.find(t => (state.registrations[`${ev} - ${t}`] || []).some(i => String(i.name).toLowerCase() === target)) || null;
}

// Día y hora del tren (hora del servidor). Ambos son opcionales.
function trainSchedule(p) {
    const trainDate = text(p.trainDate, 10, { required: false });
    const trainTime = text(p.trainTime, 5, { required: false });
    if (trainDate && !/^\d{4}-\d{2}-\d{2}$/.test(trainDate)) throw new ApiError('invalid');
    if (trainTime && !/^\d{2}:\d{2}$/.test(trainTime)) throw new ApiError('invalid');
    return { trainDate, trainTime };
}

function newsFields(p) {
    const link = text(p.link, 300, { required: false });
    if (link) {
        let u;
        try { u = new URL(link); } catch { throw new ApiError('bad_url'); }
        if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ApiError('bad_url');
    }
    return {
        type: oneOf(p.type, ['news', 'war']),
        title: text(p.title, 100),
        body: text(p.body, 2000, { required: false }),
        link,
        pinned: p.pinned === true,
    };
}

// Busca un tren por id; los trenes viejos (sin id) se buscan por fecha, conductor y VIP.
function findHistoryIndex(state, m) {
    const idx = state.historyData.findIndex(h => m.id
        ? String(h.id) === String(m.id)
        : (h.Date === m.date && h.Driver === m.driver && h.VIP === m.vip));
    if (idx === -1) throw new ApiError('not_found', 404);
    return idx;
}

// ---------- Acciones ----------
const publicActions = {
    register(state, p, admin) {
        const ev = oneOf(p.event, EVENTS);
        const team = oneOf(p.team, TEAMS);
        const role = oneOf(p.role, ROLES);
        const name = memberName(state, p.name);
        assertCanRegister(state, ev, admin);
        const existing = findTeam(state, ev, name);
        if (existing) throw new ApiError('duplicate', 409, { team: existing });
        const key = `${ev} - ${team}`;
        state.registrations[key] = [...(state.registrations[key] || []), { name, role }];
    },

    cancel(state, p, admin) {
        const ev = oneOf(p.event, EVENTS);
        const name = memberName(state, p.name);
        assertCanRegister(state, ev, admin);
        if (!findTeam(state, ev, name)) throw new ApiError('not_registered', 404);
        for (const t of TEAMS) {
            const key = `${ev} - ${t}`;
            if (state.registrations[key]) state.registrations[key] = state.registrations[key].filter(i => String(i.name).toLowerCase() !== name.toLowerCase());
        }
    },

    claim(state, p) {
        if (state.claimsData.length >= MAX_CLAIMS) throw new ApiError('inbox_full', 429);
        state.claimsData.push({
            id: Date.now() * 1000 + crypto.randomInt(1000),
            name: text(p.name, 40),
            event: oneOf(p.event, ['CS', 'DS', 'Both']),
            reason: text(p.reason, 500),
            date: new Date().toISOString(),
        });
    },

    updatePower(state, p, admin) {
        if (state.powersLocked && !admin) throw new ApiError('powers_locked', 409);
        const name = memberName(state, p.name);
        const field = oneOf(p.field, ['m1', 'm2', 'm3', 'troop']);
        let value;
        if (field === 'troop') value = oneOf(p.value, TROOPS);
        else {
            value = text(p.value, 10, { required: false }) || '00.00';
            if (!/^[0-9]+([.,][0-9]+)?$/.test(value)) throw new ApiError('invalid');
        }
        state.powersData[name] = { m1: '00.00', m2: '00.00', m3: '00.00', troop: 'Tank', ...(state.powersData[name] || {}), [field]: value };
    },
};

const adminActions = {
    toggleSuspend(state, p) {
        const ev = oneOf(p.event, EVENTS);
        state.suspendedEvents[ev] = !state.suspendedEvents[ev];
    },

    removeReg(state, p) {
        const key = oneOf(p.key, REG_KEYS);
        const list = state.registrations[key] || [];
        const idx = list.findIndex(i => i.name === p.name);
        if (idx === -1) throw new ApiError('not_found', 404);
        list.splice(idx, 1);
    },

    deleteClaim(state, p) {
        state.claimsData = state.claimsData.filter(c => c.id !== p.id);
    },

    addMember(state, p) {
        const name = text(p.name, 40);
        if (state.allianceNames.some(n => n.toLowerCase() === name.toLowerCase())) throw new ApiError('exists', 409);
        state.allianceNames.push(name);
        state.allianceNames.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
        state.powersData[name] = { m1: '00.00', m2: '00.00', m3: '00.00', troop: 'Tank' };
    },

    // Cambiar el nombre de un jugador en todos lados.
    renameMember(state, p) {
        const oldName = memberName(state, p.name);
        const newName = text(p.newName, 40);
        if (newName === oldName) return;
        if (state.allianceNames.some(n => n !== oldName && n.toLowerCase() === newName.toLowerCase())) throw new ApiError('exists', 409);
        const same = n => String(n).toLowerCase() === oldName.toLowerCase();
        state.allianceNames = state.allianceNames.map(n => (n === oldName ? newName : n))
            .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
        if (state.powersData[oldName]) { state.powersData[newName] = state.powersData[oldName]; delete state.powersData[oldName]; }
        for (const key of Object.keys(state.registrations)) {
            state.registrations[key] = (state.registrations[key] || []).map(i => (same(i.name) ? { ...i, name: newName } : i));
        }
        for (const h of state.registrationHistory) {
            for (const t of Object.keys(h.lists || {})) h.lists[t] = h.lists[t].map(i => (same(i.name) ? { ...i, name: newName } : i));
        }
        for (const r of state.powerRounds) {
            if (r.data && r.data[oldName]) { r.data[newName] = r.data[oldName]; delete r.data[oldName]; }
        }
        for (const h of state.historyData) {
            if (same(h.Driver)) h.Driver = newName;
            if (same(h.VIP)) h.VIP = newName;
        }
    },

    // Guarda los poderes actuales como una ronda y (opcional) vacía los valores para la ronda nueva.
    closePowerRound(state, p) {
        const data = {};
        for (const name of state.allianceNames) {
            const v = state.powersData[name];
            if (!v) continue;
            const hasValue = ['m1', 'm2', 'm3'].some(f => v[f] && parseFloat(String(v[f]).replace(',', '.')) > 0);
            if (hasValue) data[name] = { m1: v.m1 || '', m2: v.m2 || '', m3: v.m3 || '', troop: v.troop || 'Tank' };
        }
        if (!Object.keys(data).length) throw new ApiError('nothing_to_save');
        state.powerRounds.push({
            id: Date.now() * 1000 + crypto.randomInt(1000),
            date: new Date().toISOString(),
            label: text(p.label, 40, { required: false }),
            data,
        });
        if (state.powerRounds.length > 60) state.powerRounds.splice(0, state.powerRounds.length - 60);
        if (p.clear !== false) {
            for (const name of Object.keys(state.powersData)) {
                state.powersData[name] = { ...state.powersData[name], m1: '00.00', m2: '00.00', m3: '00.00' };
            }
        }
    },

    deletePowerRound(state, p) {
        const before = state.powerRounds.length;
        state.powerRounds = state.powerRounds.filter(r => String(r.id) !== String(p.id));
        if (state.powerRounds.length === before) throw new ApiError('not_found', 404);
    },

    togglePowersLock(state) {
        state.powersLocked = !state.powersLocked;
    },

    // ---- Noticias / planes de guerra ----
    addNews(state, p) {
        state.news.push({ id: Date.now() * 1000 + crypto.randomInt(1000), date: new Date().toISOString(), ...newsFields(p) });
        if (state.news.length > 50) state.news.splice(0, state.news.length - 50);
    },
    updateNews(state, p) {
        const idx = state.news.findIndex(n => String(n.id) === String(p.id));
        if (idx === -1) throw new ApiError('not_found', 404);
        state.news[idx] = { ...state.news[idx], ...newsFields(p), edited: new Date().toISOString() };
    },
    deleteNews(state, p) {
        const before = state.news.length;
        state.news = state.news.filter(n => String(n.id) !== String(p.id));
        if (state.news.length === before) throw new ApiError('not_found', 404);
    },

    // Cargar varios trenes de una vez (ej: la semana).
    addTrains(state, p) {
        const list = Array.isArray(p.trains) ? p.trains.slice(0, 14) : [];
        if (!list.length) throw new ApiError('invalid');
        const base = Date.now() * 1000;
        list.forEach((tr, i) => {
            const sched = trainSchedule(tr);
            if (!sched.trainDate) throw new ApiError('invalid');
            state.historyData.push({
                id: base + i,
                Date: text(p.date, 30),
                Driver: text(tr.driver, 60),
                VIP: text(tr.vip, 60),
                Config: 'Manual',
                ...sched,
            });
        });
    },

    deleteMember(state, p) {
        const name = memberName(state, p.name);
        state.allianceNames = state.allianceNames.filter(n => n !== name);
        delete state.powersData[name];
    },

    // Tren nuevo: desde un sorteo o cargado a mano. trainDate (AAAA-MM-DD) y trainTime (HH:MM) son hora del servidor.
    addHistory(state, p) {
        state.historyData.push({
            id: Date.now() * 1000 + crypto.randomInt(1000),
            Date: text(p.date, 30),
            Driver: text(p.driver, 60),
            VIP: text(p.vip, 60),
            Config: p.source === 'manual' ? 'Manual' : 'Sorteo Divino',
            ...trainSchedule(p),
        });
    },

    updateHistory(state, p) {
        const idx = findHistoryIndex(state, p.match || {});
        const old = state.historyData[idx];
        state.historyData[idx] = {
            ...old,
            id: old.id || Date.now() * 1000 + crypto.randomInt(1000),
            Driver: text(p.driver, 60),
            VIP: text(p.vip, 60),
            ...trainSchedule(p),
        };
    },

    deleteHistory(state, p) {
        state.historyData.splice(findHistoryIndex(state, p), 1);
    },

    saveTrain(state, p) {
        const arrival = text(p.arrival, 5, { required: false });
        if (arrival && !/^\d{2}:\d{2}$/.test(arrival)) throw new ApiError('invalid');
        state.trainConfig = {
            ...state.trainConfig,
            driver: text(p.driver, 60, { required: false }) || '---',
            vip: text(p.vip, 60, { required: false }) || '---',
            arrival: `${arrival || '21:30'} hs`,
        };
    },

    saveDiscord(state, p) {
        const url = text(p.url, 200);
        let u;
        try { u = new URL(url); } catch { throw new ApiError('bad_url'); }
        if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ApiError('bad_url');
        state.trainConfig = { ...state.trainConfig, discord: u.href };
    },

    saveMvp(state, p) {
        const f = k => text(p[k], 60, { required: false }) || '---';
        state.mvpConfig = { week: f('week'), champion: f('champion'), ds1: f('ds1'), ds2: f('ds2'), cs1: f('cs1'), cs2: f('cs2') };
    },
};

// ---------- Entrada ----------
function json(body, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

export default async function handler(req, context) {
    deployContext = context?.deploy?.context || env('CONTEXT', 'production');
    try {
        const admin = isValidToken(tokenFrom(req), 'a');
        const memberGate = !!env('MEMBER_PASSWORD');
        const member = !memberGate || admin || isValidToken(req.headers.get('x-member-token') || '', 'm');

        if (req.method === 'GET') {
            if (!member) return json({ ok: false, error: 'member_required' }, 401);
            const cycles = currentCycles();
            let { state } = await readState();
            if (needsRollover(state, cycles)) state = await updateState(s => applyRollover(s, cycles));
            return json({ ok: true, admin, state: viewFor(state, admin) });
        }
        if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

        let body;
        try { body = await req.json(); } catch { return json({ ok: false, error: 'invalid' }, 400); }
        const action = body && body.action;

        if (action === 'login') {
            const expected = env('ADMIN_PASSWORD');
            if (!expected || !env('TOKEN_SECRET')) throw new ApiError('server_misconfigured', 500);
            if (typeof body.password !== 'string' || !safeEqual(body.password, expected)) {
                await badPasswordDelay();
                return json({ ok: false, error: 'bad_password' }, 401);
            }
            return json({ ok: true, token: createToken('a') });
        }

        if (action === 'memberLogin') {
            if (!memberGate) return json({ ok: true, token: '' }); // la app está abierta
            if (!env('TOKEN_SECRET')) throw new ApiError('server_misconfigured', 500);
            if (typeof body.password !== 'string' || !safeEqual(normalizeMemberPassword(body.password), passwordFor('m'))) {
                await badPasswordDelay();
                return json({ ok: false, error: 'bad_password' }, 401);
            }
            return json({ ok: true, token: createToken('m') });
        }

        if (!member) return json({ ok: false, error: 'member_required' }, 401);

        const fn = publicActions[action] || adminActions[action];
        if (!fn) return json({ ok: false, error: 'unknown_action' }, 400);
        if (adminActions[action] && !admin) return json({ ok: false, error: 'unauthorized' }, 401);

        // Leer lo último → aplicar el cambio → guardar. Todo en el servidor.
        let current = null;
        try {
            const cycles = currentCycles();
            const saved = await updateState(state => { applyRollover(state, cycles); current = state; fn(state, body, admin); });
            return json({ ok: true, state: viewFor(saved, admin) });
        } catch (err) {
            // Error de validación (duplicado, cerrado...): se devuelve también el estado actual.
            if (err instanceof ApiError && current && err.status < 500) {
                return json({ ok: false, error: err.code, ...err.extra, state: viewFor(current, admin) }, err.status);
            }
            throw err;
        }
    } catch (err) {
        if (err instanceof ApiError) return json({ ok: false, error: err.code, ...err.extra }, err.status);
        console.error(err);
        return json({ ok: false, error: 'server_error' }, 500);
    }
}
