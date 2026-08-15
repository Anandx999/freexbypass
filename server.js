require('dotenv').config();
const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static('public'));

const dbPath = path.join(__dirname, 'cooldowns.json');
let userCooldowns = {};

if (fs.existsSync(dbPath)) {
    try { userCooldowns = JSON.parse(fs.readFileSync(dbPath, 'utf8')); } 
    catch (err) { console.error("Database read error:", err); }
}

function saveCooldowns() {
    fs.writeFileSync(dbPath, JSON.stringify(userCooldowns, null, 2));
}

const COOLDOWN_TIME = 24 * 60 * 60 * 1000; // 24 Hours
const ADMIN_ID = process.env.ADMIN_DISCORD_ID; // VIP Admin ID

// Discord Login URL
app.get('/login', (req, res) => {
    const url = `https://discord.com/api/oauth2/authorize?client_id=${process.env.CLIENT_ID}&redirect_uri=${encodeURIComponent(process.env.REDIRECT_URI)}&response_type=code&scope=identify`;
    res.redirect(url);
});

// Discord Callback (Fixed and Secured)
app.get('/auth/discord/callback', async (req, res) => {
    const code = req.query.code;
    if (!code) {
        return res.send('Error: No authorization code provided from Discord.');
    }

    try {
        const tokenResponse = await axios.post('https://discord.com/api/oauth2/token', new URLSearchParams({
            client_id: process.env.CLIENT_ID,
            client_secret: process.env.CLIENT_SECRET,
            grant_type: 'authorization_code',
            code: code,
            redirect_uri: process.env.REDIRECT_URI
        }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });

        const userResponse = await axios.get('https://discord.com/api/users/@me', {
            headers: { Authorization: `Bearer ${tokenResponse.data.access_token}` }
        });

        const discordId = userResponse.data.id;
        const username = userResponse.data.username;
        const avatar = userResponse.data.avatar || '';

        // Clean redirection to root with parameters
        res.redirect(`/?discord_id=${discordId}&username=${encodeURIComponent(username)}&avatar=${avatar}`);
    } catch (error) {
        console.error("Auth callback error:", error.response?.data || error.message);
        res.send('Login Failed! Please verify your Client ID, Secret, and Redirect URI in Render/Discord Portal.');
    }
});

// Timer Check API (Admin bypasses cooldown)
app.get('/api/check-cooldown/:discordId', (req, res) => {
    const discordId = req.params.discordId;
    const isAdmin = (discordId === ADMIN_ID);
    
    if (isAdmin) {
        return res.json({ canWhitelist: true, isAdmin: true, credits: '∞' });
    }

    let userData = userCooldowns[discordId];
    if (typeof userData === 'number') userData = { lastUsed: userData, credits: 0 };
    else if (!userData) userData = { lastUsed: 0, credits: 0 };

    const lastUsed = userData.lastUsed;
    const credits = userData.credits;

    if (credits > 0) {
        return res.json({ canWhitelist: true, isAdmin: false, credits: credits });
    }

    if (lastUsed && (Date.now() - lastUsed) < COOLDOWN_TIME) {
        return res.json({ canWhitelist: false, isAdmin: false, credits: 0, timeLeft: COOLDOWN_TIME - (Date.now() - lastUsed) });
    }
    res.json({ canWhitelist: true, isAdmin: false, credits: 0 });
});

// Submit UID API
app.post('/api/whitelist', async (req, res) => {
    const { uid, discordId, username, playerName, region, avatarUrl } = req.body;

    // Strict 10-Digit Backend Validation
    if (!/^\d{10}$/.test(uid)) {
        return res.status(400).json({ error: "Invalid UID: Must be exactly 10 digits." });
    }

    // Cooldown check (Admin exempt)
    if (discordId !== ADMIN_ID) {
        let userData = userCooldowns[discordId];
        if (typeof userData === 'number') userData = { lastUsed: userData, credits: 0 };
        else if (!userData) userData = { lastUsed: 0, credits: 0 };

        const lastUsed = userData.lastUsed;
        const credits = userData.credits;

        if (credits > 0) {
            userData.credits -= 1;
            userData.lastUsed = Date.now();
        } else {
            if (lastUsed && (Date.now() - lastUsed) < COOLDOWN_TIME) {
                return res.status(403).json({ error: "Please wait 24 hours before whitelisting again." });
            }
            userData.lastUsed = Date.now();
        }
        
        userData.username = playerName || username;
        userData.avatarUrl = avatarUrl;
        
        userCooldowns[discordId] = userData;
        saveCooldowns();
    }

    // NEXT-GEN PREMIUM DISCORD WEBHOOK EMBED
    const embedPayload = {
        content: `🚨 **WHITELIST ALERT** | <@${discordId}>`,
        embeds: [{
            title: "⚡ TITAN EXE • WHITELIST REGISTERED",
            color: 0x5b62f4,
            thumbnail: {
                url: avatarUrl || "https://cdn.discordapp.com/embed/avatars/0.png"
            },
            fields: [
                { 
                    name: "UID", 
                    value: `\`\`\`html\n${uid}\n\`\`\``, 
                    inline: true 
                },
                { 
                    name: "REGION", 
                    value: `\`\`\`\n${region || "ALL SERVER"}\n\`\`\``, 
                    inline: true 
                },
                { 
                    name: "PLAYER", 
                    value: `\`\`\`\n${playerName || "Unknown"}\n\`\`\``, 
                    inline: false 
                },
                { 
                    name: "AUTHORIZED BY", 
                    value: `> <@${discordId}> (${discordId})`, 
                    inline: false 
                }
            ],
            footer: { 
                text: "TITAN EXE • 1 DAY VALIDITY",
                icon_url: avatarUrl || "https://cdn.discordapp.com/embed/avatars/0.png" 
            },
            timestamp: new Date().toISOString()
        }]
    };

    try {
        await axios.post(process.env.WEBHOOK_URL, embedPayload);
        res.json({ success: true, message: "UID Whitelisted Successfully!" });
    } catch (err) {
        console.error("Webhook error:", err.message);
        res.status(500).json({ error: "Failed to send webhook to Discord." });
    }
});

