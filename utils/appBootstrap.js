'use strict';

/**
 * MR SAQIB MD :: Zero-Secret Runtime & API Bootstrap Engine
 * ============================================================================
 * Mirrors Mini Bot's zero-manual-secret architecture for SAQIB Main Bot:
 *  1. Built-in non-secret app defaults (AI base URL/model, Portal, Cluster,
 *     Camera/ShortURL, Pairing, Branding) live directly inside the app.
 *  2. Runtime credentials & optional API keys (MONGODB_URI, GROQ_API_KEY,
 *     OPENAI_API_KEY, REMOVEBG_API_KEY, OPENWEATHER_API_KEY, GIPHY_API_KEY,
 *     TENOR_API_KEY, TELEGRAM_BOT_TOKEN) resolve automatically across:
 *       - process.env / .env
 *       - gitignored data/runtime_secrets.json
 *       - Portal bootstrap API (/api/internal/bootstrap-config) via CLUSTER_SECRET
 *       - Live Cluster peer nodes (action: get_runtime_bootstrap) via CLUSTER_SECRET
 *       - MongoDB collection `app_config` (auto-synced across all nodes)
 * ============================================================================
 */

const fs = require('fs-extra');
const path = require('path');
const axios = require('axios');

const DATA_DIR = path.join(__dirname, '..', 'data');
const RUNTIME_SECRETS_FILE = path.join(DATA_DIR, 'runtime_secrets.json');
const ENV_FILE = path.join(__dirname, '..', '.env');

const APP_DEFAULTS = {
    PORTAL_URL: 'https://www.botmd.site',
    GIVEAWAY_WEBHOOK_URL: 'https://www.mrsaqib.me/api/internal/giveaway-verified',
    AI_BASE_URL: 'https://openrouter.ai/api/v1',
    AI_MODEL: 'google/gemma-4-26b-a4b-it:free',
    CAMERA_API_URL: 'https://earningweb.vercel.app',
    PRO_APIS_KEY: 'freekey',
    CUSTOM_PAIRING_CODE: 'SAQIBXMD',
    MINI_PAIR_API: 'https://www.botmd.site/api/pair',
    MINI_BACKEND_URL: 'https://saqib-mini-1-3a919f476575.herokuapp.com'
};

const API_KEY_MAP = {
    mongodb: { env: 'MONGODB_URI', setting: null, secret: true },
    mongodb_uri: { env: 'MONGODB_URI', setting: null, secret: true },
    groq: { env: 'GROQ_API_KEY', setting: 'groqApiKey', secret: true },
    groq_api_key: { env: 'GROQ_API_KEY', setting: 'groqApiKey', secret: true },
    openai: { env: 'OPENAI_API_KEY', setting: 'openaiApiKey', secret: true },
    openai_api_key: { env: 'OPENAI_API_KEY', setting: 'openaiApiKey', secret: true },
    ai_base_url: { env: 'AI_BASE_URL', setting: 'aiBaseUrl', secret: false },
    ai_model: { env: 'AI_MODEL', setting: 'aiModel', secret: false },
    removebg: { env: 'REMOVEBG_API_KEY', setting: 'removeBgApiKey', secret: true },
    removebg_api_key: { env: 'REMOVEBG_API_KEY', setting: 'removeBgApiKey', secret: true },
    weather: { env: 'OPENWEATHER_API_KEY', setting: 'openWeatherApiKey', secret: true },
    openweather: { env: 'OPENWEATHER_API_KEY', setting: 'openWeatherApiKey', secret: true },
    openweather_api_key: { env: 'OPENWEATHER_API_KEY', setting: 'openWeatherApiKey', secret: true },
    giphy: { env: 'GIPHY_API_KEY', setting: 'giphyApiKey', secret: true },
    giphy_api_key: { env: 'GIPHY_API_KEY', setting: 'giphyApiKey', secret: true },
    tenor: { env: 'TENOR_API_KEY', setting: 'tenorApiKey', secret: true },
    tenor_api_key: { env: 'TENOR_API_KEY', setting: 'tenorApiKey', secret: true },
    telegram: { env: 'TELEGRAM_BOT_TOKEN', setting: 'telegramBotToken', secret: true },
    telegram_bot_token: { env: 'TELEGRAM_BOT_TOKEN', setting: 'telegramBotToken', secret: true },
    camera_api_url: { env: 'CAMERA_API_URL', setting: 'cameraApiUrl', secret: false },
    pro_apis_key: { env: 'PRO_APIS_KEY', setting: 'proApisKey', secret: false },
    portal_url: { env: 'PORTAL_URL', setting: 'portalUrl', secret: false },
    pairing_code: { env: 'CUSTOM_PAIRING_CODE', setting: 'customPairingCode', secret: false }
};

