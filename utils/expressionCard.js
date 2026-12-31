'use strict';

/**
 * MR SAQIB MD :: Visual Expression Cards (Love, Thanks & Sorry + Sad Lines)
 * ============================================================================
 * Renders glowing 1200x675 dark-aesthetic cards (sharp + SVG) combining:
 * - Curated 3D Chibi couple artwork from 30 verified HTTPS image URLs
 * - Target user's circular WhatsApp DP in a glowing neon aura ring
 * - Bold typography + theme-matched sparkles / rain particles
 * - Bilingual Roman-Urdu / Urdu emotional & sad shayari captions with @user mentions top & bottom
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const axios = require('axios');
const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const { fetchUserPfpBuffer, generateDefaultAvatar } = require('./welcomeCard');
const settings = require('../settings');

const EXPRESSION_IMAGE_URLS = {
    love: [
        'https://i.pinimg.com/736x/6c/39/82/6c39824d67f5530311900c4236d22b2e.jpg',
        'https://i.pinimg.com/736x/b4/fb/62/b4fb62451a83f0599715b556287941d4.jpg',
        'https://i.pinimg.com/736x/ab/a5/50/aba550727fbbd30b7c09c11a1e84ee82.jpg',
        'https://i.pinimg.com/736x/71/63/22/7163227b43d2a03451945456e14442cf.jpg',
        'https://i.pinimg.com/736x/21/6d/cd/216dcdb8bf43c87d3c03c90f6e544bc0.jpg',
        'https://i.pinimg.com/736x/3b/ce/e4/3bcee4cb067a4d15ddde51dfef6024e9.jpg',
        'https://i.pinimg.com/736x/a4/fe/b0/a4feb0cc118946e5bae13f35473d1b9c.jpg',
        'https://i.pinimg.com/736x/12/ea/f8/12eaf8cf0390a5fee664a20490c88045.jpg',
        'https://i.pinimg.com/736x/6a/7c/4c/6a7c4c8c64895db20172d7d5a8ff4119.jpg',
        'https://i.pinimg.com/736x/b1/83/6f/b1836f0477ac35bbc908eddbd700ba9a.jpg'
    ],
    thanks: [
        'https://i.pinimg.com/736x/04/ae/9a/04ae9aab1d2f1f86e54d59a5d5ddc4a8.jpg',
        'https://i.pinimg.com/736x/ce/e2/ed/cee2eda66a08500bed94c1eedfeceb9c.jpg',
        'https://i.pinimg.com/736x/50/f7/01/50f7017c85c71baae11b5cb861571b9d.jpg',
        'https://i.pinimg.com/736x/04/ae/c0/04aec0b9c8b6d8f82f994bc66bff8157.jpg',
        'https://i.pinimg.com/736x/94/85/c0/9485c0e3a31be27485d2e1416e1817c0.jpg',
        'https://i.pinimg.com/736x/62/29/e5/6229e584933e0ea13e6e9983f213964f.jpg',
        'https://i.pinimg.com/736x/2d/e9/3a/2de93a8f5b1a079630970ef3edc2bcb7.jpg',
        'https://i.pinimg.com/736x/dc/a7/ec/dca7ec0b5fdda3633d74b1e592ff29b8.jpg',
        'https://i.pinimg.com/736x/ce/bb/96/cebb96654cf55cd7757210474ac8e430.jpg',
        'https://i.pinimg.com/736x/02/44/d9/0244d9a6a51e92f42c1d985be7ff8c98.jpg'
    ],
    sorry: [
        'https://i.pinimg.com/736x/93/d6/57/93d657103afc18a30632c8d220b793a0.jpg',
        'https://i.pinimg.com/736x/ce/86/1e/ce861e8781c490c64ced322b9cf94466.jpg',
        'https://i.pinimg.com/736x/a1/52/82/a152823176021e850744983a449e0490.jpg',
        'https://i.pinimg.com/736x/12/bd/b5/12bdb5eee67bbe0dc4cdab7ee61b6086.jpg',
        'https://i.pinimg.com/736x/4b/8c/89/4b8c8928567c9688a9eaa6ce14ee8b62.jpg',
        'https://i.pinimg.com/736x/cd/9c/a6/cd9ca6e3e1bf5188bddccaa0775b50f3.jpg',
        'https://i.pinimg.com/736x/9d/a3/1e/9da31e8994287e2972de46b7900bf9b2.jpg',
        'https://i.pinimg.com/736x/f4/a5/43/f4a543878dbfb84fc3456fea4538f0fc.jpg',
        'https://i.pinimg.com/736x/d4/89/c0/d489c0958e7e6ee95aa6a799a12b3a9a.jpg',
        'https://i.pinimg.com/736x/a8/b9/6b/a8b96bb70fa904fea90809a48908ea11.jpg'
    ]
};

const EXPRESSION_LINES = {
    love: [
        "❝ Tum meri zindagi ka wo haseen khwab ho,\n   Jiske bina meri har subah aur har shaam adhoori hai... ❤️ ❞",
        "❝ Tujhe dekh kar hi dil ko sukoon milta hai,\n   Tere bina yeh poora jahan viran lagta hai... 🌹 ❞",
        "❝ Pyar lafzon ka mohtaj nahi hota jani,\n   Dil ki har dhadkan par sirf tumhara naam likha hai... 💖 ❞",
        "❝ Khuda kare hamara saath kabhi na chhoote,\n   Meri har dua mein sirf tumhari khushi shamil rahe... 💍 ❞",
        "❝ You are my today, my tomorrow, and my forever.\n   Dil ke sabse kareeb sirf aap ho... ✨💕 ❞"
    ],
    thanks: [
        "❝ Dil ki gehraiyon se shukriya!\n   Aapki mohabbat aur saath ne mera din roshan kar diya... 🌸 ❞",
        "❝ JazakAllahu Khairan! Aap jaise log naseeb walon ko milte hain,\n   Hamesha khush rahein aur muskurate rahein... ✨ ❞",
        "❝ Shukriya kehne ke liye lafz kam pad jate hain,\n   Bas dua hai ke Allah aapko har khushi ata farmaye... 💖 ❞",
        "❝ Thank you from the bottom of my heart!\n   Dosti aur wafa ki sabse pyari misaal aap ho... 💐 ❞",
        "❝ Aapki madad aur izzat ka bohot shukriya jani,\n   Hamesha aapke liye dua-go rahenge... 🤝🌷 ❞"
    ],
    sorry: [
        "❝ Maaf kar do na... galti insaan se hi hoti hai,\n   Par tumhari khamoshi andar hi andar tod deti hai... 🥀💔 ❞",
        "❝ I am truly sorry from the deepest corner of my heart.\n   Tumse naraazgi bardasht nahi hoti, bas ek baar muskura do... 🥺🌧️ ❞",
        "❝ Dil dukhane ka irada kabhi nahi tha mera,\n   Aankhon mein aansu aur dil mein bas tumhari yaad hai... 💔🕯️ ❞",
        "❝ Narazgi itni lambi bhi achi nahi hoti jani,\n   Maana galti meri thi, par saza itni gehri na do ke saans bhaari lage... 🥀🖤 ❞",
        "❝ Kabhi kabhi ek chhoti si galti sab kuch chheen leti hai,\n   Dil se maafi maangta hoon — wapas aa jao, bohot yaad aate ho... 🥺💧 ❞",
        "❝ Log kehte hain waqt har zakhm bhar deta hai,\n   Par sach yeh hai ke apno ki kami kabhi poori nahi hoti... I am sorry! 🌧️💔 ❞"
    ],
    newyear: [
        "❝ Naya Saal 2027 Mubarak Ho! ✨🎆\n   Allah kare yeh saal aapki zindagi mein khushiyan, sehat aur kamyabiyan laye... 🥂💖 ❞",
        "❝ Goodbye 2026, Welcome 2027! 🎉🌟\n   Har subah nayi umeed, har shaam sukoon aur har din kamyabi se bhara ho... Happy New Year! 🥳✨ ❞",
        "❝ Dua hai ke 2027 aapke liye barkat aur rehmat ka saal sabit ho,\n   Aapke har khwab poore hon aur muskurahat hamesha qaim rahe... 🎆🤲💫 ❞",
        "❝ Wishing you 365 days of joy, 52 weeks of success & endless blessings!\n   Naya Saal bohot bohot mubarak ho jani... 🎉🥂🌟 ❞",
        "❝ Purane gham bhool kar naye safar ka aaghaz karein,\n   Happy New Year 2027! Khuda aapko hamesha khush aur salamat rakhe... 🎇❤️✨ ❞"
    ]
};

const CARD_THEMES = {
    love: {
        react: '💖',
        title: 'I LOVE YOU',
        headerTag: '❤️ *I LOVE YOU* ❤️',
        cardBadge: 'Forever & Always 💖',
        footerMood: 'Endless Love & Loyalty 💕',
        bg0: '#4d0b24',
        bg1: '#230512',
        bg2: '#0b0106',
        aura: '#ff1e63',
        neon: '#ff3b7f',
        ring: '#ff85b3',
        subColor: '#ff9ec4',
        particleColor: '#ffd6e7',
        isRain: false
    },
    thanks: {
        react: '🌸',
        title: 'THANK YOU',
        headerTag: '🌸 *THANK YOU SO MUCH* 🌸',
        cardBadge: 'From The Heart ✨',
        footerMood: 'JazakAllahu Khairan · Forever Grateful 🤝',
        bg0: '#094233',
        bg1: '#04221a',
        bg2: '#010d09',
        aura: '#10b981',
        neon: '#2dd4bf',
        ring: '#6ee7b7',
        subColor: '#a7f3d0',
        particleColor: '#fde68a',
        isRain: false
    },
    sorry: {
        react: '🥀',
        title: 'I AM SORRY',
        headerTag: '🥀 *DIL SE MAAFI · I AM SORRY* 💔',
        cardBadge: 'Please Forgive Me 🥺',
        footerMood: 'Khamoshi Tor Do · Dil Se Maafi 🌧️',
        bg0: '#172554',
        bg1: '#0c132d',
        bg2: '#040712',
        aura: '#3b82f6',
        neon: '#818cf8',
        ring: '#93c5fd',
        subColor: '#bfdbfe',
        particleColor: '#cbd5e1',
        isRain: true
    },
    newyear: {
        react: '🎆',
        title: 'HAPPY NEW YEAR 2027',
        headerTag: '🎆 *HAPPY NEW YEAR 2027* 🥂',
        cardBadge: 'Welcome 2027 - Stay Blessed',
        footerMood: 'Naya Saal Mubarak · Joy & Success 2027 🎆',
        bg0: '#4a2c00',
        bg1: '#1f102e',
        bg2: '#07040f',
        aura: '#f59e0b',
        neon: '#fbbf24',
        ring: '#fde68a',
        subColor: '#fef08a',
        particleColor: '#fcd34d',
        isRain: false,
        isFireworks: true
    }
};

function pickRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}

function escapeXml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function normalizeDisplayTag(jid) {
    const raw = String(jid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    return raw ? `@${raw}` : 'Friend';
}

function resolveTargetAndSender(msg, args = []) {
    const contextInfo = msg.message?.extendedTextMessage?.contextInfo || {};
    const quotedParticipant = contextInfo.participant || null;
    const mentioned = Array.isArray(contextInfo.mentionedJid) ? contextInfo.mentionedJid : [];

    const rawTarget = quotedParticipant || (mentioned.length > 0 ? mentioned[0] : null);
    const senderRaw = msg.key?.participant || msg.key?.remoteJid || '';
    const senderJid = senderRaw ? jidNormalizedUser(senderRaw) : '';
    const senderTag = normalizeDisplayTag(senderJid);
    const senderName = (msg.pushName || 'Friend').trim();

    let targetJid = rawTarget ? jidNormalizedUser(rawTarget) : senderJid;
    // Direct DM chat: target is the remote peer when user invokes on private chat without quoting/mentioning
    if (!rawTarget && msg.key?.remoteJid && !String(msg.key.remoteJid).endsWith('@g.us')) {
        targetJid = jidNormalizedUser(msg.key.remoteJid);
    }

    const customArgText = (args || [])
        .filter((a) => a && !/^@\d{5,}$/.test(String(a).trim()))
        .join(' ')
        .trim();

    const targetTag = normalizeDisplayTag(targetJid);
    const targetName = customArgText
        ? customArgText.slice(0, 28)
        : (targetJid === senderJid ? senderName : targetTag);

    const mentionSet = [];
    if (targetJid && !String(targetJid).endsWith('@g.us')) mentionSet.push(targetJid);
    if (senderJid && !String(senderJid).endsWith('@g.us') && !mentionSet.includes(senderJid)) {
        mentionSet.push(senderJid);
    }

    return {
        targetJid,
        targetTag,
        targetName,
        senderJid,
        senderTag,
        senderName,
        mentions: mentionSet,
        customArgText
    };
}

async function fetchRandomArtworkBuffer(type) {
    if (type === 'newyear') {
        try {
            const localPath = path.join(__dirname, '..', 'public', 'newyear2027.png');
            if (fs.existsSync(localPath)) {
                const buf = await fs.promises.readFile(localPath);
                if (buf && buf.length > 1000) {
                    return { buffer: buf, url: 'local:newyear2027.png' };
                }
            }
        } catch {
            // Fall through to remote pool if unavailable
        }
    }
    const list = EXPRESSION_IMAGE_URLS[type] || EXPRESSION_IMAGE_URLS.love;
    const shuffled = [...list].sort(() => Math.random() - 0.5).slice(0, 3);
    for (const url of shuffled) {
        try {
            const res = await axios.get(url, {
                responseType: 'arraybuffer',
                timeout: 4500,
                headers: { 'User-Agent': 'Mozilla/5.0' }
            });
            const ct = String(res.headers['content-type'] || '');
            const buf = Buffer.from(res.data);
            if (res.status === 200 && ct.startsWith('image/') && buf.length > 1000) {
                return { buffer: buf, url };
            }
        } catch {
            // Try next URL seamlessly
        }
    }
    return { buffer: null, url: list[0] };
}

async function generateExpressionCard({ type = 'love', rawAvatarBuffer = null, artworkBuffer = null, targetLabel = 'Friend' }) {
    const theme = CARD_THEMES[type] || CARD_THEMES.love;
    const width = 1200;
    const height = 675;

    const artW = 360;
    const artH = 460;
    const artLeft = 80;
    const artTop = 108;

    const avatarSize = 210;
    const avatarCenterX = 815;
    const avatarCenterY = 205;

    // 1. Prepare circular user DP
    let avatarInput = rawAvatarBuffer;
    if (!avatarInput || !Buffer.isBuffer(avatarInput) || avatarInput.length === 0) {
        avatarInput = await generateDefaultAvatar(avatarSize);
    }
    const circleMask = Buffer.from(
        `<svg width="${avatarSize}" height="${avatarSize}">
            <circle cx="${avatarSize / 2}" cy="${avatarSize / 2}" r="${avatarSize / 2}" fill="#ffffff"/>
        </svg>`
    );

    let circularAvatar;
    try {
        circularAvatar = await sharp(avatarInput)
            .resize(avatarSize, avatarSize, { fit: 'cover', position: 'center' })
            .composite([{ input: circleMask, blend: 'dest-in' }])
            .png()
            .toBuffer();
    } catch {
        const fallback = await generateDefaultAvatar(avatarSize);
        circularAvatar = await sharp(fallback)
            .composite([{ input: circleMask, blend: 'dest-in' }])
            .png()
            .toBuffer();
    }

    // 2. Prepare rounded cute 3D couple artwork card (if fetched cleanly)
    let roundedArt = null;
    if (artworkBuffer && Buffer.isBuffer(artworkBuffer)) {
        try {
            const artMask = Buffer.from(
                `<svg width="${artW}" height="${artH}">
                    <rect width="${artW}" height="${artH}" rx="28" ry="28" fill="#ffffff"/>
                </svg>`
            );
            roundedArt = await sharp(artworkBuffer)
                .resize(artW, artH, { fit: 'cover', position: 'center' })
                .composite([{ input: artMask, blend: 'dest-in' }])
                .png()
                .toBuffer();
        } catch {
            roundedArt = null;
        }
    }

    const particlesSvg = theme.isRain
        ? `
        <g stroke="${theme.particleColor}" stroke-width="2" stroke-linecap="round" opacity="0.28">
            <line x1="120" y1="60" x2="105" y2="105"/><line x1="530" y1="45" x2="515" y2="95"/>
            <line x1="710" y1="75" x2="695" y2="120"/><line x1="1060" y1="90" x2="1045" y2="138"/>
            <line x1="1120" y1="360" x2="1105" y2="410"/><line x1="510" y1="530" x2="495" y2="575"/>
            <line x1="980" y1="520" x2="965" y2="565"/><line x1="620" y1="310" x2="606" y2="352"/>
        </g>`
        : theme.isFireworks
            ? `
        <g stroke="${theme.particleColor}" stroke-width="2" stroke-linecap="round" opacity="0.45">
            <line x1="540" y1="95" x2="560" y2="95"/><line x1="550" y1="85" x2="550" y2="105"/>
            <line x1="543" y1="88" x2="557" y2="102"/><line x1="557" y1="88" x2="543" y2="102"/>
            <line x1="1075" y1="115" x2="1105" y2="115"/><line x1="1090" y1="100" x2="1090" y2="130"/>
            <line x1="1080" y1="105" x2="1100" y2="125"/><line x1="1100" y1="105" x2="1080" y2="125"/>
            <line x1="520" y1="555" x2="544" y2="555"/><line x1="532" y1="543" x2="532" y2="567"/>
            <line x1="1065" y1="520" x2="1095" y2="520"/><line x1="1080" y1="505" x2="1080" y2="535"/>
        </g>
        <g fill="${theme.particleColor}">
            <circle cx="620" cy="60" r="3" opacity="0.65"/><circle cx="980" cy="70" r="3.5" opacity="0.6"/>
            <circle cx="1135" cy="270" r="3" opacity="0.5"/><circle cx="495" cy="310" r="2.5" opacity="0.45"/>
            <circle cx="650" cy="590" r="2.5" opacity="0.5"/><circle cx="995" cy="585" r="3" opacity="0.55"/>
        </g>`
            : `
        <g fill="${theme.particleColor}">
            <circle cx="520" cy="95" r="3" opacity="0.45"/><circle cx="1090" cy="115" r="3.5" opacity="0.4"/>
            <circle cx="575" cy="545" r="2.5" opacity="0.35"/><circle cx="1045" cy="520" r="3" opacity="0.35"/>
            <circle cx="670" cy="55" r="2" opacity="0.5"/><circle cx="1140" cy="340" r="2.5" opacity="0.3"/>
            <circle cx="490" cy="360" r="2" opacity="0.3"/><circle cx="965" cy="70" r="2" opacity="0.45"/>
        </g>`;

    const safeLabel = escapeXml(targetLabel.slice(0, 26));
    const titleText = String(theme.title || '');
    const titleFontSize = titleText.length > 14 ? 40 : 60;
    const titleLetterSpacing = titleText.length > 14 ? 3 : 8;

    // Center card cleanly if artwork isn't available; dual-pane hero when artwork is loaded
    const textCenterX = roundedArt ? avatarCenterX : 600;
    const dpCenterX = roundedArt ? avatarCenterX : 600;

    const svgBackground = Buffer.from(`
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
        <defs>
            <radialGradient id="bgGrad" cx="55%" cy="35%" r="78%">
                <stop offset="0%" stop-color="${theme.bg0}"/>
                <stop offset="48%" stop-color="${theme.bg1}"/>
                <stop offset="100%" stop-color="${theme.bg2}"/>
            </radialGradient>
            <filter id="neonGlow" x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur in="SourceGraphic" stdDeviation="12"/>
            </filter>
            <filter id="softGlow" x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur in="SourceGraphic" stdDeviation="24"/>
            </filter>
        </defs>

        <rect width="${width}" height="${height}" rx="34" fill="url(#bgGrad)"/>
        <rect x="20" y="20" width="${width - 40}" height="${height - 40}" rx="26" fill="none" stroke="${theme.ring}" stroke-width="1.5" opacity="0.22"/>
        ${particlesSvg}

        ${roundedArt ? `
        <rect x="${artLeft - 6}" y="${artTop - 6}" width="${artW + 12}" height="${artH + 12}" rx="32" fill="none" stroke="${theme.neon}" stroke-width="8" opacity="0.45" filter="url(#neonGlow)"/>
        <rect x="${artLeft - 2}" y="${artTop - 2}" width="${artW + 4}" height="${artH + 4}" rx="30" fill="none" stroke="${theme.ring}" stroke-width="3" opacity="0.85"/>
        ` : ''}

        <!-- Glowing Avatar Aura -->
        <circle cx="${dpCenterX}" cy="${avatarCenterY}" r="126" stroke="${theme.aura}" stroke-width="24" fill="none" opacity="0.24" filter="url(#softGlow)"/>
        <circle cx="${dpCenterX}" cy="${avatarCenterY}" r="115" stroke="${theme.neon}" stroke-width="10" fill="none" opacity="0.78" filter="url(#neonGlow)"/>
        <circle cx="${dpCenterX}" cy="${avatarCenterY}" r="108" stroke="${theme.ring}" stroke-width="4" fill="none"/>

        <!-- Main Title -->
        <text x="${textCenterX}" y="405" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif" font-weight="900" font-size="${titleFontSize}" fill="#ffffff" text-anchor="middle" letter-spacing="${titleLetterSpacing}">${escapeXml(theme.title)}</text>

        <!-- Recipient Pill -->
        <rect x="${textCenterX - 180}" y="432" width="360" height="52" rx="26" fill="${theme.bg0}" stroke="${theme.ring}" stroke-width="2" opacity="0.85"/>
        <text x="${textCenterX}" y="466" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif" font-weight="700" font-size="24" fill="${theme.subColor}" text-anchor="middle" letter-spacing="1">${safeLabel}</text>

        <!-- Sub-tag -->
        <text x="${textCenterX}" y="534" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif" font-weight="600" font-size="21" fill="#ffffff" opacity="0.82" text-anchor="middle" letter-spacing="2">${escapeXml(theme.cardBadge.replace(/[^\x20-\x7E]/g, '').trim())}</text>

        <!-- Branding Footer -->
        <text x="${textCenterX}" y="608" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif" font-weight="800" font-size="16" fill="${theme.ring}" opacity="0.85" text-anchor="middle" letter-spacing="4">MR SAQIB MD</text>
    </svg>
    `);

    const layers = [
        {
            input: circularAvatar,
            top: Math.round(avatarCenterY - avatarSize / 2),
            left: Math.round(dpCenterX - avatarSize / 2)
        }
    ];
    if (roundedArt) {
        layers.unshift({
            input: roundedArt,
            top: artTop,
            left: artLeft
        });
    }

    return sharp(svgBackground)
        .composite(layers)
        .jpeg({ quality: 94 })
        .toBuffer();
}

function buildExpressionCaption({ type, targetTag, senderTag, line }) {
    const theme = CARD_THEMES[type] || CARD_THEMES.love;
    const formattedLine = String(line || '').trim().split('\n').join('\n┃ ');
    return (
`✨ *To:* ${targetTag}

╭━━━〔 ${theme.headerTag} 〕━━━┈⊷
┃ 👤 *Dear:* ${targetTag}
┃
┃ ${formattedLine}
┃
┃ 💫 ${theme.footerMood}
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷

💌 *From:* ${senderTag} ➜ *For:* ${targetTag}
🚀 *Powered by MR SAQIB MD*`
    );
}

async function sendExpressionCard(sock, from, msg, type = 'love', args = []) {
    const theme = CARD_THEMES[type] || CARD_THEMES.love;
    const info = resolveTargetAndSender(msg, args);
    const quotePool = EXPRESSION_LINES[type] || EXPRESSION_LINES.love;
    const line = pickRandom(quotePool);

    try {
        await sock.sendMessage(from, { react: { text: theme.react, key: msg.key } }).catch(() => {});

        const candidateJids = [info.targetJid, info.senderJid].filter(Boolean);
        const [avatarBuffer, artResult] = await Promise.all([
            fetchUserPfpBuffer(sock, candidateJids).catch(() => null),
            fetchRandomArtworkBuffer(type).catch(() => ({ buffer: null }))
        ]);

        const cardBuffer = await generateExpressionCard({
            type,
            rawAvatarBuffer: avatarBuffer,
            artworkBuffer: artResult?.buffer || null,
            targetLabel: info.targetName
        });

        const caption = buildExpressionCaption({
            type,
            targetTag: info.targetTag,
            senderTag: info.senderTag,
            line
        });

        const channelContext = {
            forwardingScore: 999,
            isForwarded: true,
            forwardedNewsletterMessageInfo: {
                newsletterJid: settings.newsletterJid || '120363431913895899@newsletter',
                newsletterName: settings.channelName || 'Mr SAQIB',
                serverMessageId: -1
            }
        };

        await sock.sendMessage(from, {
            image: cardBuffer,
            caption,
            mentions: info.mentions,
            contextInfo: channelContext
        }, { quoted: msg });
    } catch (err) {
        console.error(`[expressionCard:${type}] fallback text:`, err.message);
        const caption = buildExpressionCaption({
            type,
            targetTag: info.targetTag,
            senderTag: info.senderTag,
            line
        });
        await sock.sendMessage(from, {
            text: caption,
            mentions: info.mentions
        }, { quoted: msg }).catch(() => {});
    }
}

module.exports = {
    EXPRESSION_IMAGE_URLS,
    EXPRESSION_LINES,
    CARD_THEMES,
    resolveTargetAndSender,
    generateExpressionCard,
    buildExpressionCaption,
    sendExpressionCard
};
