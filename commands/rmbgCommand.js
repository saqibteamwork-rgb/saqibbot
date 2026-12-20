const fetch = require('node-fetch');
const FormData = require('form-data');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const settings = require('../settings');

async function rmbgCommand(sock, chatId, msg) {
    try {
        // Find the target image: either sent directly with caption .rmbg,
        // or a reply to someone else's image message.
        const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

        let targetImageMessage = null;
        if (msg.message?.imageMessage) {
            targetImageMessage = msg.message.imageMessage;
        } else if (quoted?.imageMessage) {
            targetImageMessage = quoted.imageMessage;
        }

        if (!targetImageMessage) {
            await sock.sendMessage(chatId, {
                text: '🖼️ *Usage:* Kisi image ko reply karke *.rmbg* likho, ya image bhejte waqt caption mein *.rmbg* likho.'
            }, { quoted: msg });
            return;
        }

        const apiKey = (settings.removeBgApiKey || process.env.REMOVEBG_API_KEY || '').trim();

        // Download the image
        const stream = await downloadContentFromMessage(targetImageMessage, 'image');
        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }

        let resultBuffer = null;

        // 1. Use remove.bg API if configured
        if (apiKey && apiKey !== 'YOUR_REMOVEBG_API_KEY') {
            try {
                const form = new FormData();
                form.append('image_file', buffer, 'image.png');
                form.append('size', 'auto');

                const res = await fetch('https://api.remove.bg/v1.0/removebg', {
                    method: 'POST',
                    headers: {
                        'X-Api-Key': apiKey,
                        ...form.getHeaders()
                    },
                    body: form
                });

                if (res.ok) {
                    resultBuffer = await res.buffer();
                } else if (res.status !== 402) {
                    const errBody = await res.text();
                    console.warn(`[rmbg] remove.bg returned ${res.status}: ${errBody} — trying zero-key fallback`);
                }
            } catch (e) {
                console.warn('[rmbg] remove.bg failed, trying zero-key fallback:', e.message);
            }
        }

        // 2. Zero-Key Built-in Fallback (Catbox + DavidCyril RemoveBG)
        if (!resultBuffer) {
            const catboxForm = new FormData();
            catboxForm.append('fileToUpload', buffer, { filename: 'image.png', contentType: 'image/png' });
            catboxForm.append('reqtype', 'fileupload');

            const uploadRes = await fetch('https://catbox.moe/user/api.php', {
                method: 'POST',
                headers: catboxForm.getHeaders(),
                body: catboxForm
            });
            const uploadedUrl = (await uploadRes.text()).trim();
            if (!uploadedUrl || !/^https?:\/\//i.test(uploadedUrl)) {
                throw new Error('Zero-key upload failed');
            }

            const fallbackRes = await fetch(`https://apis.davidcyriltech.my.id/removebg?url=${encodeURIComponent(uploadedUrl)}`);
            if (!fallbackRes.ok) {
                throw new Error(`Fallback removebg API error ${fallbackRes.status}`);
            }
            const fbBuf = await fallbackRes.buffer();
            if (!fbBuf || fbBuf.length < 100) {
                throw new Error('Fallback removebg returned invalid image data');
            }
            resultBuffer = fbBuf;
        }

        await sock.sendMessage(chatId, {
            image: resultBuffer,
            caption: '✅ Background removed!'
        }, { quoted: msg });

    } catch (error) {
        console.error('Error in rmbg command:', error);
        await sock.sendMessage(chatId, {
            text: `❌ Failed to remove background.\n\n_Debug: ${error.message || error}_`
        }, { quoted: msg });
    }
}

module.exports = rmbgCommand;