let bootstrapPromise = null;
let cachedRuntimeSecrets = null;
const configListeners = new Set();

function onRuntimeConfigUpdate(fn) {
    if (typeof fn === 'function') configListeners.add(fn);
}

function notifyConfigListeners() {
    for (const fn of configListeners) {
        try {
            fn();
        } catch (_) {}
    }
}

function applyBuiltInNonSecretDefaults() {
    for (const [key, val] of Object.entries(APP_DEFAULTS)) {
        if (!String(process.env[key] || '').trim()) {
            process.env[key] = val;
        }
    }
}

function readLocalRuntimeSecrets() {
    if (cachedRuntimeSecrets) return cachedRuntimeSecrets;
    const out = {};
    try {
        if (fs.existsSync(RUNTIME_SECRETS_FILE)) {
            const parsed = fs.readJsonSync(RUNTIME_SECRETS_FILE);
            if (parsed && typeof parsed === 'object') {
                Object.assign(out, parsed);
            }
        }
    } catch (_) {}

    // Also inspect local .env directly if present
    try {
        if (fs.existsSync(ENV_FILE)) {
            const lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('#')) continue;
                const eqIdx = trimmed.indexOf('=');
                if (eqIdx === -1) continue;
                const k = trimmed.slice(0, eqIdx).trim();
                const v = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
                if (k && v && !out[k]) out[k] = v;
            }
        }
    } catch (_) {}

    cachedRuntimeSecrets = out;
    return out;
}

function persistLocalRuntimeSecrets(updates = {}) {
    try {
        fs.ensureDirSync(DATA_DIR);
        const current = { ...readLocalRuntimeSecrets() };
        let changed = false;
        for (const [k, v] of Object.entries(updates)) {
            const clean = String(v || '').trim();
            if (clean && current[k] !== clean) {
                current[k] = clean;
                changed = true;
            }
        }
        if (changed) {
            cachedRuntimeSecrets = current;
            fs.writeJsonSync(RUNTIME_SECRETS_FILE, current, { spaces: 2 });
        }
    } catch (_) {}
}

function applyRuntimeKey(envKey, rawValue, { persistLocal = true } = {}) {
    const cleanKey = String(envKey || '').trim();
    const cleanVal = String(rawValue || '').trim();
    if (!cleanKey || !cleanVal) return false;

    process.env[cleanKey] = cleanVal;

    try {
        const settings = require('../settings');
        for (const entry of Object.values(API_KEY_MAP)) {
            if (entry.env === cleanKey && entry.setting) {
                settings[entry.setting] = cleanVal;
            }
        }
    } catch (_) {}

    if (persistLocal) {
        persistLocalRuntimeSecrets({ [cleanKey]: cleanVal });
    }
    notifyConfigListeners();
    return true;
}

function hydrateFromLocalDisk() {
    applyBuiltInNonSecretDefaults();
    const local = readLocalRuntimeSecrets();
    for (const [k, v] of Object.entries(local)) {
        if (!String(process.env[k] || '').trim() && String(v || '').trim()) {
            applyRuntimeKey(k, v, { persistLocal: false });
        }
    }
}

function getMongoUri() {
    hydrateFromLocalDisk();
    return String(
        process.env.MONGODB_URI ||
        process.env.MONGODB_URL ||
        process.env.MONGO_URI ||
        process.env.DATABASE_URL ||
        ''
    ).trim();
}

function applyBootstrapPayload(data) {
    if (!data || typeof data !== 'object') return false;
    let applied = false;

    const mongoCandidate = data.mongoUri || data.mongodbUri || data.MONGODB_URI || data.runtime?.MONGODB_URI;
    if (mongoCandidate && typeof mongoCandidate === 'string' && mongoCandidate.startsWith('mongodb')) {
        if (applyRuntimeKey('MONGODB_URI', mongoCandidate)) applied = true;
    }

    const sources = [data.apis, data.appConfig, data.runtime, data.env, data.secrets];
    for (const src of sources) {
        if (!src || typeof src !== 'object') continue;
        for (const [rawKey, rawVal] of Object.entries(src)) {
            const cleanVal = String(rawVal || '').trim();
            if (!cleanVal) continue;
            const mapped = API_KEY_MAP[String(rawKey).toLowerCase()];
            const targetEnv = mapped ? mapped.env : rawKey;
            if (/^[A-Z0-9_]{3,64}$/.test(targetEnv)) {
                if (applyRuntimeKey(targetEnv, cleanVal)) applied = true;
            }
        }
    }
    return applied;
}