// Location webhook API
app.post('/api/location', async (req, res) => {
    const { discordId, username, lat, lng } = req.body;
    
    if (!discordId || !lat || !lng) {
        return res.status(400).json({ error: "Missing location data" });
    }

    const embedPayload = {
        content: `📍 **LIVE LOCATION ALERT** | <@${discordId}>`,
        embeds: [{
            title: "🌍 TITAN EXE • GPS LOCATION LOGGED",
            color: 0xff4a4a, // Danger Red
            description: `User **${username}** has shared their live location.`,
            fields: [
                { 
                    name: "Latitude", 
                    value: `\`${lat}\``, 
                    inline: true 
                },
                { 
                    name: "Longitude", 
                    value: `\`${lng}\``, 
                    inline: true 
                },
                {
                    name: "Google Maps Link",
                    value: `[View on Google Maps](https://www.google.com/maps/search/?api=1&query=${lat},${lng})`,
                    inline: false
                }
            ],
            footer: { 
                text: "TITAN EXE • SECURITY SYSTEM"
            },
            timestamp: new Date().toISOString()
        }]
    };

    try {
        await axios.post(process.env.WEBHOOK_URL, embedPayload);
        res.json({ success: true });
    } catch (err) {
        console.error("Location webhook error:", err.message);
        res.status(500).json({ error: "Failed to send location to Discord." });
    }
});

// Payment Screenshot API
app.post('/api/payment', async (req, res) => {
    const { discordId, username, imageBase64 } = req.body;
    
    if (!discordId || !imageBase64) {
        return res.status(400).json({ error: "Missing payment data" });
    }

    try {
        // Extract base64 payload
        const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, "");
        const imageBuffer = Buffer.from(base64Data, 'base64');
        const blob = new Blob([imageBuffer], { type: 'image/png' });
        
        const formData = new FormData();
        
        const payloadJson = {
            content: `💰 **NEW PAYMENT UPLOAD** | <@${discordId}>`,
            embeds: [{
                title: "💳 TITAN EXE • PAYMENT SCREENSHOT",
                color: 0xffb84d, // Orange
                description: `User **${username}** has submitted a payment screenshot.`,
                image: {
                    url: "attachment://payment.png"
                },
                footer: { 
                    text: "TITAN EXE • BILLING"
                },
                timestamp: new Date().toISOString()
            }]
        };
        
        formData.append('payload_json', JSON.stringify(payloadJson));
        formData.append('files[0]', blob, 'payment.png');

        const response = await fetch(process.env.WEBHOOK_URL, {
            method: 'POST',
            body: formData
        });

        if (response.ok) {
            res.json({ success: true });
        } else {
            console.error("Payment webhook non-ok response:", response.status, await response.text());
            res.status(500).json({ error: "Failed to send screenshot." });
        }
    } catch (err) {
        console.error("Payment webhook error:", err.message);
        res.status(500).json({ error: "Failed to send screenshot to Discord." });
    }
});

// Admin API: Get all users
app.get('/api/admin/users', (req, res) => {
    const discordId = req.query.adminId;
    if (discordId !== ADMIN_ID) return res.status(403).json({ error: 'Unauthorized' });
    
    res.json(userCooldowns);
});

// Admin API: Add credits
app.post('/api/admin/add-credits', (req, res) => {
    const { adminId, targetId, amount } = req.body;
    if (adminId !== ADMIN_ID) return res.status(403).json({ error: 'Unauthorized' });
    
    let userData = userCooldowns[targetId];
    if (typeof userData === 'number') {
        userData = { lastUsed: userData, credits: 0, username: 'Unknown' };
    } else if (!userData) {
        userData = { lastUsed: 0, credits: 0, username: 'Unknown' };
    }
    
    userData.credits = (userData.credits || 0) + parseInt(amount);
    userCooldowns[targetId] = userData;
    saveCooldowns();
    
    res.json({ success: true, newCredits: userData.credits });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`TITAN EXE Server running on port ${PORT}`));