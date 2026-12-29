'use strict';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!(globalThis.__activeFloodMsgIds instanceof Set)) {
    globalThis.__activeFloodMsgIds = new Set();
}

const socketDeleteQueues = new WeakMap();

function markFloodMsgId(msgId) {
    if (!msgId) return;
    const set = globalThis.__activeFloodMsgIds;
    set.add(msgId);
    if (set.size > 1000) {
        const first = set.values().next().value;
        if (first) set.delete(first);
    }
}

function isFloodMsgId(msgId) {
    return Boolean(msgId && globalThis.__activeFloodMsgIds?.has(msgId));
}

function isSocketOpen(sock) {
    if (!sock?.ws) return true;
    return Boolean(sock.ws.isOpen || sock.ws.socket?.readyState === 1);
}

async function waitForSocketBackpressure(sock, maxBufferedBytes = 256 * 1024) {
    const buffered = Number(sock?.ws?.socket?.bufferedAmount || 0);
    if (buffered > maxBufferedBytes) {
        await sleep(150);
    }
}

function getRssMb() {
    try {
        return Math.round(process.memoryUsage().rss / (1024 * 1024));
    } catch (_) {
        return 0;
    }
}

function getHeapUsedMb() {
    try {
        return Math.round(process.memoryUsage().heapUsed / (1024 * 1024));
    } catch (_) {
        return 0;
    }
}

function trackAndPruneFloodLog(trackedIds, msgId, rawMessage, targetJid, keepRolling = 6) {
    if (!msgId) return;
    markFloodMsgId(msgId);
    if (!rawMessage || !globalThis.messageLogs || typeof globalThis.messageLogs !== 'object') {
        return;
    }
    globalThis.messageLogs[msgId] = {
        rawMessage,
        text: '',
        remoteJid: targetJid,
        fromMe: true,
        timestamp: Date.now()
    };
    trackedIds.push(msgId);
    while (trackedIds.length > keepRolling) {
        const oldestId = trackedIds.shift();
        if (oldestId && oldestId !== msgId) {
            delete globalThis.messageLogs[oldestId];
        }
    }
}

function purgeTrackedFloodLogs(trackedIds) {
    if (!Array.isArray(trackedIds) || trackedIds.length === 0) return;
    if (globalThis.messageLogs && typeof globalThis.messageLogs === 'object') {
        while (trackedIds.length > 0) {
            const id = trackedIds.shift();
            if (id) delete globalThis.messageLogs[id];
        }
    } else {
        trackedIds.length = 0;
    }
}

async function reclaimServerMemoryIfNeeded(memoryGuard, trackedIds, softMb = 220, hardMb = 300) {
    const rssMb = getRssMb();
    const heapMb = getHeapUsedMb();
    const isHard = rssMb >= hardMb || heapMb >= 195;
    const isSoft = isHard || rssMb >= softMb || heapMb >= 155;
    if (!isSoft) return 0;

    purgeTrackedFloodLogs(trackedIds);
    if (isHard && memoryGuard && typeof memoryGuard.pruneAll === 'function') {
        try { memoryGuard.pruneAll('critical'); } catch (_) {}
    }
    if (typeof global.gc === 'function') {
        try { global.gc(); } catch (_) {}
    }
    if (isHard) {
        await sleep(900);
        return 900;
    }
    await sleep(100);
    return 100;
}

function createSequentialDeleteForMeQueue(sock, targetJid, options = {}) {
    const {
        delayMs = 400,
        maxQueue = 600,
        initialWaitMs = 350
    } = options;

    if (!sock || typeof sock !== 'object') {
        return { enqueue() {}, async flushShort() {}, pendingCount() { return 0; } };
    }

    let state = socketDeleteQueues.get(sock);
    if (!state) {
        state = { queue: [], running: false, drainPromise: null };
        socketDeleteQueues.set(sock, state);
    }

    const drain = async () => {
        if (state.running) return;
        state.running = true;
        let consecutiveErrors = 0;
        try {
            await sleep(initialWaitMs);
            while (state.queue.length > 0) {
                if (global.isServerShuttingDown || !isSocketOpen(sock)) {
                    state.queue.length = 0;
                    break;
                }
                const item = state.queue.shift();
                if (!item?.id || !item?.jid) continue;

                await waitForSocketBackpressure(sock, 256 * 1024);
                try {
                    await Promise.race([
                        sock.chatModify(
                            {
                                deleteForMe: {
                                    deleteMedia: true,
                                    key: {
                                        id: item.id,
                                        remoteJid: item.jid,
                                        fromMe: true
                                    },
                                    timestamp: item.ts
                                }
                            },
                            item.jid
                        ),
                        new Promise((_, rej) => setTimeout(() => rej(new Error('deleteForMe timeout')), 8000))
                    ]);
                    consecutiveErrors = 0;
                } catch (_) {
                    consecutiveErrors++;
                    if (consecutiveErrors >= 5) {
                        state.queue.length = 0;
                        break;
                    }
                    await sleep(800);
                }

                if (state.queue.length > 0) {
                    await sleep(delayMs);
                }
            }
        } finally {
            state.running = false;
            state.drainPromise = null;
        }
    };

    return {
        enqueue(id, ts, overrideJid) {
            const jid = overrideJid || targetJid;
            if (!id || !jid || typeof sock?.chatModify !== 'function') return;
            if (state.queue.length >= maxQueue) state.queue.shift();
            state.queue.push({ id, jid, ts: Number(ts || Math.floor(Date.now() / 1000)) });
            if (!state.running) {
                state.drainPromise = drain();
            }
        },
        async flushShort(timeoutMs = 1500) {
            if (!state.drainPromise) return;
            await Promise.race([state.drainPromise, sleep(timeoutMs)]);
        },
        pendingCount() {
            return state.queue.length;
        }
    };
}

module.exports = {
    sleep,
    markFloodMsgId,
    isFloodMsgId,
    isSocketOpen,
    waitForSocketBackpressure,
    getRssMb,
    getHeapUsedMb,
    trackAndPruneFloodLog,
    purgeTrackedFloodLogs,
    reclaimServerMemoryIfNeeded,
    createSequentialDeleteForMeQueue
};