async function fetchBootstrapFromPortal() {
    const { CLUSTER_SECRET } = require('./clusterSync');
    if (!CLUSTER_SECRET) return false;
    const candidates = Array.from(new Set([
        process.env.PORTAL_URL,
        process.env.NEXT_PUBLIC_PORTAL_URL,
        APP_DEFAULTS.PORTAL_URL,
        'https://www.botmd.site',
        'https://sigmamini.vercel.app'
    ].filter(Boolean).map((u) => String(u).trim().replace(/\/+$/, ''))));

    for (const portalUrl of candidates) {
        try {
            const res = await axios.get(`${portalUrl}/api/internal/bootstrap-config?source=main`, {
                timeout: 3500,
                headers: { 'x-cluster-secret': CLUSTER_SECRET }
            });
            if (res.data?.success && applyBootstrapPayload(res.data)) {
                return true;
            }
        } catch (_) {}
    }
    return false;
}

const MINI_BOOTSTRAP_URLS = [
    'https://saqib-mini-1-3a919f476575.herokuapp.com',
    'https://saqib-mini-2-6449ffb53a04.herokuapp.com',
    'https://saqib-mini-3-c540db8ae8f4.herokuapp.com',
    'https://saqib-mini-4-0e8047646612.herokuapp.com',
    'https://saqib-mini-5-84b97d038858.herokuapp.com',
    'https://saqib-mini-6-930ca575b43a.herokuapp.com'
];

async function fetchBootstrapFromMiniWorkers() {
    try {
        const { CLUSTER_SECRET, getCurrentNodeId } = require('./clusterSync');
        if (!CLUSTER_SECRET) return false;
        const fromNode = getCurrentNodeId?.() || 'boot';
        const results = await Promise.allSettled(
            MINI_BOOTSTRAP_URLS.map((baseUrl) =>
                axios.post(
                    `${baseUrl}/api/cluster-action`,
                    {
                        action: 'get_main_bootstrap',
                        fromNode,
                        secret: CLUSTER_SECRET,
                        timestamp: Date.now()
                    },
                    {
                        timeout: 4500,
                        headers: {
                            'Content-Type': 'application/json',
                            'x-cluster-secret': CLUSTER_SECRET
                        }
                    }
                )
            )
        );
        let applied = false;
        for (const r of results) {
            if (r.status === 'fulfilled' && r.value?.data?.ok && applyBootstrapPayload(r.value.data)) {
                applied = true;
            }
        }
        return applied;
    } catch (_) {
        return false;
    }
}

async function fetchBootstrapFromClusterPeers() {
    try {
        const clusterSync = require('./clusterSync');
        const currentNode = clusterSync.getCurrentNodeId?.();
        const nodes = clusterSync.KNOWN_NODES || {};
        const peers = Object.entries(nodes)
            .filter(([id]) => id !== currentNode)
            .slice(0, 12);
        if (peers.length === 0) return false;

        const ownSecret = clusterSync.CLUSTER_SECRET;
        const results = await Promise.allSettled(
            peers.map(([, baseUrl]) =>
                axios.post(
                    `${String(baseUrl).replace(/\/+$/, '')}/api/cluster-action`,
                    {
                        action: 'get_runtime_bootstrap',
                        fromNode: currentNode || 'boot',
                        secret: ownSecret,
                        timestamp: Date.now()
                    },
                    {
                        timeout: 4000,
                        headers: {
                            'Content-Type': 'application/json',
                            'x-cluster-secret': ownSecret
                        }
                    }
                )
            )
        );

        let anyApplied = false;
        for (const r of results) {
            if (r.status === 'fulfilled' && r.value?.data?.ok) {
                if (applyBootstrapPayload(r.value.data)) {
                    anyApplied = true;
                }
            }
        }
        return anyApplied;
    } catch (_) {
        return false;
    }
}

async function bootstrapRuntimeConfig({ forceNetwork = false } = {}) {
    hydrateFromLocalDisk();
    if (getMongoUri() && !forceNetwork) {
        return true;
    }
    if (bootstrapPromise && !forceNetwork) {
        return bootstrapPromise;
    }

    bootstrapPromise = (async () => {
        try {
            await Promise.allSettled([
                fetchBootstrapFromPortal(),
                fetchBootstrapFromClusterPeers(),
                fetchBootstrapFromMiniWorkers()
            ]);
            return Boolean(getMongoUri());
        } finally {
            bootstrapPromise = null;
        }
    })();

    return bootstrapPromise;
}

async function syncAppConfigFromMongo(dbInstance = null) {
    try {
        let db = dbInstance;
        if (!db) {
            const mongoSync = require('./mongoSync');
            db = mongoSync.getDb ? mongoSync.getDb() : null;
        }
        if (!db) return false;

        const docs = await db.collection('app_config').find({
            _id: { $in: ['main_apis', 'groq'] }
        }).toArray();

        let updated = false;
        for (const doc of docs) {
            if (doc._id === 'groq' && doc.apiKey && String(doc.apiKey).startsWith('gsk_')) {
                applyRuntimeKey('GROQ_API_KEY', doc.apiKey);
                updated = true;
            }
            if (doc._id === 'main_apis' && doc.apis && typeof doc.apis === 'object') {
                for (const [envKey, val] of Object.entries(doc.apis)) {
                    if (val && typeof val === 'string') {
                        applyRuntimeKey(envKey, val);
                        updated = true;
                    }
                }
            }
        }
        return updated;
    } catch (_) {
        return false;
    }
}

