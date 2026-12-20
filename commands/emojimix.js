const fetch = require('node-fetch');
const fs = require('fs');
const { exec } = require('child_process');
const path = require('path');
const settings = require('../settings');

async function emojimixCommand(sock, chatId, msg) {
    try {
        // Get the text after command
        const text = msg.message?.conversation?.trim() || 
                    msg.message?.extendedTextMessage?.text?.trim() || '';
        
        const args = text.split(' ').slice(1);
        
        if (!args[0]) {
            await sock.sendMessage(chatId, { text: '🎴 Example: .emojimix 😎+🥰' });
            return;
        }

        if (!text.includes('+')) {
            await sock.sendMessage(chatId, { 
                text: '✳️ Separate the emoji with a *+* sign\n\n📌 Example: \n*.emojimix* 😎+🥰' 
            });
            return;
        }

        let [emoji1, emoji2] = args[0].split('+').map(e => e.trim());
        let buffer = null;

        // 1. Try Tenor API if configured
        const tenorKey = (settings.tenorApiKey || process.env.TENOR_API_KEY || '').trim();
        if (tenorKey) {
            try {
                const url = `https://tenor.googleapis.com/v2/featured?key=${encodeURIComponent(tenorKey)}&contentfilter=high&media_filter=png_transparent&component=proactive&collection=emoji_kitchen_v5&q=${encodeURIComponent(emoji1)}_${encodeURIComponent(emoji2)}`;
                const response = await fetch(url);
                const data = await response.json();
                if (data?.results?.[0]?.url) {
                    const imageResponse = await fetch(data.results[0].url);
                    if (imageResponse.ok) {
                        buffer = await imageResponse.buffer();
                    }
                }
            } catch (_) {}
        }

        // 2. Zero-Key Emoji Kitchen Fallback (no Tenor API key required)
        if (!buffer || buffer.length < 100) {
            const ekUrls = [
                `https://emojik.vercel.app/s/${encodeURIComponent(emoji1)}_${encodeURIComponent(emoji2)}?size=512`,
                `https://emojik.vercel.app/s/${encodeURIComponent(emoji2)}_${encodeURIComponent(emoji1)}?size=512`
            ];
            for (const ekUrl of ekUrls) {
                try {
                    const ekRes = await fetch(ekUrl);
                    const ctype = ekRes.headers.get('content-type') || '';
                    if (ekRes.ok && ctype.includes('image')) {
                        const buf = await ekRes.buffer();
                        if (buf && buf.length >= 100) {
                            buffer = buf;
                            break;
                        }
                    }
                } catch (_) {}
            }
        }

        if (!buffer || buffer.length < 100) {
            await sock.sendMessage(chatId, { 
                text: '❌ These emojis cannot be mixed! Try different ones.' 
            });
            return;
        }

        // Create temp directory if it doesn't exist
        const tmpDir = path.join(process.cwd(), 'tmp');
        if (!fs.existsSync(tmpDir)) {
            fs.mkdirSync(tmpDir, { recursive: true });
        }

        // Generate random filenames with escaped paths
        const tempFile = path.join(tmpDir, `temp_${Date.now()}.png`).replace(/\\/g, '/');
        const outputFile = path.join(tmpDir, `sticker_${Date.now()}.webp`).replace(/\\/g, '/');

        fs.writeFileSync(tempFile, buffer);

        // Convert to WebP using ffmpeg with proper path escaping
        const ffmpegCommand = `ffmpeg -i "${tempFile}" -vf "scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000" "${outputFile}"`;
        
        await new Promise((resolve, reject) => {
            exec(ffmpegCommand, (error) => {
                if (error) {
                    console.error('FFmpeg error:', error);
                    reject(error);
                } else {
                    resolve();
                }
            });
        });

        // Check if output file exists
        if (!fs.existsSync(outputFile)) {
            throw new Error('Failed to create sticker file');
        }

        // Read the WebP file
        const stickerBuffer = fs.readFileSync(outputFile);

        // Send the sticker
        await sock.sendMessage(chatId, { 
            sticker: stickerBuffer 
        }, { quoted: msg });

        // Cleanup temp files
        try {
            fs.unlinkSync(tempFile);
            fs.unlinkSync(outputFile);
        } catch (err) {
            console.error('Error cleaning up temp files:', err);
        }

    } catch (error) {
        console.error('Error in emojimix command:', error);
        await sock.sendMessage(chatId, { 
            text: '❌ Failed to mix emojis! Make sure you\'re using valid emojis.\n\nExample: .emojimix 😎+🥰' 
        });
    }
}

module.exports = emojimixCommand; 