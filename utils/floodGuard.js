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
    if (set.size > 3000) {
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

async function waitForSocketBackpressure(sock, maxBufferedBytes = 512 * 1024, maxWaitMs = 2000) {
    const deadline = Date.now() + maxWaitMs;
    while (isSocketOpen(sock) && Number(sock?.ws?.socket?.bufferedAmount || 0) > maxBufferedBytes) {
        if (Date.now() >= deadline) break;
        await sleep(50);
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

async function reclaimServerMemoryIfNeeded(memoryGuard, trackedIds, softMb = 240, hardMb = 320, allowSleep = true) {
    purgeTrackedFloodLogs(trackedIds);
    const rssMb = getRssMb();
    const heapMb = getHeapUsedMb();
    const isHard = rssMb >= hardMb || heapMb >= 195;
    const isSoft = isHard || rssMb >= softMb || heapMb >= 145;
    if (!isSoft) return 0;

    if (memoryGuard && typeof memoryGuard.pruneAll === 'function') {
        try { memoryGuard.pruneAll(isHard ? 'critical' : 'normal'); } catch (_) {}
    }
    if (typeof global.gc === 'function') {
        try { global.gc(); } catch (_) {}
    }
    if (isHard && allowSleep) {
        await sleep(180);
        if (typeof global.gc === 'function') {
            try { global.gc(); } catch (_) {}
        }
        return 180;
    }
    return 0;
}

function createSequentialDeleteForMeQueue(sock, targetJid, options = {}) {
    const {
        delayMs = 250,
        maxQueue = 2600,
        initialWaitMs = 500
    } = options;

    if (!sock || typeof sock !== 'object') {
        return {
            enqueue() {},
            pause() {},
            resume() {},
            async flushShort() {},
            pendingCount() { return 0; }
        };
    }

    let state = socketDeleteQueues.get(sock);
    if (!state) {
        state = { queue: [], running: false, paused: false, drainPromise: null };
        socketDeleteQueues.set(sock, state);
    }

    const drain = async () => {
        if (state.running) return;
        state.running = true;
        let consecutiveErrors = 0;
        try {
            await sleep(initialWaitMs);
            while (state.queue.length > 0 && !state.paused) {
                if (global.isServerShuttingDown || !isSocketOpen(sock)) {
                    state.queue.length = 0;
                    break;
                }
                const item = state.queue.shift();
                if (!item?.id || !item?.jid) continue;

                await waitForSocketBackpressure(sock, 512 * 1024);
                if (state.paused) {
                    state.queue.unshift(item);
                    break;
                }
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
                        new Promise((_, rej) => setTimeout(() => rej(new Error('deleteForMe timeout')), 4500))
                    ]);
                    consecutiveErrors = 0;
                } catch (_) {
                    consecutiveErrors++;
                    if (consecutiveErrors >= 5) {
                        state.queue.length = 0;
                        break;
                    }
                    await sleep(400);
                }

                if (state.queue.length > 0 && !state.paused) {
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
            if (!state.paused && !state.running) {
                state.drainPromise = drain();
            }
        },
        pause() {
            state.paused = true;
        },
        resume() {
            state.paused = false;
            if (state.queue.length > 0 && !state.running) {
                state.drainPromise = drain();
            }
        },
        async flushShort(timeoutMs = 2000) {
            state.paused = false;
            if (state.queue.length > 0 && !state.running) {
                state.drainPromise = drain();
            }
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