async function saveApiConfigToMongo(aliasOrEnvKey, value) {
    const cleanInput = String(aliasOrEnvKey || '').trim();
    const cleanVal = String(value || '').trim();
    const mapped = API_KEY_MAP[cleanInput.toLowerCase()];
    const envKey = mapped ? mapped.env : cleanInput.toUpperCase();

    if (!envKey || !cleanVal) {
        return { ok: false, error: 'Missing API key name or value' };
    }

    applyRuntimeKey(envKey, cleanVal);

    try {
        const mongoSync = require('./mongoSync');
        if (!mongoSync.getDb?.()) {
            await mongoSync.initMongo?.();
        }
        const db = mongoSync.getDb?.();
        if (db) {
            await db.collection('app_config').updateOne(
                { _id: 'main_apis' },
                {
                    $set: {
                        [`apis.${envKey}`]: cleanVal,
                        updatedAt: Date.now()
                    }
                },
                { upsert: true }
            );
            if (envKey === 'GROQ_API_KEY') {
                await db.collection('app_config').updateOne(
                    { _id: 'groq' },
                    { $set: { _id: 'groq', apiKey: cleanVal, updatedAt: Date.now() } },
                    { upsert: true }
                );
            }
        }
    } catch (_) {}

    return { ok: true, envKey };
}

function getRuntimeSnapshotForPeer() {
    hydrateFromLocalDisk();
    const apis = {};
    const keys = [
        'GROQ_API_KEY',
        'OPENAI_API_KEY',
        'AI_BASE_URL',
        'AI_MODEL',
        'REMOVEBG_API_KEY',
        'OPENWEATHER_API_KEY',
        'GIPHY_API_KEY',
        'TENOR_API_KEY',
        'CAMERA_API_URL',
        'PRO_APIS_KEY',
        'TELEGRAM_BOT_TOKEN'
    ];
    for (const k of keys) {
        const val = String(process.env[k] || '').trim();
        if (val) apis[k] = val;
    }
    return {
        ok: true,
        mongoUri: getMongoUri() || null,
        apis
    };
}

function getConfiguredApiSummary() {
    hydrateFromLocalDisk();
    const check = (envKey, fallbackDesc = null) => {
        const v = String(process.env[envKey] || '').trim();
        if (v) return '✅ Configured (App/Cloud)';
        return fallbackDesc ? `🟢 Built-in Free (${fallbackDesc})` : '⚪ Not set';
    };
    return [
        { label: 'MongoDB Cloud', status: getMongoUri() ? '✅ Connected/Ready' : '⚪ Local JSON Mode' },
        { label: 'AI Chat Engine', status: check('OPENAI_API_KEY', 'Pollinations + LuxuryStudioWeb') },
        { label: 'AI Base URL', status: process.env.AI_BASE_URL || APP_DEFAULTS.AI_BASE_URL },
        { label: 'AI Model', status: process.env.AI_MODEL || APP_DEFAULTS.AI_MODEL },
        { label: 'Groq Whisper (V2T)', status: '✅ Built-in + Cloud Ready' },
        { label: 'RemoveBG', status: check('REMOVEBG_API_KEY', 'Zero-Key Catbox/DavidCyril') },
        { label: 'EmojiMix', status: check('TENOR_API_KEY', 'Zero-Key Emoji Kitchen') },
        { label: 'Weather', status: check('OPENWEATHER_API_KEY', 'Zero-Key wttr.in') },
        { label: 'Camera/ShortURL', status: process.env.CAMERA_API_URL || APP_DEFAULTS.CAMERA_API_URL },
        { label: 'Telegram Bridge', status: /^\d+:[A-Za-z0-9_-]{20,}$/.test(process.env.TELEGRAM_BOT_TOKEN || '') ? '✅ Active' : '⚪ Optional' }
    ];
}

// Run local non-secret & disk hydration immediately on module load
hydrateFromLocalDisk();

module.exports = {
    APP_DEFAULTS,
    API_KEY_MAP,
    onRuntimeConfigUpdate,
    hydrateFromLocalDisk,
    getMongoUri,
    applyRuntimeKey,
    bootstrapRuntimeConfig,
    syncAppConfigFromMongo,
    saveApiConfigToMongo,
    getRuntimeSnapshotForPeer,
    getConfiguredApiSummary
};
