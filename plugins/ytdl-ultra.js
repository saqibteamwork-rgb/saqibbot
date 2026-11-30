// MR SAQIB MD — YouTube Video & Play plugin delegating to core multi-tier YT engine
const { cmd } = require('../command');
const { ytmp3Command, ytmp4Command } = require('../commands/yt');

cmd({
    pattern: "ytv",
    alias: ["ytmp4", "video"],
    desc: "Download YouTube video (MP4)",
    category: "download",
    react: "📹",
    filename: __filename
}, async (conn, mek, m, { from, q, text, args, reply }) => {
    try {
        const queryArgs = (args && args.length) ? args : String(text || q || '').trim().split(/\s+/).filter(Boolean);
        await ytmp4Command(conn, from, mek, queryArgs);
    } catch (e) {
        console.error("❌ Error in .ytv command:", e);
        await reply(`❌ *Video download fail ho gayi:*\n_${e.message}_`);
    }
});

cmd({
    pattern: "play",
    desc: "Download YouTube audio with thumbnail",
    category: "download",
    react: "🎶",
    filename: __filename
}, async (conn, mek, m, { from, q, text, args, reply }) => {
    try {
        const queryArgs = (args && args.length) ? args : String(text || q || '').trim().split(/\s+/).filter(Boolean);
        await ytmp3Command(conn, from, mek, queryArgs);
    } catch (e) {
        console.error("Error in .play command:", e);
        await reply(`❌ *Audio download fail ho gayi:*\n_${e.message}_`);
    }
});
