
const { cmd } = require("../command");

cmd({
    pattern: "report",
    alias: ["ask", "request"],
    desc: "Report a bug or request a feature",
    category: "utility",
    filename: __filename
}, async (conn, mek, m, {
    from, body, command, args, senderNumber, reply, isOwner, isMasterOwner
}) => {
    try {
        if (!isOwner && !isMasterOwner) {
            return reply("❌ *Sirf Bot Owner is command ko use kar sakta hai!*");
        }
        
        if (!args.length) {
            return reply(`Example: .report Play command is not working`);
        }

        const reportedMessages = {};
        const devNumber = "923104609886"; // Bot owner's number
        const messageId = m.key.id;

        if (reportedMessages[messageId]) {
            return reply("This report has already been forwarded to the owner. Please wait for a response.");
        }
        reportedMessages[messageId] = true;

        const reportText = `*| REQUEST/BUG |*\n\n*User*: @${m.sender.split("@")[0]}\n*Request/Bug*: ${args.join(" ")}`;
        const confirmationText = `Hi ${m.pushName}, your request has been forwarded to the owner. Please wait...`;

        await conn.sendMessage(`${devNumber}@s.whatsapp.net`, {
            text: reportText,
            mentions: [m.sender]
        }, { quoted: m });

        reply(confirmationText);
    } catch (error) {
        console.error(error);
        reply("An error occurred while processing your report.");
    }
});
